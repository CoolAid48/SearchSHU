import assert from 'node:assert/strict'
import test from 'node:test'
import { easternTime, meetingZone, weeklyPlan } from '../schedule.js'
import { parseBanner } from '../scraper/banner.js'
import { loadBanner } from '../scraper/source.js'

const {payload}=await loadBanner()
const template = parseBanner(payload).courses[0].sections[0]
function entry(crn:string,days:string[],start:string|null,end:string|null) {
  const meeting = {...template.meetings[0],days,start,end}
  const section = {...template,crn,meetings:[meeting],delivery:[],available:null}
  return {crn,code:'DEMO ' + crn,section}
}

test('Eastern times display correctly at midnight, noon and in the evening',()=>{
  assert.deepEqual(['00:00','09:05','12:10','18:30'].map(easternTime),['12:00 AM','9:05 AM','12:10 PM','6:30 PM'])
})

test('weekly plan sorts sessions, deduplicates, flags overlaps in both directions and permits adjacent classes',()=>{
  const a=entry('00101',['monday','wednesday'],'08:00','09:15')
  const b=entry('00102',['monday'],'09:15','10:30')
  const c=entry('00103',['wednesday'],'08:45','10:00')
  a.section.meetings.push(a.section.meetings[0])
  const {week,conflicts}=weeklyPlan([c,b,a])
  assert.deepEqual(week.get('monday')?.map(m=>m.crn),[a.crn,b.crn])
  assert.ok(week.get('wednesday')?.every(m=>m.conflict))
  assert.equal(conflicts.size,2)
  assert.deepEqual([...conflicts.get(a.crn)!],[c.crn])
  assert.deepEqual([...conflicts.get(c.crn)!],[a.crn])
})

test('weekends are included and untimed or missing sections cause no spurious conflicts',()=>{
  const {week,conflicts}=weeklyPlan([
    entry('00010',['sunday'],'13:00','14:00'),entry('00011',['sunday'],null,null),
    entry('00012',[],'13:00','14:00'),{code:'DEMO 0300',crn:'00013'}
  ])
  assert.equal(week.get('sunday')?.length,1)
  assert.equal(conflicts.size,0)
})

test('Eastern labels follow the selected semester even when browsing in another season',()=>{
  assert.equal(meetingZone('202705',Date.UTC(2026,6,10)),'EST')
  assert.equal(meetingZone('202620',Date.UTC(2027,0,10)),'EDT')
  assert.equal(meetingZone('202710',Date.UTC(2026,6,10)),'EST')
  assert.equal(meetingZone('202730',Date.UTC(2027,0,10)),'EDT')
})

test('spring and fall labels switch at New York daylight-saving boundaries',()=>{
  assert.equal(meetingZone('202710',Date.parse('2027-03-14T06:59Z')),'EST')
  assert.equal(meetingZone('202710',Date.parse('2027-03-14T07:00Z')),'EDT')
  assert.equal(meetingZone('202630',Date.parse('2026-11-01T05:59Z')),'EDT')
  assert.equal(meetingZone('202630',Date.parse('2026-11-01T06:00Z')),'EST')
})
