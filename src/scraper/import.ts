import { pathToFileURL } from 'node:url'
import { chromium, errors, type Page } from 'playwright-core'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'
import { dataDir } from '../config.js'
import { existsSync } from 'node:fs'
import { collect, makeSnapshot, EmptySubject, Unavailable, scope, type Scope } from './snapshots.js'
import { detailBackfill } from '../database/backfill.js'
import { refreshTargets, updateSeats, publishTermSeats } from '../database/seats.js'
import { refreshPlan, refreshUsage, schedule, selectTargets } from './refresh.js'
import { planImports, runBatch, usage } from './batch.js'
import { coverage, departmentJobs, saveSubjects, termList } from './subjects.js'
import { levels, levelLabels, syncLevel, type AcademicLevel } from './levels.js'
import { addListings, openDatabase, saveTermLabels, storeImports, type Connection } from '../database/store.js'
import { firstSubjectPage, SubjectBrowser } from './subject.js'
import { parseAttributes, detailCache, type SectionDetails } from './details.js'

import { bannerSearch as start } from '../banner-health.js'

const origin = new URL(start).origin

export class ServiceUnavailable extends Error {
  constructor(readonly retryAfter: string | undefined) {
    super('Banner temporarily unavailable.')
  }
}

export class SectionServerError extends Error {
  constructor(readonly crn:string) {
    super('Banner returned HTTP 500 for section '+crn)
  }
}

function checkPause() {
  if (existsSync(join(dataDir,'pause-import'))) throw new Error('Paused. Completed sections are saved.')
}

// Only use the guest search controls. Each run has a fresh, disposable browser context.
async function readAction(page: Page, operation: string, action: () => Promise<void>, type: string, crn?:string) {
  const [response] = await Promise.all([
    page.waitForResponse(res => {
      const url = new URL(res.url())
      return url.origin === origin && url.pathname.endsWith('/' + operation)
    }),
    action()
  ])
  if (crn && response.status()===500 && !response.headers()['retry-after']) throw new SectionServerError(crn)
  if ([429,500,502,503,504].includes(response.status())) throw new ServiceUnavailable(response.headers()['retry-after'])
  if (!response.ok() || !response.headers()['content-type']?.includes(type)) {
    throw new Error('Banner did not return public search data (HTTP ' + response.status() + ').')
  }
  return response
}

async function readJSON(page: Page, operation: string, action: () => Promise<void>): Promise<unknown> {
  return (await readAction(page, operation, action, 'application/json')).json()
}

async function readDetails(page: Page, term: string, crn: string, code:string, cache:ReturnType<typeof detailCache>): Promise<SectionDetails> {
  const row = page.locator('tr').filter({
    has: page.locator('td[data-property="courseReferenceNumber"]').filter({hasText:new RegExp('^\\s*' + crn + '\\s*$')})
  })
  const dialog = page.locator('[role="dialog"]:visible')
  async function html(operation: string, click: () => Promise<void>) {
    await delay(2000)
    if (new URL(page.url()).origin !== origin) throw new Error('Left public Banner search.')
    return (await readAction(page, operation, click, 'text/html', crn)).text()
  }
  const first = await html('getSectionAttributes', () => row.locator('a.section-details-link').click())
  const attributes = parseAttributes(first, term, crn)
  const tab = (name: string, operation: string) =>
    html(operation, () => dialog.getByRole('tab', {name, exact:true}).click())
  const description = cache.read(term,code,'courseDescription',await tab('Course Description','getCourseDescription'))
  const prerequisites = cache.read(term,code,'preReqs',await tab('Prerequisites','getSectionPrerequisites'))
  const restrictions = cache.read(term,code,'restrictions',await tab('Restrictions','getRestrictions'))
  await dialog.getByRole('button', {name:'Close', exact:true}).last().click()
  await dialog.waitFor({state:'hidden'})
  return {description, prerequisites, restrictions, attributes}
}

async function openTermPicker(page: Page): Promise<{code:string, description:string}[]> {
  page.setDefaultTimeout(15000)
  await page.goto(start, {waitUntil:'domcontentloaded', timeout:30000})
  if (new URL(page.url()).origin !== origin) throw new Error('Public Banner search is unavailable.')
  const reject = page.getByRole('button', {name:/reject|decline|only necessary/i}).first()
  if (await reject.isVisible()) await reject.click()
  const terms = await readJSON(page, 'getTerms', () => page.locator('#s2id_txt_term').click())
  if (!Array.isArray(terms) || !terms.length || terms.some(t => typeof t?.code !== 'string' || typeof t.description !== 'string')) {
    throw new Error('Banner did not return the expected term list.')
  }
  return terms.map(({code, description}) => ({code, description}))
}

