import { scope, Unavailable, type Scope, type Snapshot } from './snapshots.js'

export const usage = [
  'Resume missing details by CRN: npm run import:banner -- --backfill 202630 BIOL',
  'Prepare historical terms, then import listings and details: npm run import:banner -- --archive 202620,202610,202605,202530,202520',
  'Sync section keys for all academic levels: npm run import:banner -- --levels 202710,202705,202630',
  'Discover public subjects: npm run import:banner -- --discover 202710,202705,202630',
  'Check local progress: npm run import:banner -- --coverage 202710,202705,202630',
  'Resume one code or the entire queue: npm run import:banner -- <--next|--all> 202710,202705,202630',
  'Listings only: npm run import:banner -- --listings 202710 ADIM',
  'Show public term codes: npm run import:banner -- --terms',
  'Usage: npm run import:banner -- [--dry-run] <term[,term...]> <subject>... [<term> <subject>...]',
  'Example: npm run import:banner -- 202710,202630 CSAS DASC',
  'Example: npm run import:banner -- 202710 DASC 202630 CSAS'
].join('\n')

// A new term list starts a group. Expand only the subjects in that group.
export function planImports(args: string[]) {
  const dryRun = args.includes('--dry-run')
  const tokens = args.filter(arg => arg !== '--dry-run')
  const unique = new Map<string, Scope>()
  for (let i = 0; i < tokens.length;) {
    const terms = tokens[i++].split(',')
    if (terms.some(term => !/^\d{6}$/.test(term))) throw new Error(usage)
    const subjects: string[] = []
    while (i < tokens.length && !/^\d/.test(tokens[i])) {
      subjects.push(...tokens[i++].split(','))
    }
    if (!subjects.length) throw new Error(usage)
    for (const term of terms) {
      for (const subject of subjects) {
        const job = scope([term, subject])
        unique.set(term + '/' + job.subject, job)
      }
    }
  }
  if (!unique.size) throw new Error(usage)
  return {dryRun, jobs:[...unique.values()]}
}

type Result = Scope & {
  status: 'saved' | 'unchanged' | 'unavailable' | 'failed' | 'pending'
  courses?: number
  sections?: number
  message?: string
}

export async function runBatch(
  jobs: Scope[],
  read: (job: Scope, index: number) => Promise<Snapshot>,
  commit: (data: Snapshot) => number
): Promise<Result[]> {
  const results: Result[] = []
  for (const [index, job] of jobs.entries()) {
    try {
      const data = await read(job, index)
      if (data.termCode !== job.term || data.subject !== job.subject) {
        throw new Error('Unexpected term or subject. No update saved.')
      }
      const changed = commit(data)
      results.push({...job, status:changed ? 'saved' : 'unchanged',
        courses:data.courses.length, sections:data.sectionCount})
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // Only a confirmed unavailable selection is safe to skip.
      if (error instanceof Unavailable) {
        results.push({...job, status:'unavailable', message})
        continue
      }
      results.push({...job, status:'failed', message})
      for (const pending of jobs.slice(index + 1)) results.push({...pending, status:'pending'})
      break
    }
  }
  return results
}
