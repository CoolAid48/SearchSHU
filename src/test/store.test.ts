import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { parseBanner } from '../scraper/banner.js'
import { makeSnapshot } from '../scraper/snapshots.js'
import { loadBanner } from '../scraper/source.js'
import { createSearch } from '../search.js'
import { addListings, openDatabase, saveTermLabels, storeImports } from '../database/store.js'

const {payload} = await loadBanner('fixtures/banner-shu-demo.json')
const scope = {term:'209910', subject:'DEMO'}
const initial = makeSnapshot(scope, parseBanner(payload), '2026-01-01T00:00:00.000Z')
const newer = '2026-01-02T00:00:00.000Z'
const all = new URLSearchParams()

test('listing imports commit once and cannot replace richer section data', t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  assert.equal(addListings(db, initial), 1)
  const full = structuredClone(initial)
  full.createdAt = newer
  full.courses[0].sections[0].details = {description:'Art', attributes:[], prerequisites:null, restrictions:null}
  assert.equal(storeImports(db, [full]), 1)
  assert.equal(addListings(db, {...initial, createdAt:'2026-02-01T00:00:00.000Z'}), 0)
  assert.equal(createSearch(db).search(all)[0].sections[0].details?.description, 'Art')
})

test('view-only terms retain reported seats but cannot appear open, including after a status change', t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const data = structuredClone(initial)
  data.courses[0].sections[0].seats = 5
  data.courses[0].sections[0].open = true
  storeImports(db, [data])
  const {terms, search} = createSearch(db)
  const open = new URLSearchParams('open=1')
  assert.equal(search(open).length, 1)
  saveTermLabels(db, [{code:scope.term, description:'Spring 2099 (View Only)'}, {code:'209930', description:'Fall 2099'}])
  assert.equal(terms().length, 1)
  assert.equal(terms()[0].viewOnly, true)
  assert.equal(search(open).length, 0)
  const section = search(all)[0].sections[0]
  assert.deepEqual([section.seats, section.open, section.available], [5,false,null])
  saveTermLabels(db, [{code:scope.term, description:'Spring 2099'}])
  assert.equal(search(open)[0].sections[0].available, 5)
})

test('round-trips section details, meetings, leading zeros and nullable fields', t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const snapshot = structuredClone(initial)
  snapshot.courses[0].sections[0].details = {
    description:'A & B', prerequisites:'DEMO 0100', restrictions:null, attributes:['Writing','Lab']
  }
  assert.equal(storeImports(db, [snapshot]), 1)
  const [course] = createSearch(db).search(all)
  assert.equal(course.updated, snapshot.createdAt)
  assert.equal(course.sections[0].crn, '00123')
  assert.deepEqual(course.sections[0], {...snapshot.courses[0].sections[0], available:null, delivery:[]})
  assert.equal(course.sections[1].details, undefined)
  assert.deepEqual(course.sections[1].meetings, snapshot.courses[0].sections[1].meetings)
  assert.deepEqual(db.pragma('foreign_key_check'), [])
})

test('duplicate CRNs roll back the entire update, including deleted rows', t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  storeImports(db, [initial])
  const {search} = createSearch(db)
  const before = search(all)
  const invalid = structuredClone(initial)
  invalid.createdAt = newer
  invalid.courses[0].sections[0].title = 'Should roll back'
  invalid.courses[1].sections[0].crn = '00123'
  assert.throws(() => storeImports(db, [invalid]), /UNIQUE/)
  assert.deepEqual(search(all), before)
  assert.throws(() => storeImports(db, [{...invalid, sectionCount:20}]), /complete/)
  assert.deepEqual(search(all), before)
})

test('a refresh removes stale sections only in its term and subject', t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const fall = {...initial, termCode:'209930', termName:'Fall 2099'}
  const other = makeSnapshot({term:'209910', subject:'LAB'}, parseBanner({
    success:true, totalCount:1, data:[{term:'209910', termDesc:initial.termName, subject:'LAB',
      subjectDescription:'Laboratory', courseNumber:'0001', courseReferenceNumber:'00099',
      courseTitle:'Methods', creditHours:1}]
  }), initial.createdAt)
  storeImports(db, [initial,fall,other])
  const {search, terms} = createSearch(db)
  assert.deepEqual(terms().map(t => t.code), ['209930','209910'])
  assert.deepEqual(terms()[1].credits, [1,3])
  const next = structuredClone(initial)
  next.createdAt = newer
  next.courses = next.courses.slice(1)
  next.sectionCount = 1
  assert.equal(storeImports(db, [next]), 1)
  assert.equal(storeImports(db, [next, initial]), 0)
  assert.deepEqual(search(new URLSearchParams('term=209910')).map(c => c.code), ['DEMO 0200','LAB 0001'])
  assert.equal(search(new URLSearchParams('term=209910&q=00123')).length, 0)
  assert.equal(search(new URLSearchParams('term=Fall+2099&q=00123')).length, 1)
  assert.equal(search(all).length, 2)
  assert.deepEqual(db.pragma('foreign_key_check'), [])
})

test('concurrent connections see committed updates and a new process can open the file', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'searchshu-db-'))
  t.after(() => rm(dir, {recursive:true, force:true}))
  // Use process boundaries to release all native statement handles on Windows.
  const script = fileURLToPath(new URL('./fixtures/connections.js', import.meta.url))
  const file = join(dir, 'local.sqlite')
  execFileSync(process.execPath, [script, file, 'import'], {input:JSON.stringify(initial)})
  execFileSync(process.execPath, [script, file, 'verify'])
})
