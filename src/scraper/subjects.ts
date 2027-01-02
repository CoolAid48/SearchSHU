import type { Connection } from '../database/store.js'
import { scope, type Scope } from './snapshots.js'

export function termList(args: string[]) {
  const terms = [...new Set(args.flatMap(arg => arg.split(',')))]
  if (!terms.length || terms.some(term => !/^\d{6}$/.test(term))) {
    throw new Error('Specify one or more six-digit terms, e.g. 202710,202705,202630')
  }
  return terms
}

// Save only after the entire public dropdown has loaded. Re-discovery rechecks empty subjects.
export function saveSubjects(db: Connection, term: string, entries: unknown[]) {
  if (!entries.length) throw new Error('Empty subject list.')
  const add = db.prepare('INSERT INTO banner_subjects (term, subject, name) VALUES (?, ?, ?)')
  db.transaction(() => {
    db.prepare('DELETE FROM banner_subjects WHERE term = ?').run(term)
    for (const item of entries) {
      const entry = item as {code?: unknown, description?: unknown}
      if (typeof entry?.code !== 'string' || typeof entry.description !== 'string') throw new Error('Invalid subject.')
      const {subject} = scope([term, entry.code])
      const name = entry.description.replace(new RegExp('^' + subject + '\\s*-\\s*'), '').trim()
      if (!name) throw new Error('Missing subject name.')
      add.run(term, subject, name)
    }
  }).immediate()
}

export function coverage(db: Connection, terms: string[]) {
  const list = db.prepare(`
    SELECT b.term, b.subject, b.name, count(s.crn) AS sections, count(s.attributes) AS detailed,
      CASE WHEN count(s.crn) > 0 THEN
        CASE WHEN count(s.attributes) = count(s.crn) THEN 'complete' ELSE 'listed' END
        WHEN b.checked_empty THEN 'empty' ELSE 'pending' END AS status
    FROM banner_subjects b LEFT JOIN courses c USING (term, subject)
    LEFT JOIN sections s USING (term, code)
    WHERE b.term = ? GROUP BY b.term, b.subject ORDER BY b.subject
  `)
  return terms.flatMap(term => {
    const rows = list.all(term) as (Scope & {name:string, sections:number, detailed:number, status:'complete'|'listed'|'empty'|'pending'})[]
    if (!rows.length) throw new Error('Discover subjects first: npm run import:banner -- --discover ' + term)
    return rows
  }).sort((a,b) => a.subject.localeCompare(b.subject))
}

export function departmentJobs(db: Connection, terms: string[], pass: 'listings'|'details', only?: string) {
  return coverage(db, terms)
    .filter(row => row.status === (pass === 'listings' ? 'pending' : 'listed') && (!only || row.subject === only))
    .map(({term, subject}) => ({term, subject}))
}
