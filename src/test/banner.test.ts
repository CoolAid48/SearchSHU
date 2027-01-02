import assert from 'node:assert/strict'
import test from 'node:test'
import { parseBanner } from '../scraper/banner.js'
import { loadBanner } from '../scraper/source.js'

const sample = {term:'202601', subject:'TEST', courseNumber:'0123', courseTitle:'Sample', courseReferenceNumber:'00001'}
const page = (rows: unknown[], totalCount = rows.length, pageOffset = 0) =>
  ({success:true, data:rows, totalCount, pageOffset})

test('offline fixture groups sections and preserves leading zeros, multiple meetings and variable credits', async () => {
  const {payload, sample} = await loadBanner()
  assert.equal(sample, true)
  const {courses, sectionCount} = parseBanner(payload)
  assert.equal(sectionCount, 3)
  assert.equal(courses.length, 2)
  assert.equal(courses[0].code, 'DEMO 0101')
  const [first, second] = courses[0].sections
  assert.equal(first.crn,'00123')
  assert.deepEqual(first.instructors, ['Alex Example','Sam Sample'])
  assert.deepEqual(first.meetings[0].days,['monday','wednesday'])
  assert.equal(first.meetings[0].start,'09:30')
  assert.equal(first.meetings[1].room,'Lab 1')
  assert.equal(first.waitlistSeats,2)
  assert.equal(second.seats,0)
  assert.equal(second.open,false)
  assert.equal(courses[1].sections[0].seats,null)
  assert.equal(courses[1].sections[0].creditHigh,3)
})

test('SHU search pages group sections across pages and keep section faculty separate from meeting assignments', async () => {
  const {payload, sample} = await loadBanner('fixtures/banner-shu-demo.json')
  assert.equal(sample, true)
  const result = parseBanner(payload)
  assert.equal(result.sectionCount, 3)
  assert.deepEqual(result.courses.map(course => course.code), ['DEMO 0101', 'DEMO 0200'])
  const [first, second] = result.courses[0].sections
  assert.deepEqual([first.section, second.section], ['BA', 'BB'])
  assert.equal(first.credits, 3)
  assert.deepEqual(first.instructors, ['Alex Example'])
  assert.deepEqual(first.meetings[0].instructors, [])
  assert.deepEqual(second.instructors, ['Sam Sample', 'Lee Example'])
  assert.doesNotMatch(JSON.stringify(result), /example\.invalid|demo-only|bannerId|emailAddress/)

  const project = result.courses[1].sections[0]
  assert.deepEqual([project.credits, project.creditLow, project.creditHigh], [null, 1, 3])
  assert.deepEqual(project.instructors, [])
  assert.deepEqual(project.meetings, [
    {days: [], start: null, end: null, building: null, room: null, instructors: []}
  ])
})

test('validates search mode and uses courseNumber as the identifier even with a display label', () => {
  const search = page([{...sample, courseDisplay: '0123 Honors'}])
  for (const pathMode of ['search', null, undefined]) {
    assert.equal(parseBanner({...search, pathMode}).courses[0].code, 'TEST 0123')
  }
  assert.throws(() => parseBanner({...search, pathMode: 'registration'}), /pathMode/)
  assert.throws(() => parseBanner(page([{...sample, courseDisplay: 123}])), /courseDisplay/)
  assert.throws(() => parseBanner(page([{...sample, faculty: [{bannerId: 'private'}]}])), /displayName/)
})

test('resolves fixed credits without turning a range or unknown value into a fixed amount', () => {
  const credits = (values: object) => parseBanner(page([{...sample, ...values}])).courses[0].sections[0].credits
  assert.equal(credits({creditHours: null, creditHourLow: 0, creditHourHigh: null}), 0)
  assert.equal(credits({creditHours: 1.5, creditHourLow: 1, creditHourHigh: 3}), 1.5)
  assert.equal(credits({creditHourLow: 1, creditHourIndicator: 'TO'}), null)
  assert.equal(credits({creditHourLow: 1, creditHourHigh: 3}), null)
  assert.equal(credits({}), null)
  assert.throws(() => credits({creditHourLow: 3, creditHourHigh: 1}), /credit range/)
  assert.throws(() => credits({creditHourLow: -1}), /credit/i)
})

test('allowlists display fields and keeps missing values unknown', () => {
  const row = {...sample, faculty:[{displayName:'Example',emailAddress:'hidden',bannerId:'hidden'}], privateField:'hidden'}
  const result = parseBanner(page([row]))
  assert.ok(!JSON.stringify(result).includes('hidden'))
  assert.deepEqual(result.courses[0].sections[0].instructors,['Example'])
  assert.equal(result.courses[0].sections[0].credits,null)
})

test('accepts consecutive pages and rejects missing, repeated or changing pages', () => {
  const first = page([sample],2)
  const second = page([{...sample,courseReferenceNumber:'00002'}],2,1)
  assert.equal(parseBanner([first, second]).sectionCount,2)
  assert.throws(() => parseBanner(first), /Incomplete/)
  assert.throws(() => parseBanner([first,first]), /overlapping/)
  assert.throws(() => parseBanner([first,{...second,totalCount:4}]), /changed/)
})

test('rejects duplicate CRNs, mixed semesters and failed searches', () => {
  assert.throws(() => parseBanner(page([sample,sample])), /Duplicate/)
  assert.throws(() => parseBanner(page([sample,{...sample,term:'202602'}])), /Mixed terms/)
  assert.throws(() => parseBanner({...page([sample]),success:false}), /successful/)
  assert.throws(() => parseBanner(page([])), /Empty/)
  assert.throws(() => parseBanner({courses:[]}), /successful/)
})

test('rejects malformed times, seat values and missing course identifiers', () => {
  assert.throws(() => parseBanner(page([{...sample,meetingsFaculty:[{meetingTime:{beginTime:'2561'}}]}])), /meeting time/)
  assert.throws(() => parseBanner(page([{...sample,seatsAvailable:'5'}])), /seatsAvailable/)
  assert.throws(() => parseBanner(page([{...sample,courseNumber:null}])), /courseNumber/)
})

test('HTML, web URLs and flags cannot run a local preview', async () => {
  for (const input of ['--public','page.html','https://example.org/banner.json']) {
    await assert.rejects(loadBanner(input), /local Banner JSON/)
  }
})