type Mode = 'import' | 'listings' | 'seats' | 'full' | 'backfill'

async function selectTerm(page: Page, code: string, db: Connection, mode: Mode) {
  const terms = await openTermPicker(page)
  saveTermLabels(db, terms)
  const term = terms.find(t => t.code === code)
  if (!term) throw new Unavailable('Term unavailable in the guest picker. Available terms: ' +
    terms.map(t => t.code + ' ' + t.description).join(', '))
  if ((mode === 'seats' || mode === 'full') && /\bview[ -]only\b/i.test(term.description)) {
    throw new Unavailable('Banner now marks this term view-only.')
  }
  await page.getByText(term.description, {exact:true}).first().click()
  await page.locator('#term-go').click()
  const subject = page.locator('#s2id_txt_subject input').first()
  await subject.waitFor()
  return subject
}

async function discover(page: Page, term: string, db: Connection) {
  const subject = await selectTerm(page, term, db, 'import')
  const menu = page.locator('.select2-results:visible')
  const entries: unknown[] = []
  for (let i=0; i<100; i++) {
    if (i) await delay(2000)
    const batch = await readJSON(page, 'get_subject', () => i === 0 ? subject.click() :
      menu.evaluate(el => { el.scrollTop = el.scrollHeight }))
    if (!Array.isArray(batch)) throw new Error('Unexpected subject menu response.')
    entries.push(...batch)
    if (entries.length) await menu.locator('.select2-result-label').nth(entries.length - 1).waitFor({state:'attached'})
    if (!batch.length || !await menu.locator('.select2-more-results').count()) {
      saveSubjects(db, term, entries)
      console.log(term, entries.length, 'Banner subjects discovered.')
      return
    }
  }
  throw new Error('Incomplete subject menu. No changes saved.')
}

function nextResults(page: Page) {
  return page.locator('button:visible[title*="Next"],button:visible[aria-label*="Next"],button.pagination-control.next:visible').first()
}

async function readLevel(page: Page, term: string, db: Connection, level: AcademicLevel) {
  const label = levelLabels[level]
  await selectTerm(page, term, db, 'import')
  await page.getByText('Advanced Search',{exact:true}).first().click()
  await page.locator('#s2id_txt_level input').first().click()
  await page.locator('.select2-result-label').filter({hasText:new RegExp('^\\s*' + label + '\\s*$','i')}).click()
  await page.locator('#s2id_txt_level').getByText(label, {exact:true}).waitFor()
  const first = await readJSON(page, 'searchResults', () =>
    page.getByRole('button',{name:'Search',exact:true}).first().click()) as {totalCount?:number}
  const expand = typeof first?.totalCount === 'number' && first.totalCount > 10
  const count = await syncLevel(db, term, level, async index => {
    checkPause()
    if (!index && !expand) return first
    await delay(2000)
    if (new URL(page.url()).origin !== origin) throw new Error('Left public Banner search.')
    console.log(term, label, 'page', index + 1)
    return readJSON(page, 'searchResults', async () => {
      if (index === 0) await page.locator('select.page-size-select:visible').selectOption({label:'50'})
      else await nextResults(page).click()
    })
  })
  console.log(term, count, label, 'section keys saved.')
}

class SeatsDue extends Error {}

