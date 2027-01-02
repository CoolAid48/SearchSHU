import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadBanner } from '../scraper/source.js'
import { collect, scope, loadSnapshots, makeSnapshot, Unavailable } from '../scraper/snapshots.js'
import { planImports, runBatch } from '../scraper/batch.js'
import { openDatabase, storeImports } from '../database/store.js'
import { detailBackfill } from '../database/backfill.js'
import { createSearch } from '../search.js'
import { coverage, departmentJobs, saveSubjects, termList } from '../scraper/subjects.js'

const request = scope(['209910', 'demo'])
const {payload} = await loadBanner('fixtures/banner-shu-demo.json')
const pages = payload as unknown[]

test('backfill saves complete panels per CRN and skips them when a failed subject resumes', async t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const sample = await collect(request, async i => pages[i])
  const original = makeSnapshot(request,sample,'2026-01-01T00:00:00.000Z')
  storeImports(db,[original])
  const read = async (fail:boolean) => {
    const checkpoint = detailBackfill(db,request)
    return collect(request,async i=>pages[i],async (_,crn,i,total,code) =>
      checkpoint.read(crn,code,total,async () => {
        visits.push(crn)
        if (fail && i === 2) throw new Error('HTTP 503')
        return {description:null,prerequisites:null,restrictions:null,attributes:[]}
      }))
  }
  const visits:string[] = []
  const history = db.prepare('SELECT * FROM seat_history')
  const before = history.all()
  await assert.rejects(read(true), /503/)
  assert.equal(detailBackfill(db,request).missing,2)
  const retry = await read(false)
  assert.deepEqual(visits,['00123','00124','00124','00125'])
  assert.equal(detailBackfill(db,request).missing,0)
  assert.equal(retry.sectionCount,3)
  assert.deepEqual(history.all(),before)
  const checkpoint = detailBackfill(db,request)
  await assert.rejects(checkpoint.read('00123','DEMO 9999',3,async()=>assert.fail()), /changed/)
  await assert.rejects(checkpoint.read('00123','DEMO 0100',4,async()=>assert.fail()), /changed/)
})

test('queue groups terms under one code and resumes listings and details independently', async t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const terms = termList(['209910,209930','209910'])
  assert.deepEqual(terms, ['209910','209930'])
  assert.throws(() => termList(['209910','*']))
  assert.throws(() => coverage(db, terms), /Discover/)
  const demo = {code:'DEMO', description:'DEMO - Demo'}
  const art = {code:'ART', description:'Art'}
  saveSubjects(db, terms[0], [demo,art])
  saveSubjects(db, terms[1], [art,demo])
  assert.throws(() => saveSubjects(db, terms[0], [demo,demo]))
  assert.throws(() => saveSubjects(db, terms[1], []))
  assert.deepEqual(departmentJobs(db,terms,'listings').map(j => j.subject+j.term),
    ['ART209910','ART209930','DEMO209910','DEMO209930'])
  const sample = await collect(request, async i => pages[i])
  storeImports(db,[makeSnapshot(request,sample,'2026-01-01T00:00:00.000Z')])
  db.prepare("UPDATE banner_subjects SET checked_empty=1 WHERE subject='ART'").run()
  assert.deepEqual(departmentJobs(db,terms,'listings'), [{subject:'DEMO',term:'209930'}])
  assert.deepEqual(departmentJobs(db,terms,'details'), [request])
  assert.deepEqual(departmentJobs(db,terms,'details','ART'), [])
  for (const course of sample.courses) for (const section of course.sections) {
    section.details = {description:null, prerequisites:null, restrictions:null, attributes:[]}
  }
  storeImports(db,[makeSnapshot(request,sample,'2026-01-02T00:00:00.000Z')])
  assert.deepEqual(departmentJobs(db,terms,'details'), [])
  assert.deepEqual(coverage(db,terms).map(r => r.status), ['empty','empty','complete','pending'])
})

test('batch plans preserve the single import, expand term lists and deduplicate pairs in order', () => {
  assert.deepEqual(planImports(['209910','demo']), {jobs:[request], dryRun:false})
  const {jobs,dryRun} = planImports(['--dry-run','209910,209930','demo,LAB','Demo','209930','Other'])
  assert.equal(dryRun,true)
  assert.deepEqual(jobs.map(s => s.term + '/' + s.subject), [
    '209910/DEMO','209910/LAB','209930/DEMO','209930/LAB','209930/OTHER'
  ])
  for (const args of [[], ['--dry-run'], ['209910','DEMO','209930'], ['209910','209930','DEMO'],
    ['209910','DEMO','--all'], ['209910,','DEMO'], ['209910','DEMO','209930','*']]) {
    assert.throws(() => planImports(args))
  }
})

test('a batch commits complete selections independently, skips confirmed gaps and stops on a failure', async t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const {jobs} = planImports(['209910','DEMO','LAB','209930','DEMO','LAB','OTHER'])
  const sample = await collect(request, async i => pages[i])
  const visits: string[] = []
  const results = await runBatch(jobs, async (job, index) => {
    visits.push(job.term + job.subject)
    if (index === 1) throw new Unavailable('No matching subject')
    if (index === 3) throw new Error('HTTP 429')
    return makeSnapshot(job, {...sample,termCode:job.term,termName:job.term}, '2026-02-01T00:00:00.000Z')
  }, snapshot => storeImports(db,[snapshot]))
  assert.deepEqual(visits, ['209910DEMO','209910LAB','209930DEMO','209930LAB'])
  assert.deepEqual(results.map(r => r.status), ['saved','unavailable','saved','failed','pending'])
  assert.deepEqual(createSearch(db).terms().map(t => t.code), ['209930','209910'])
})

