import type { Connection } from './store.js'
import { parseBanner } from '../scraper/banner.js'
import { makeSnapshot, validateSnapshot, type Scope, type Snapshot } from '../scraper/snapshots.js'

export interface SeatEvent {
  observedAt: string
  lastChecked: string
  available: number | null
  capacity: number | null
  waitlistSeats: number | null
}

// Called inside the transaction that publishes new seat counts. IS NOT also
// detects transitions to and from unknown counts.
export function recordSeats(db: Connection, term: string, subject: string) {
  db.prepare(`
    INSERT INTO seat_history (term, crn, code, observed_at, available, capacity, waitlist_seats)
    SELECT s.term, s.crn, s.code, i.seats_checked_at, s.available, s.capacity, s.waitlist_seats
    FROM sections s JOIN courses c USING (term, code) JOIN imports i USING (term, subject)
    LEFT JOIN seat_history h ON h.rowid = (
      SELECT rowid FROM seat_history
      WHERE term = s.term AND crn = s.crn AND code = s.code ORDER BY observed_at DESC LIMIT 1
    )
    WHERE s.term = ? AND i.subject = ? AND (h.rowid IS NULL OR h.available IS NOT s.available
      OR h.capacity IS NOT s.capacity OR h.waitlist_seats IS NOT s.waitlist_seats)
  `).run(term, subject)
}

export function seatHistory(db: Connection, term: string, crn: string) {
  return db.prepare(`
    SELECT h.observed_at AS observedAt, i.seats_checked_at AS lastChecked,
           h.available, h.capacity, h.waitlist_seats AS waitlistSeats
    FROM seat_history h JOIN sections s USING (term, crn, code)
    JOIN courses c USING (term, code) JOIN imports i USING (term, subject)
    LEFT JOIN term_status t USING (term)
    WHERE h.term = ? AND h.crn = ? AND coalesce(t.view_only,0) = 0
    ORDER BY h.observed_at DESC LIMIT 20
  `).all(term, crn) as SeatEvent[]
}

export function refreshTargets(db: Connection) {
  return db.prepare(`
    SELECT term, subject FROM imports LEFT JOIN term_status USING (term)
    WHERE coalesce(view_only, 0) = 0 ORDER BY term DESC, subject
  `).all() as Scope[]
}

// A seat-only pass must match the entire set of previously imported sections.
// Never attach a new course's counts to old details, even if its CRN was reused.
export function updateSeats(db: Connection, data: Snapshot) {
  validateSnapshot(data)
  const {termCode:term, subject, createdAt} = data
  return db.transaction(() => {
    const current = db.prepare(`
      SELECT i.seats_checked_at AS checked, count(*) AS total
      FROM imports i JOIN courses c USING (term,subject) JOIN sections s USING (term,code)
      LEFT JOIN term_status t USING (term)
      WHERE i.term = ? AND i.subject = ? AND coalesce(t.view_only,0) = 0 GROUP BY i.term,i.subject
    `).get(term, subject) as {checked:string, total:number} | undefined
    if (!current) throw new Error('Seat checks require an imported subject in an active term.')
    if (current.checked >= createdAt) return 0

    const mismatch = 'Sections changed. Run npm run import:banner -- ' + term + ' ' + subject
    if (data.sectionCount !== current.total) throw new Error(mismatch)
    const update = db.prepare(`
      UPDATE sections SET is_open=?, seats=?, capacity=?, waitlist_seats=?, cross_list_seats=?
      WHERE term=? AND crn=? AND code=? AND section IS ?
    `)
    const seen = new Set<string>()
    for (const course of data.courses) {
      for (const s of course.sections) {
        if (seen.has(s.crn)) throw new Error(mismatch)
        seen.add(s.crn)
        const result = update.run(s.open === null ? null : Number(s.open), s.seats, s.capacity,
          s.waitlistSeats, s.crossListSeats, term, s.crn, course.code, s.section)
        if (result.changes !== 1) throw new Error(mismatch)
      }
    }
    db.prepare('UPDATE imports SET seats_checked_at = ? WHERE term = ? AND subject = ?').run(createdAt, term, subject)
    recordSeats(db, term, subject)
    return 1
  }).immediate()
}

// Fetch one complete public result set per term, then apply the existing strict
// CRN and section checks independently to each imported subject.
export function publishTermSeats(db:Connection, term:string, pages:unknown[], at:string) {
  const data = parseBanner(pages)
  if (data.termCode !== term) throw new Error('Unexpected seat refresh term.')
  const changed:string[] = []
  const targets = refreshTargets(db).filter(job=>job.term===term)
  let saved = 0
  for (const job of targets) {
    const courses = data.courses.filter(c=>c.subject === job.subject)
    if (!courses.length) { changed.push(job.subject); continue }
    const sectionCount = courses.reduce((sum,c)=>sum+c.sections.length,0)
    try {
      saved += updateSeats(db,makeSnapshot(job,{...data,courses,sectionCount},at))
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('Sections changed.')) throw error
      changed.push(job.subject)
    }
  }
  return {saved,changed}
}