async function browse(page: Page, request: Scope, db: Connection, mode: Mode, deadline = Infinity, deferred?:ReadonlySet<string>) {
  const checkpoint = mode === 'backfill' ? detailBackfill(db, request) : null
  const subject = await selectTerm(page, request.term, db, mode)
  const choices = await readJSON(page, 'get_subject', () => subject.fill(request.subject))
  if (!Array.isArray(choices) || choices.some(s => typeof s?.code !== 'string')) {
    throw new Error('Banner did not return the expected subject list.')
  }
  if (!choices.some(s => s.code === request.subject)) throw new Unavailable('Subject unavailable for this term.')
  const option = page.locator('.select2-result-label').filter({hasText:new RegExp('^\\s*' + request.subject + '\\s*-')})
  await option.click()
  const cache=detailCache()
  const result=await collect(request, async index => {
    checkPause()
    if (index) await delay(2000)
    if (new URL(page.url()).origin !== origin) throw new Error('Left public Banner search.')
    const button = index === 0 ? page.getByRole('button', {name:'Search', exact:true}).first()
      : nextResults(page)
    console.log('Reading ' + request.subject + ' page ' + (index + 1))
    const response=await readJSON(page, 'searchResults', () => button.click())
    if (index) return response
    return firstSubjectPage(request,response,async()=>{
      await delay(2000)
      checkPause()
      if (new URL(page.url()).origin !== origin) throw new Error('Left public Banner search.')
      console.log('Expanding '+request.subject+' to 50 results per page')
      return readJSON(page,'searchResults',async()=>{
        await page.locator('select.page-size-select:visible').selectOption({label:'50'})
      })
    })
  }, mode === 'seats' || mode === 'listings' ? undefined : (term, crn, position, total, code) => {
    const read = async () => {
      console.log('Section ' + position + '/' + total + ' · CRN ' + crn)
      return readDetails(page, term, crn, code, cache)
    }
    if (!checkpoint) return read()
    checkPause()
    if (Date.now() >= deadline) throw new SeatsDue()
    return checkpoint.read(crn, code, total, read)
  }, deferred)
  if (cache.hits) console.log('Reused '+cache.hits+' identical detail panels in '+request.subject)
  return result
}

async function readJob(browser: import('playwright-core').Browser, db:Connection, job:Scope, mode:Mode, queued:boolean) {
  for (let attempt=0; ; attempt++) {
    if (queued) checkPause()
    const context = await browser.newContext({acceptDownloads:false})
    let wait = 0
    try {
      const page = await context.newPage()
      const startedAt = new Date().toISOString()
      const data = await browse(page, job, db, mode)
      return makeSnapshot(job, data, startedAt)
    } catch (error) {
      if (!queued || !(error instanceof ServiceUnavailable || error instanceof errors.TimeoutError) || attempt >= 2) throw error
      const after = error instanceof ServiceUnavailable ? error.retryAfter ?? '0' : '0'
      const suggested = /^\d+$/.test(after) ? Number(after)*1000 : Date.parse(after)-Date.now()
      if (!Number.isFinite(suggested) || suggested > 3600000) throw error
      wait = Math.max(suggested, attempt === 0 ? 120000 : 600000)
    } finally {
      await context.close()
    }
    console.log('Banner unavailable. Waiting', Math.ceil(wait/1000), 'seconds before resuming',job.term,job.subject)
    await delay(wait)
  }
}

function launchBrowser() {
  const channel = process.env.BANNER_BROWSER || 'chrome'
  if (!['chrome','msedge','chromium'].includes(channel)) throw new Error('Use chrome, msedge or chromium.')
  return chromium.launch({channel, headless:true}).catch(() => {
    throw new Error('Could not launch ' + channel + '. Install Chrome or set BANNER_BROWSER to msedge or chromium.')
  })
}

