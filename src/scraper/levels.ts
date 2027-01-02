import type { Connection } from '../database/store.js'

export const levelLabels = {
  undergraduate:'Undergraduate',
  graduate:'Graduate',
  'graduate-law':'Graduate Law',
  professional:'Professional'
} as const
export type AcademicLevel = keyof typeof levelLabels
export const levels = Object.keys(levelLabels) as AcademicLevel[]

// Only store section keys returned by the selected public Banner level filter.
export async function syncLevel(db: Connection, term: string, level: AcademicLevel, page: (index:number) => Promise<unknown>) {
  const sections = new Map<string,string>()
  let total: number | undefined
  for (let index = 0; index < 100; index++) {
    const result = await page(index) as Record<string,unknown> | null
    const rows = result?.totalCount === 0 && result.data === null ? [] : result?.data
    if (result?.success !== true || result.pathMode !== 'search' || !Array.isArray(rows) ||
        (!rows.length && result.totalCount !== 0) || result.pageOffset !== sections.size ||
        typeof result.totalCount !== 'number' || !Number.isSafeInteger(result.totalCount) ||
        (total !== undefined && total !== result.totalCount)) {
      throw new Error('Incomplete Banner level search. Previous level data retained.')
    }
    total = result.totalCount
    for (const row of rows) {
      const crn = row?.courseReferenceNumber
      if (row?.term !== term || typeof crn !== 'string' || !/^\d{5}$/.test(crn) || sections.has(crn) ||
          typeof row.subject !== 'string' || !row.subject.trim() ||
          typeof row.courseNumber !== 'string' || !row.courseNumber.trim()) {
        throw new Error('Invalid or repeated section in Banner level search.')
      }
      sections.set(crn, row.subject.trim().toUpperCase() + ' ' + row.courseNumber.trim())
    }
    if (sections.size > total) throw new Error('Unexpected Banner level count.')
    if (sections.size === total) {
      const save = db.prepare('INSERT INTO section_levels (term, crn, code, level) VALUES (?, ?, ?, ?)')
      db.transaction(() => {
        db.prepare('DELETE FROM level_syncs WHERE term = ? AND level = ?').run(term, level)
        db.prepare('INSERT INTO level_syncs (term, level, total) VALUES (?, ?, ?)').run(term, level, sections.size)
        for (const [crn, code] of sections) save.run(term, crn, code, level)
      }).immediate()
      return total
    }
  }
  throw new Error('Incomplete Banner level search at the 100-page limit.')
}
