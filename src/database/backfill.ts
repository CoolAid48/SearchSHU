import type { Connection } from './store.js'
import type { Scope } from '../scraper/snapshots.js'
import type { SectionDetails } from '../scraper/details.js'

// A non-null attributes array (including []) means all four tabs were read.
// Write only those four columns. Never replace schedules, seats or a newer import.
export function detailBackfill(db: Connection, {term, subject}: Scope) {
  const rows = db.prepare(`
    SELECT s.crn, s.code, s.description, s.prerequisites, s.restrictions, s.attributes, i.imported_at
    FROM sections s JOIN courses c USING (term, code) JOIN imports i USING (term, subject)
    WHERE s.term=? AND c.subject=?
  `).all(term,subject) as (Omit<SectionDetails,'attributes'> & {
    crn:string, code:string, imported_at:string, attributes:string|null
  })[]
  if (!rows.length) throw new Error('Import listings first for ' + term + ' ' + subject)
  const lookup = new Map(rows.map(row => [row.crn,row]))
  const save = db.prepare(`
    UPDATE sections SET description=?, prerequisites=?, restrictions=?, attributes=?
    WHERE term=? AND crn=? AND code=? AND attributes IS NULL
      AND EXISTS (SELECT 1 FROM imports WHERE term=? AND subject=? AND imported_at=?)
  `)
  return {
    total:rows.length,
    missing:rows.filter(row => row.attributes === null).length,
    async read(crn:string, code:string, total:number, fetch:() => Promise<SectionDetails>) {
      const row = lookup.get(crn)
      if (!row || row.code !== code || total !== rows.length) {
        throw new Error('Banner listings changed for ' + term + ' ' + subject + '. Review before resuming.')
      }
      const {description, prerequisites, restrictions, attributes} = row
      if (attributes !== null) return {description, prerequisites, restrictions, attributes:JSON.parse(attributes)}
      const result = await fetch()
      const encoded = JSON.stringify(result.attributes)
      const saved = save.run(result.description, result.prerequisites, result.restrictions, encoded,
        term, crn, code, term, subject, row.imported_at)
      if (saved.changes !== 1) throw new Error('Section changed during backfill: ' + term + ' ' + crn)
      Object.assign(row, result, {attributes:encoded})
      return result
    }
  }
}
