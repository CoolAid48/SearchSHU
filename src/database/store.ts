import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { dataDir } from '../config.js'
import Database from 'libsql'
import { migrations } from './schema.js'
import { searchText } from '../text.js'
import { recordSeats } from './seats.js'
import { validateSnapshot, type Snapshot } from '../scraper/snapshots.js'

export const databasePath = join(dataDir,'searchshu.sqlite')
export type Connection = Database.Database

export function openDatabase(file = databasePath) {
  if (file !== ':memory:') mkdirSync(dirname(file), {recursive:true})
  const db = new Database(file)
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;')
    db.pragma('journal_mode = WAL')
    db.transaction(() => {
      const {user_version} = db.prepare('PRAGMA user_version').get() as {user_version:number}
      if (user_version > migrations.length) throw new Error('Database requires a newer SearchSHU version.')
      for (let i = user_version; i < migrations.length; i++) {
        const migration = migrations[i]
        if (typeof migration === 'string') db.exec(migration)
        else migration(db)
        db.pragma('user_version = ' + (i + 1))
      }
    }).immediate()
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

// An initial pass can publish a complete section list before visiting the detail tabs.
// Recheck inside the write transaction so it can never replace a richer import.
export function addListings(db: Connection, data: Snapshot) {
  return storeImports(db, [data], true)
}

export function saveTermLabels(db: Connection, terms: {code:string, description:string}[]) {
  const save = db.prepare(`
    INSERT INTO term_status (term, label, view_only) VALUES (?, ?, ?)
    ON CONFLICT(term) DO UPDATE SET label = excluded.label, view_only = excluded.view_only
  `)
  db.transaction(() => {
    for (const {code, description} of terms) {
      if (!/^\d{6}$/.test(code) || !description.trim()) throw new Error('Invalid Banner term label.')
      save.run(code, description, Number(/\bview[ -]only\b/i.test(description)))
    }
  })()
}

function strings(values: string[]) {
  if (!Array.isArray(values) || values.some(value => typeof value !== 'string')) {
    throw new Error('Invalid Banner text list.')
  }
  return JSON.stringify(values)
}

// A complete Banner result replaces exactly one (term, subject). A failed insert
// rolls back the cascade as well, so readers always see a complete import.
export function storeImports(db: Connection, snapshots: Snapshot[], insertOnly = false) {
  const latest = db.prepare('SELECT seats_checked_at FROM imports WHERE term = ? AND subject = ?')
  const remove = db.prepare('DELETE FROM imports WHERE term = ? AND subject = ?')
  const subjectRow = db.prepare('INSERT INTO imports (term, subject, term_name, subject_name, imported_at, seats_checked_at) VALUES (?,?,?,?,?,?)')
  const courseRow = db.prepare('INSERT INTO courses (term, subject, code) VALUES (?,?,?)')
  const sectionRow = db.prepare(`
    INSERT INTO sections (
      term, crn, code, position, section, title, credits, credit_low, credit_high, campus, format,
      is_open, seats, capacity, waitlist_seats, cross_list_seats,
      description, prerequisites, restrictions, attributes, search_text
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `)
  const instructor = db.prepare('INSERT INTO section_instructors (term, crn, position, name) VALUES (?,?,?,?)')
  const meeting = db.prepare(`
    INSERT INTO meetings (term, crn, position, days, start_time, end_time, building, room, instructors)
    VALUES (?,?,?,?,?,?,?,?,?)
  `)

  return db.transaction(() => {
    let changed = 0
    for (const data of snapshots) {
      validateSnapshot(data)
      const {termCode:term, subject, createdAt, courses} = data
      const current = latest.get(term, subject) as {seats_checked_at:string} | undefined
      if (current && (insertOnly || current.seats_checked_at >= createdAt)) continue
      remove.run(term, subject)
      subjectRow.run(term, subject, data.termName, courses[0].subjectName, createdAt, createdAt)
      for (const course of courses) {
        courseRow.run(term, subject, course.code)
        course.sections.forEach((s, index) => {
          const {crn, details} = s
          if (typeof crn !== 'string' || !/^\d{5}$/.test(crn)) throw new Error('Invalid section CRN.')
          const text = searchText(course.code, course.subjectName, s.title, crn, s.instructors)
          sectionRow.run(term, crn, course.code, index, s.section, s.title, s.credits, s.creditLow,
            s.creditHigh, s.campus, s.format, s.open === null ? null : Number(s.open),
            s.seats, s.capacity, s.waitlistSeats, s.crossListSeats, details?.description ?? null,
            details?.prerequisites ?? null, details?.restrictions ?? null,
            details ? strings(details.attributes) : null, text)
          s.instructors.forEach((name,i) => instructor.run(term, crn, i, name))
          s.meetings.forEach((m,i) => meeting.run(term, crn, i, strings(m.days), m.start, m.end,
            m.building, m.room, strings(m.instructors)))
        })
      }
      recordSeats(db, term, subject)
      changed++
    }
    return changed
  }).immediate()
}