async function run(db: Connection, jobs: Scope[] | null, mode: Mode, lookup?: {terms:string[], read:typeof discover}, queued = false) {
  const browser = await launchBrowser()
  try {
    if (lookup) {
      for (const [index, term] of lookup.terms.entries()) {
        if (index) await delay(2000)
        if (queued) checkPause()
        const page = await browser.newPage({acceptDownloads:false})
        try { await lookup.read(page, term, db) } finally { await page.close() }
      }
      return true
    }
    if (!jobs) {
      const page = await browser.newPage({acceptDownloads:false})
      const terms = await openTermPicker(page)
      saveTermLabels(db, terms)
      console.table(terms)
      return false
    }
    const results = await runBatch(jobs, async (job, index) => {
      if (index) await delay(2000)
      console.log('[' + (index + 1) + '/' + jobs.length + '] ' + job.term + ' ' + job.subject)
      try {
        return await readJob(browser,db,job,mode,queued)
      } catch (error) {
        if (queued && mode === 'listings' && error instanceof EmptySubject) {
          db.prepare('UPDATE banner_subjects SET checked_empty=1 WHERE term=? AND subject=?').run(job.term, job.subject)
          console.log('No sections for', job.term, job.subject)
        } else if (queued && error instanceof Unavailable) {
          throw new Error(error.message)
        }
        throw error
      }
    }, snapshot => {
      if (mode === 'backfill') {
        const result = detailBackfill(db,{term:snapshot.termCode,subject:snapshot.subject})
        if (result.missing || result.total !== snapshot.sectionCount) throw new Error('Incomplete section details.')
        console.log('Verified',snapshot.termCode,snapshot.subject,result.total,'sections with details')
        return 1
      }
      const changed = mode === 'seats' ? updateSeats(db, snapshot)
        : mode === 'listings' ? addListings(db, snapshot) : storeImports(db, [snapshot])
      if (queued) console.log(changed ? 'Saved' : 'Unchanged', snapshot.termCode, snapshot.subject,
        snapshot.courses.length, 'courses,', snapshot.sectionCount, 'sections')
      return changed
    })
    if (queued) {
      const failure = results.find(r => r.status === 'failed')
      if (failure) throw new Error(failure.term + ' ' + failure.subject + ': ' + failure.message)
      return true
    }
    console.table(results.map(({message, ...counts}) => counts))
    for (const result of results) {
      if (result.message) console.error(result.term, result.subject, result.message)
    }
    const unfinished = results.filter(r => r.status !== 'saved' && r.status !== 'unchanged')
    if (results.some(r => r.status === 'saved')) console.log('Saved to SQLite. Refresh SearchSHU to see the update.')
    if (unfinished.length) {
      process.exitCode = 1
      const retry = unfinished.map(r => r.term + ' ' + r.subject).join(' ')
      console.error('Review unfinished selections: npm run import:banner -- --dry-run ' + retry)
      return false
    }
    return true
  } finally {
    await browser.close()
  }
}

export async function refreshTerm(db:Connection, term:string, progress:(text:string)=>void) {
  let result = {saved:0,changed:[] as string[]}
  await run(db,null,'seats',{terms:[term],read:async page=>{
    await selectTerm(page,term,db,'seats')
    const started = new Date().toISOString()
    const search = (action:()=>Promise<void>)=>readJSON(page,'searchResults',action) as Promise<{
      success:boolean,pathMode:string,totalCount:number,pageOffset:number,data:{term:string}[]
    }>
    let response = await search(()=>page.getByRole('button',{name:'Search',exact:true}).first().click())
    const total = response.totalCount
    if (!response.success || !Number.isSafeInteger(total) || total<1) throw new Error('No valid seat results.')
    if (total > 10) {
      await delay(2000)
      response = await search(async()=>{await page.locator('select.page-size-select:visible').selectOption({label:'50'})})
    }
    const pages:unknown[] = []
    let n = 0
    for (;;) {
      checkPause()
      if (!response.success || response.pathMode!=='search' || response.totalCount!==total ||
          response.pageOffset!==n || !response.data?.length || response.data.some(r=>r.term!==term) ||
          pages.length>=100) throw new Error('Unexpected seat pagination. Previous seats retained.')
      pages.push(response)
      n += response.data.length
      progress(n+' of '+total+' sections')
      if (n===total) break
      if (n>total || new URL(page.url()).origin!==origin) throw new Error('Unexpected seat response.')
      await delay(2000)
      response = await search(()=>nextResults(page).click())
    }
    result = publishTermSeats(db,term,pages,started)
  }})
  return result
}

// The worker handles pacing and retries across jobs. Each section is checkpointed.
export function createSubjectBrowser() { return new SubjectBrowser(launchBrowser) }

export async function backfillOne(browser:SubjectBrowser, db:Connection, job:Scope, deadline?:number, deferred:ReadonlySet<string>=new Set()) {
  try {
    await browser.visit(job.term,page=>browse(page,job,db,'backfill',deadline,deferred))
    const missing = detailBackfill(db,job).missing
    if (missing > deferred.size) throw new Error('Incomplete section details.')
    return missing === 0
  } catch (error) {
    if (error instanceof SeatsDue) return false
    throw error
  }
}

async function departments(db: Connection, terms: string[], next: boolean) {
  const first = next ? coverage(db, terms).find(r => r.status === 'pending' || r.status === 'listed') : null
  if (next && !first) return console.log('All discovered subjects processed.')
  for (const pass of ['listings','details'] as const) {
    const jobs = departmentJobs(db, terms, pass, first?.subject)
    console.log(pass, jobs.length, 'term and subject pairs remaining')
    if (jobs.length) {
      await run(db, jobs, pass === 'listings' ? 'listings' : 'backfill', undefined, true)
      if (pass === 'listings') await delay(2000)
    }
  }
  console.log('Finished', first?.subject ?? 'all discovered subjects', terms.join(', '))
}