test('a mismatched batch result cannot overwrite another term or subject', async () => {
  const data = await collect(request, async i => pages[i])
  let writes = 0
  const [result] = await runBatch([{...request, subject:'OTHER'}],
    async () => makeSnapshot(request, data, '2026-02-01T00:00:00.000Z'), () => ++writes)
  assert.equal(result.status,'failed')
  assert.equal(writes,0)
})

test('only a confirmed empty first page counts as unavailable', async () => {
  const empty = {success:true, pathMode:'search', data:[], totalCount:0, pageOffset:0}
  await assert.rejects(collect(request,async () => empty), Unavailable)
  await assert.rejects(collect(request,async i => i ? {...empty,pageOffset:2,totalCount:3} : pages[0]), /Missing sections/)
})

test('requires one term and one literal subject code', () => {
  assert.deepEqual(request, {term:'209910', subject:'DEMO'})
  for (const args of [[], ['202710'], ['20','CSAS'], ['202710','*'], ['202710','CSAS','MATH']]) {
    assert.throws(() => scope(args), /one Banner term/)
  }
})

test('reads each page once and rejects wrong scopes, failed, repeated or missing pages', async () => {
  const visits: number[] = []
  const result = await collect(request, async i => { visits.push(i); return pages[i] })
  assert.deepEqual(visits, [0,1])
  assert.equal(result.sectionCount, 3)
  for (const wrong of [{...request,term:'209920'}, {...request,subject:'OTHER'}]) {
    await assert.rejects(collect(wrong, async () => pages[0]), /different term or subject/)
  }
  await assert.rejects(collect(request, async () => pages[0]), /pagination/)
  await assert.rejects(collect(request, async i => i ? null : pages[0]), /successful/)
  await assert.rejects(collect(request, async () => ({success:false})), /successful/)
  await assert.rejects(collect(request, async () => ({
    success:true, pathMode:'search', pageOffset:0, totalCount:0, data:[]
  })), /No sections/)
})

test('large subjects can finish beyond page 25, with a safety limit for runaway pagination', async () => {
  const data = await collect(request, async i => ({
    success:true, pathMode:'search', pageOffset:i, totalCount:26,
    data:[{...request,courseReferenceNumber:String(10000+i),courseNumber:'1100',courseTitle:'Intro'}]
  }))
  assert.equal(data.sectionCount, 26)
  let calls = 0
  await assert.rejects(collect(request, async i => {
    calls++
    return {success:true, pathMode:'search', pageOffset:i, totalCount:101, data:[request]}
  }), /100-page/)
  assert.equal(calls, 100)
})

test('reads details by term and CRN before advancing pages and keeps section rules distinct', async () => {
  const events: string[] = []
  const result = await collect(request, async i => {
    events.push('page ' + i)
    return pages[i]
  }, async (term, crn, position, total) => {
    events.push(position + '/' + total + ' ' + term + '/' + crn)
    return {description:'Example', prerequisites:null, restrictions:'Rule ' + crn, attributes:[]}
  })
  assert.deepEqual(events, ['page 0','1/3 209910/00123','2/3 209910/00124','page 1','3/3 209910/00125'])
  assert.deepEqual(result.courses[0].sections.map(s => s.details?.restrictions), ['Rule 00123','Rule 00125'])
})

test('a failed detail tab aborts the import without loading the next page', async () => {
  let calls = 0
  await assert.rejects(collect(request, async i => {
    calls++
    return pages[i]
  }, async () => { throw new Error('failed tab') }), /failed tab/)
  assert.equal(calls, 1)
})

test('migration selects the newest snapshot per scope and ignores local previews', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'searchshu-'))
  t.after(() => rm(folder, {recursive:true, force:true}))
  await writeFile(join(folder,'preview.json'), JSON.stringify(payload))
  await writeFile(join(folder,'partial.tmp'), 'incomplete')
  assert.deepEqual(await loadSnapshots(folder), [])
  const result = await collect(request, async i => pages[i])
  const snapshot = makeSnapshot(request, result, '2026-01-01T00:00:00.000Z')
  await writeFile(join(folder,'209910-DEMO-2026-01-01T00-00-00-000Z.json'), JSON.stringify(snapshot))
  const [saved] = await loadSnapshots(folder)
  assert.doesNotMatch(JSON.stringify(saved), /bannerId|emailAddress|example\.invalid/)
  await assert.rejects(collect(request, async i => {
    if (i) throw new Error('offline')
    return pages[i]
  }), /offline/)
  assert.deepEqual(await loadSnapshots(folder), [saved])
  const earlier = '2000-01-01T00:00:00.000Z'
  await writeFile(join(folder,'209910-DEMO-2000-01-01T00-00-00-000Z.json'),
    JSON.stringify({...saved, createdAt:earlier}))
  assert.deepEqual(await loadSnapshots(folder), [saved])
})
