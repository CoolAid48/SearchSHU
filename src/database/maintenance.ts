import { randomUUID } from 'node:crypto'
import { seatMinutes, staleMinutes } from '../config.js'
import type { Connection } from './store.js'
import type { Scope } from '../scraper/snapshots.js'

export type Task = {kind:'seats',term:string}|({kind:'details'} & Scope)
export type SectionRetry = Scope & {crn:string, retryAt:number}
type State = {
  sectionRetries?:SectionRetry[]
  activity?:string, lastBackup?:number, lastDetail?:number, nextSeats?:number,
  lastAlert?:string, alertAt?:number, retryAt?:number, review?:string[]
}
type RecordRow = {owner:string|null,heartbeat:number,state:string}
const lease = 120_000
function read(db:Connection) {
  return db.prepare('SELECT owner,heartbeat,state FROM maintenance WHERE id=1').get() as RecordRow
}
export function workerStatus(db:Connection, now=Date.now()) {
  const row = read(db)
  return {...JSON.parse(row.state) as State,heartbeat:row.heartbeat,
    running:!!row.owner && row.heartbeat>now-lease,seatMinutes,staleMinutes}
}

// Only one worker may refresh this database. A crashed worker loses its lease.
export function claim(db:Connection, now=Date.now()) {
  const owner = randomUUID()
  if (!db.prepare(`UPDATE maintenance SET owner=?,heartbeat=?
    WHERE id=1 AND (owner IS NULL OR heartbeat<=?)`).run(owner,now,now-lease).changes) {
    throw new Error('A SearchSHU worker is already running.')
  }
  const state = JSON.parse(read(db).state) as State
  const save = db.prepare('UPDATE maintenance SET heartbeat=?,state=? WHERE id=1 AND owner=?')
  return {
    state,
    beat() {
      if (!save.run(Date.now(),JSON.stringify(state),owner).changes) throw new Error('Worker lease lost.')
    },
    release() {
      db.prepare('UPDATE maintenance SET owner=NULL WHERE id=1 AND owner=?').run(owner)
    }
  }
}

export function tasks(db:Connection, interval=seatMinutes, retries:SectionRetry[]=[], now=Date.now()):{details:Scope[],seats:{term:string,due:number}[]} {
  const held = retries.filter(r=>r.retryAt>now).map(r=>r.term+":"+r.crn)
  const details = db.prepare(`
    SELECT s.term,c.subject
    FROM sections s JOIN courses c USING(term,code) LEFT JOIN term_status t USING(term)
    WHERE s.attributes IS NULL AND (s.term || ':' || s.crn) NOT IN (SELECT value FROM json_each(?))
    GROUP BY s.term,c.subject
    ORDER BY coalesce(t.view_only,0),
      CASE WHEN s.term IN ('202710','202705') THEN 0 ELSE 1 END,
      count(*),s.term DESC,c.subject
  `).all(JSON.stringify(held)) as Scope[]
  const rows = db.prepare(`
    SELECT term,min(seats_checked_at) AS checked FROM imports LEFT JOIN term_status USING(term)
    WHERE coalesce(view_only,0)=0 GROUP BY term ORDER BY checked,term DESC
  `).all() as {term:string,checked:string|null}[]
  return {details,seats:rows.map(r=>({term:r.term,due:(Date.parse(r.checked ?? '')||0)+interval*60000}))}
}

export function retryDelay(attempt:number, retryAfter?:string, now=Date.now()) {
  const requested = !retryAfter ? 0 : /^\d+$/.test(retryAfter)
    ? Number(retryAfter)*1000 : Date.parse(retryAfter)-now
  return Math.max(Math.min(3600000,120000 * 2**Math.min(attempt,5)),Number.isFinite(requested)?requested:0)
}
