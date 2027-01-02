import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { parseBanner } from './banner.js'
import type { SectionDetails } from './details.js'

export type Scope = { term: string, subject: string }
export class Unavailable extends Error {}
export class EmptySubject extends Unavailable {}
export type Snapshot = ReturnType<typeof parseBanner> & {
  source: 'shu-banner', version: 1, subject: string, createdAt: string
}

export function scope(args: string[]): Scope {
  const [term, subject] = args
  if (args.length !== 2 || !/^\d{6}$/.test(term) || !/^[a-z][a-z0-9]{1,7}$/i.test(subject)) {
    throw new Error('Each selection needs one Banner term and a subject code, e.g. 202710 CSAS')
  }
  return {term, subject: subject.toUpperCase()}
}

// Stop a bad search immediately, before asking Banner for another page.
export async function collect(
  {term, subject}: Scope,
  getPage: (index: number) => Promise<unknown>,
  readDetails?: (term: string, crn: string, position: number, total: number, code: string) => Promise<SectionDetails>,
  deferred?: ReadonlySet<string>
) {
  const pages: unknown[] = []
  const details = new Map<string, SectionDetails | null>()
  let count = 0
  let total: number | undefined
  // Large subjects such as Biology exceed 25 ten-row pages.
  const maxPages = 100
  for (let index = 0; index < maxPages; index++) {
    const page = await getPage(index) as Record<string, unknown> | null
    if (page?.success !== true || page.pathMode !== 'search' || !Array.isArray(page.data)) {
      throw new Error('Expected a successful SHU Banner class search.')
    }
    if (page.pageOffset !== count || typeof page.totalCount !== 'number' ||
        !Number.isSafeInteger(page.totalCount) || (total !== undefined && total !== page.totalCount)) {
      throw new Error('Banner pagination changed. Run a fresh search.')
    }
    total = page.totalCount
    if (count === 0 && total === 0 && !page.data.length) {
      throw new EmptySubject('No sections returned. The previous import is unchanged.')
    }
    if (!page.data.length) throw new Error('Missing sections on a Banner results page.')
    if (page.data.some(row => row?.term !== term || row.subject !== subject)) {
      throw new Error('Banner returned a different term or subject.')
    }
    pages.push(page)
    count += page.data.length
    if (count > total) throw new Error('More sections than Banner reported.')
    // The row links disappear on the next page. Read them while they are visible.
    if (readDetails) {
      for (const {courseReferenceNumber: crn, courseNumber} of page.data) {
        if (typeof crn !== 'string' || !/^\d{5}$/.test(crn) || details.has(crn)) {
          throw new Error('Invalid or duplicate CRN in Banner results.')
        }
        if (typeof courseNumber !== 'string' || !courseNumber.trim()) throw new Error('Missing course number.')
        // A deferred CRN still participates in pagination and duplicate checks.
        details.set(crn, deferred?.has(crn) ? null : await readDetails(term, crn, details.size + 1, total, subject + ' ' + courseNumber.trim()))
      }
    }
    if (count === total) {
      const data = parseBanner(pages)
      if (readDetails) {
        for (const course of data.courses) {
          for (const section of course.sections) {
            const info = details.get(section.crn)
            if (info === null) continue
            if (!info) throw new Error('Missing Banner section details.')
            section.details = info
          }
        }
      }
      return data
    }
  }
  throw new Error('Stopped at the ' + maxPages + '-page limit. No partial results saved.')
}

export function makeSnapshot(request: Scope, data: ReturnType<typeof parseBanner>, createdAt: string): Snapshot {
  if (request.term !== data.termCode || data.courses.some(course => course.subject !== request.subject)) {
    throw new Error('Unexpected import scope.')
  }
  return {...data, source:'shu-banner', version:1, subject:request.subject, createdAt}
}

export function validateSnapshot(data: Snapshot) {
  const {termCode, subject, createdAt, courses} = data
  if (data.source !== 'shu-banner' || data.version !== 1 || !/^\d{6}$/.test(termCode) ||
      !/^[A-Z][A-Z0-9]{1,7}$/.test(subject) || !Number.isFinite(Date.parse(createdAt)) ||
      new Date(createdAt).toISOString() !== createdAt || !Array.isArray(courses) || !courses.length ||
      courses.some(c => c.subject !== subject || !c.code.startsWith(subject + ' ') ||
        !Array.isArray(c.sections) || !c.sections.length) ||
      courses.reduce((n,c) => n + c.sections.length, 0) !== data.sectionCount) {
    throw new Error('Expected a complete single-subject Banner import.')
  }
}

// One-way migration from earlier releases. Do not read previews or partial files.
export async function loadSnapshots(dir = 'imports/banner'): Promise<Snapshot[]> {
  const files = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const newest = new Map<string, Snapshot>()
  for (const file of files.sort().reverse()) {
    const match = /^(\d{6})-([A-Z][A-Z0-9]{1,7})-(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z)\.json$/.exec(file)
    if (!match) continue
    const [, term, subject, stamp] = match
    const key = term + '-' + subject
    if (newest.has(key)) continue
    const data: Snapshot = JSON.parse(await readFile(join(dir, file), 'utf8'))
    validateSnapshot(data)
    if (data.termCode !== term || data.subject !== subject || data.createdAt.replace(/[:.]/g, '-') !== stamp) {
      throw new Error('Invalid Banner snapshot: ' + file)
    }
    newest.set(key, data)
  }
  return [...newest.values()]
}
