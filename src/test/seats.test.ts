import assert from 'node:assert/strict'
import test from 'node:test'
import { collect, makeSnapshot } from '../scraper/snapshots.js'
import { loadBanner } from '../scraper/source.js'
import { refreshPlan, schedule, selectTargets } from '../scraper/refresh.js'
import { createSearch } from '../search.js'
import { openDatabase, saveTermLabels, storeImports } from '../database/store.js'
import { refreshTargets, seatHistory, updateSeats } from '../database/seats.js'

const scope = {term:'209910', subject:'DEMO'}
const {payload} = await loadBanner('fixtures/banner-shu-demo.json')
const pages = payload as unknown[]
const sample = await collect(scope, async i => pages[i])
const time = (hour:number) => new Date(Date.UTC(2026,11,5,hour)).toISOString()
function at(hour:number, seats:number | null) {
  const data = makeSnapshot(scope, structuredClone(sample), time(hour))
  const section = data.courses[0].sections[0]
  section.seats = seats
  section.open = seats === null ? null : seats > 0
  return data
}

test('seat checks preserve details, skip duplicates and stale checks, and retain history across full imports', t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const first = at(0,0)
  const info = {description:'Sample', prerequisites:null, restrictions:null, attributes:[]}
  first.courses[0].sections[0].details = info
  storeImports(db,[first])
  const history = () => seatHistory(db,scope.term,'00123')
  assert.equal(history().length,1)
  assert.equal(updateSeats(db,at(1,4)),1)
  assert.equal(updateSeats(db,at(2,4)),1)
  assert.equal(updateSeats(db,at(1,9)),0)
  assert.equal(storeImports(db,[at(1,0)]),0)
  const course = createSearch(db).search(new URLSearchParams('open=1'))[0]
  assert.deepEqual(course.sections[0].details,info)
  assert.equal(course.updated,time(0))
  assert.equal(course.seatsChecked,time(2))
  assert.deepEqual(history().map(e=>e.available),[4,0])
  assert.equal(history()[0].lastChecked,time(2))
  assert.deepEqual(history().map(e=>e.observedAt),[time(1),time(0)])
  const check = at(3,6)
  check.courses[0].sections[0].crossListSeats = 2
  updateSeats(db,check)
  storeImports(db,[at(4,null)])
  assert.deepEqual(history().map(e=>e.available),[null,2,4,0])
  assert.deepEqual(seatHistory(db,'209930','00123'),[])
})

test('a different CRN rolls back earlier seat changes and view-only terms are excluded', t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  storeImports(db,[at(0,1)])
  const next = at(1,2)
  next.courses[1].sections[0].crn = '99999'
  assert.throws(() => updateSeats(db,next), /Sections changed/)
  assert.equal(createSearch(db).search(new URLSearchParams())[0].sections[0].seats,1)
  assert.deepEqual(refreshTargets(db),[scope])
  saveTermLabels(db,[{code:scope.term,description:'Spring 2099 (View Only)'}])
  assert.deepEqual(refreshTargets(db),[])
  assert.throws(() => updateSeats(db,at(2,4)), /active term/)
  assert.deepEqual(seatHistory(db,scope.term,'00123'),[])
})

test('history returns the most recent 20 observations with changes to capacity and waitlist', t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  storeImports(db,[at(0,1)])
  for (let i=1; i<=21; i++) {
    const next = at(i,1)
    next.courses[0].sections[0].waitlistSeats = i
    updateSeats(db,next)
  }
  const history = seatHistory(db,scope.term,'00123')
  assert.equal(history.length,20)
  assert.equal(history[0].waitlistSeats,21)
  assert.equal(history.at(-1)?.waitlistSeats,2)
})

test('refresh selects only imported scopes, defaults to a single seat check and validates intervals', () => {
  assert.deepEqual(refreshPlan([]),{full:false,dryRun:false,minutes:undefined,jobs:undefined})
  const plan = refreshPlan(['--dry-run','--full','--every','60','209910','DEMO'])
  assert.equal(plan.dryRun,true)
  assert.equal(plan.full,true)
  assert.deepEqual(selectTargets([scope],plan.jobs),[scope])
  assert.throws(() => selectTargets([],plan.jobs),/not been imported/)
  for (const value of ['0','-2','1.5','NaN','10081']) assert.throws(()=>refreshPlan(['--every',value]))
})

test('a scheduled pass waits for completion, then stops after failure without another timer', async () => {
  const log: string[] = []
  let count = 0
  await schedule(async () => {
    log.push('start')
    await Promise.resolve()
    log.push('end')
    return ++count < 2
  },60,async ms => {log.push(String(ms))})
  assert.deepEqual(log,['start','end','3600000','start','end'])
  await schedule(async () => {count++; return true})
  assert.equal(count,3)
})
