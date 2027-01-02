import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { errors } from 'playwright-core'
import { dataDir,log,seatMinutes } from './config.js'
import { openDatabase } from './database/store.js'
import { backup } from './database/backup.js'
import { claim, retryDelay, tasks, type Task } from './database/maintenance.js'
import { createSubjectBrowser,backfillOne,refreshTerm,ServiceUnavailable,SectionServerError } from './scraper/import.js'

const db = openDatabase()
let stop = false
for (const signal of ['SIGTERM','SIGINT']) process.on(signal,()=>{stop=true})
const paused = () => existsSync(join(dataDir,'pause-import'))

async function work() {
  const worker = claim(db)
  const browser = createSubjectBrowser()
  const heartbeat = setInterval(()=>worker.beat(),20000)
  const {state} = worker
  const deferred = new Map<string,number>()
  let failures = 0
  let backupRetry = 0
  function activity(value:string) {
    state.activity = value
    worker.beat()
  }
  function alert(message:string) {
    state.lastAlert = message
    state.alertAt = Date.now()
    log('worker.alert',{message})
  }
  try {
    while (!stop) {
      const now = Date.now()
      if (now >= backupRetry && (!state.lastBackup || now-state.lastBackup>=86400000)) {
        activity('Verifying backup')
        try {
          const result = backup(db,true)
          state.lastBackup = Date.now()
          log('backup.verified',{sections:result.sections})
        } catch (e) {
          alert('Backup failed. Retrying in one hour.')
          console.error(e)
          backupRetry = now + 3600000
        }
      }
      if (paused() || (state.retryAt ?? 0)>now) {
        await browser.close()
        activity(paused()?'Paused':'Waiting to retry')
        await delay(10000)
        continue
      }
      delete state.retryAt
      state.sectionRetries = (state.sectionRetries ?? []).filter(r=>r.retryAt>now)
      const queue = tasks(db,seatMinutes,state.sectionRetries,now)
      const seats = queue.seats.map(r=>({...r,due:Math.max(r.due,deferred.get(r.term)??0)})).sort((a,b)=>a.due-b.due)
      state.nextSeats = seats[0]?.due
      const pending = queue.details.find(r=>(deferred.get(r.term+' '+r.subject)??0)<=now)
      const job: Task | undefined = seats.length && seats[0].due<=now
        ? {kind:'seats',term:seats[0].term} : pending && {kind:'details',term:pending.term,subject:pending.subject}
      if (!job) {
        await browser.close()
        activity('Waiting for scheduled work')
        await delay(30000)
        continue
      }
      const key = job.kind==='seats'?job.term:job.term+' '+job.subject
      try {
        log('worker.start',{...job})
        if (job.kind==='seats') {
          await browser.close()
          const report = (text:string)=>activity('Seats · '+key+' · '+text)
          report('Checking Banner')
          const result = await refreshTerm(db,job.term,report)
          const changed = result.changed.map(s=>key+' '+s)
          state.review = [...(state.review??[]).filter(s=>!s.startsWith(key+' ')),...changed]
          if (changed.length) {
            alert('Listing changes need review for '+changed.join(', '))
            deferred.set(key,Date.now()+seatMinutes*60000)
          }
          log('seats.complete',{...job,...result})
        } else {
          activity('Details · '+key)
          const held = state.sectionRetries.filter(r=>r.term===job.term && r.subject===job.subject)
          if (await backfillOne(browser,db,job,state.nextSeats,new Set(held.map(r=>r.crn)))) {
            state.lastDetail = Date.now()
            log('details.complete',{...job})
          } else log('details.checkpoint',{...job})
        }
        failures=0
      } catch (error) {
        if (paused()) continue
        const unavailable = error instanceof ServiceUnavailable
        const timeout = error instanceof errors.TimeoutError
        const message = error instanceof Error ? error.message : String(error)
        console.error(message)
        if (job.kind==='details' && error instanceof SectionServerError) {
          // Keep the failed CRN incomplete. A fresh browser can read the remaining rows.
          const {term,subject}=job
          state.sectionRetries.push({term,subject,crn:error.crn,retryAt:Date.now()+3600000})
          alert('Banner returned HTTP 500 for '+key+' CRN '+error.crn+'. Retrying this section in one hour.')
          // Repeated errors on different sections may indicate a wider outage.
          if (++failures>=2) state.retryAt=Date.now()+retryDelay(failures-2)
          worker.beat()
        } else if (/listings changed|Sections changed|Subject unavailable|Term unavailable|view-only/i.test(message)) {
          deferred.set(key,Date.now()+6*3600000)
          alert('Check Banner listings for '+key+'. Deferred for six hours.')
        } else {
          state.retryAt = Date.now()+retryDelay(failures++,unavailable?error.retryAfter:undefined)
          alert((unavailable?'Banner temporarily unavailable':timeout?'Banner timeout':'Worker error')+' while checking '+key)
          activity('Waiting to retry')
        }
      }
      await delay(2200)
    }
  } finally {
    await browser.close()
    clearInterval(heartbeat)
    worker.release()
  }
}
work().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>db.close())