async function syncLevels(db: Connection, terms: string[], missingOnly = false) {
  const synced = db.prepare('SELECT 1 FROM level_syncs WHERE term=? AND level=?')
  for (const term of terms) {
    for (const level of levels) {
      if (missingOnly && synced.get(term,level)) continue
      checkPause()
      await delay(2000)
      await run(db,null,'import',{terms:[term],read:(page,term,db) => readLevel(page,term,db,level)},true)
    }
  }
}

async function archive(db:Connection, terms:string[]) {
  for (const term of terms) {
    if (db.prepare('SELECT 1 FROM banner_subjects WHERE term=? LIMIT 1').get(term)) continue
    checkPause()
    await delay(2000)
    await run(db,null,'import',{terms:[term],read:discover},true)
  }
  await syncLevels(db,terms,true)
  await departments(db,terms,false)
}

async function main() {
  const args = process.argv.slice(2)
  if (args[0] === '--backfill' || args[0] === '--archive') {
    const job = args[0] === '--backfill' ? scope(args.slice(1,3)) : null
    const rest = job ? args.slice(3) : args
    if (rest.length && rest[0] !== '--archive') throw new Error(usage)
    const terms = rest.length ? termList(rest.slice(1)) : []
    const db = openDatabase()
    try {
      if (job) {
        const {total,missing} = detailBackfill(db,job)
        console.log(job.term,job.subject,missing,'of',total,'sections need details')
        if (missing) await run(db,[job],'backfill',undefined,true)
      }
      if (terms.length) await archive(db,terms)
      return
    } finally { db.close() }
  }
  if (['--discover','--levels','--coverage','--all','--next'].includes(args[0])) {
    const terms = termList(args.slice(1))
    const db = openDatabase()
    try {
      if (args[0] === '--discover') return await run(db, null, 'import', {terms, read:discover})
      if (args[0] === '--levels') return await syncLevels(db,terms)
      if (args[0] === '--coverage') {
        const rows = coverage(db, terms)
        console.table(rows)
        for (const term of terms) {
          const group = rows.filter(r => r.term === term)
          const totals = ['complete','listed','empty','pending'].map(s => s + ' ' + group.filter(r => r.status === s).length)
          console.log(term, totals.join(', '), 'sections', group.reduce((sum,r) => sum + r.sections, 0),
            'with details',group.reduce((sum,r) => sum + r.detailed, 0))
        }
        return
      }
      return await departments(db, terms, args[0] === '--next')
    } finally { db.close() }
  }
  const refresh = args[0] === '--refresh'
  if (refresh) args.shift()
  const listings = !refresh && args[0] === '--listings'
  if (listings) args.shift()
  if (args.length === 1 && args[0] === '--help') return console.log(refresh ? refreshUsage : usage)
  const plan = refresh || (args.length === 1 && args[0] === '--terms') ? null : planImports(args)
  if (plan?.dryRun) {
    console.log('Preview only. No Banner requests or database changes.')
    console.table(plan.jobs)
    return
  }
  const options = refresh ? refreshPlan(args) : null
  const db = openDatabase()
  try {
    if (listings && plan) {
      const exists = db.prepare('SELECT 1 FROM imports WHERE term = ? AND subject = ?')
      const jobs = plan.jobs.filter(j => !exists.get(j.term,j.subject))
      if (!jobs.length) return console.log('All selections already have listings.')
      return await run(db, jobs, 'listings')
    }
    if (!options) return await run(db, plan?.jobs ?? null, 'import')
    const mode = options.full ? 'full' : 'seats'
    console.log('Refresh mode:', mode, options.minutes ? 'every ' + options.minutes + ' minutes' : 'once')
    await schedule(async () => {
      const jobs = selectTargets(refreshTargets(db), options.jobs)
      if (!jobs.length) {
        console.log('No active imported subjects to refresh.')
        return false
      }
      if (options.dryRun) {
        console.table(jobs)
        return false
      }
      return run(db, jobs, mode)
    }, options.minutes)
  } finally {
    db.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => {
  console.error('Import failed:', error instanceof Error ? error.message : error)
  process.exitCode = 1
})
