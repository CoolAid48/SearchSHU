import test from 'node:test'
import assert from 'node:assert/strict'
import { createSearch, deliveryMethods } from '../search.js'
import { openDatabase, saveTermLabels, storeImports } from '../database/store.js'
import { parseBanner } from '../scraper/banner.js'
import { loadBanner } from '../scraper/source.js'
import type { Snapshot } from '../scraper/snapshots.js'
import { faculty } from '../profiles.js'
import { bannerText, instructorName } from '../text.js'
import { importProgress } from '../database/progress.js'
import { syncLevel } from '../scraper/levels.js'

const {payload} = await loadBanner()
const snapshot: Snapshot = {...parseBanner(payload), source:'shu-banner', version:1,
  subject:'DEMO', createdAt:'2099-01-01T00:00:00.000Z'}
function run(data: Snapshot[], query = '') {
  const db = openDatabase(':memory:')
  try {
    storeImports(db, data)
    const {search, terms} = createSearch(db)
    return {courses:search(new URLSearchParams(query)), terms:terms()}
  } finally {
    db.close()
  }
}
const find = (query: string) => run([snapshot], query).courses

test('empty imports yield no terms or courses', () => {
  assert.deepEqual(run([]).terms, [])
  assert.deepEqual(run([]).courses, [])
})

test('campus, 7+ credits, day and level are checked on the same section', async t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const data = structuredClone(snapshot)
  const [a,b] = data.courses[0].sections
  Object.assign(a, {campus:'South Orange',credits:6})
  Object.assign(b, {campus:'Newark',credits:7})
  Object.assign(data.courses[1].sections[0], {campus:'Interprofessional Health',credits:15})
  storeImports(db,[data])
  const {terms,search} = createSearch(db)
  const results = (query:string) => search(new URLSearchParams(query)).flatMap(c=>c.sections.map(s=>s.crn))
  assert.deepEqual(results('credits=7%2B'),['00124','00125'])
  assert.deepEqual(results('credits=6'),['00123'])
  assert.deepEqual(results('campus=Newark'),['00124'])
  assert.deepEqual(results('campus=Newark&day=Fri'),[])
  assert.deepEqual(results('campus=South+Orange&credits=7%2B'),[])
  assert.deepEqual(results('campus=Interprofessional+Health&credits=7%2B'),['00125'])
  await syncLevel(db,data.termCode,'undergraduate',async()=>({success:true,pathMode:'search',pageOffset:0,totalCount:1,
    data:[{term:data.termCode,subject:'DEMO',courseNumber:'0101',courseReferenceNumber:a.crn}]}))
  assert.deepEqual(terms()[0].subjects[0].campuses.undergraduate,['South Orange'])
  assert.equal(terms()[0].subjects[0].campuses.all?.length,3)
  assert.deepEqual(results('campus=Newark'),['00124'])
  assert.deepEqual(results('campus=Newark&level=undergraduate'),[])
  assert.deepEqual(results('campus=Newark&graduate=1'),['00124'])
})

test('level, campus and subject metadata match the same CRN, including multiple levels', async t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const data = structuredClone(snapshot)
  const term = data.termCode
  const [a,b] = data.courses[0].sections
  a.campus = 'South Orange'
  b.campus = 'Newark'
  storeImports(db,[data])
  const {terms,search} = createSearch(db)
  const results = (query:string) => search(new URLSearchParams(query)).flatMap(c => c.sections.map(s => s.crn))
  const page = (...crns:string[]) => ({success:true, pathMode:'search', totalCount:crns.length, pageOffset:0,
    data:crns.map(crn=>({term,subject:'DEMO',courseNumber:crn==='00125'?'0200':'0101',courseReferenceNumber:crn}))})
  await syncLevel(db,term,'undergraduate',async()=>page(a.crn))
  await syncLevel(db,term,'graduate',async()=>page(b.crn))
  await syncLevel(db,term,'graduate-law',async()=>page(b.crn))
  await syncLevel(db,term,'professional',async()=>page('00125'))
  assert.deepEqual(results(''),[a.crn,b.crn,'00125'])
  assert.deepEqual(results('level=undergraduate'),[a.crn])
  assert.deepEqual(results('level=graduate&campus=South+Orange'),[])
  assert.deepEqual(results('level=graduate&campus=Newark'),[b.crn])
  assert.deepEqual(results('level=graduate-law&subject=DEMO'),[b.crn])
  assert.deepEqual(results('level=professional'),['00125'])
  assert.deepEqual(results('level=all'),[a.crn,b.crn,'00125'])
  assert.deepEqual(results('level=all&preview=1'),[a.crn])
  assert.deepEqual(results('level=invalid'),[a.crn,b.crn,'00125'])
  const locations = terms()[0].subjects[0].campuses
  assert.deepEqual(locations.undergraduate,['South Orange'])
  assert.deepEqual(locations.graduate,['Newark'])
  assert.deepEqual(locations['graduate-law'],['Newark'])
  assert.deepEqual(locations.professional,[])
  await assert.rejects(syncLevel(db,term,'graduate',async()=>({...page(),totalCount:1})),/Incomplete/)
  assert.deepEqual(results('level=graduate'),[b.crn])
  await syncLevel(db,term,'graduate',async()=>page())
  assert.deepEqual(results('level=graduate'),[])
  assert.deepEqual(results('level=graduate-law'),[b.crn])
  assert.equal(terms()[0].subjects[0].campuses.graduate,undefined)
  await syncLevel(db,term,'graduate-law',async()=>({...page(),data:null}))
  assert.deepEqual(results('level=graduate-law'),[])
  assert.deepEqual(results('level=undergraduate'),[a.crn])
})

test('Explore courses samples eligible South Orange subjects and ignores seat counts only for archives', async t => {
  const db = openDatabase(':memory:')
  t.after(()=>db.close())
  const term = snapshot.termCode
  const rows = [
    {subject:'ZERO',courseNumber:'0000'},
    {subject:'EDGE',courseNumber:'2000'}, {subject:'EDGE',courseNumber:'2000',openSection:false},
    {subject:'EDGE',courseNumber:'2000',campusDescription:'Newark'},
    {subject:'HIGH',courseNumber:'2001'}, {subject:'TEXT',courseNumber:'LAB'},
    {subject:'FULL',seatsAvailable:0}, {subject:'NONE',seatsAvailable:null},
    {subject:'CROS',crossListAvailable:0}, {subject:'FLAG',openSection:null},
    {subject:'AWAY',campusDescription:'Interprofessional Health'},
    {subject:'BOTH',openSection:false}, {subject:'BOTH',campusDescription:'Newark'},
    {subject:'MIXD',openSection:false}, {subject:'MIXD'}
  ].map((row,i)=>({term,courseTitle:'Sample',courseReferenceNumber:String(10000+i),
    courseNumber:'1100',openSection:true,seatsAvailable:5,maximumEnrollment:10,campusDescription:'South Orange',...row}))
  const subjects = [...new Set(rows.map(r=>r.subject))]
  storeImports(db,subjects.map(subject=>{
    const data = rows.filter(row=>row.subject===subject)
    return {...snapshot,subject,...parseBanner({success:true,totalCount:data.length,data})}
  }))
  const {search,summaries} = createSearch(db)
  const preview = new URLSearchParams('preview=1&level=all&campus=Newark')
  assert.deepEqual(summaries(preview),[])
  // The last course has a closed undergraduate section and an open graduate section.
  const undergrad = rows.slice(0,-1)
  await syncLevel(db,term,'undergraduate',async()=>({success:true,pathMode:'search',pageOffset:0,
    totalCount:undergrad.length,data:undergrad}))
  await syncLevel(db,term,'graduate',async()=>({success:true,pathMode:'search',pageOffset:0,
    totalCount:1,data:rows.slice(-1)}))
  assert.deepEqual(summaries(preview).map(c=>[c.code,c.openCount,c.sectionCount]),
    [['EDGE 2000',1,2],['ZERO 0000',1,1]])
  assert.deepEqual(search(preview).map(c=>c.code),['EDGE 2000','ZERO 0000'])
  assert.ok(summaries(new URLSearchParams()).some(c=>c.code==='HIGH 2001'))
  db.prepare('UPDATE sections SET is_open=0 WHERE term=?').run(term)
  assert.deepEqual(summaries(preview),[])
  saveTermLabels(db,[{code:term,description:'Spring 2099 (View Only)'}])
  const archived = search(preview)
  assert.equal(archived.length,3)
  assert.ok(archived.every(c=>!['HIGH','TEXT','AWAY'].includes(c.subject)))
  assert.ok(archived.flatMap(c=>c.sections).every(s=>s.campus==='South Orange' && s.available===null))
})

test('Explore courses never fills a second slot with the same subject', async t => {
  const db = openDatabase(':memory:')
  t.after(()=>db.close())
  const term = snapshot.termCode
  const data = ['1100','1200','1300','1400'].map((courseNumber,i)=>({
    term,subject:'DEMO',courseNumber,courseTitle:'Sample',courseReferenceNumber:String(10000+i),
    campusDescription:'South Orange',openSection:true,seatsAvailable:5
  }))
  storeImports(db,[{...snapshot,...parseBanner({success:true,totalCount:data.length,data})}])
  await syncLevel(db,term,'undergraduate',async()=>({success:true,pathMode:'search',pageOffset:0,
    totalCount:data.length,data}))
  const {summaries} = createSearch(db)
  const preview = new URLSearchParams('preview=1')
  assert.equal(summaries(preview).length,1)
  saveTermLabels(db,[{code:term,description:'Spring 2099 (View Only)'}])
  assert.equal(summaries(preview).length,1)
  assert.equal(summaries(new URLSearchParams()).length,4)
})

test('only scheduled courses appear, even if every section is full', () => {
  const current = structuredClone(snapshot)
  current.courses = current.courses.slice(0,1)
  current.sectionCount = 2
  for (const section of current.courses[0].sections) Object.assign(section, {campus:'South Orange',seats:0,open:false})
  const older = {...structuredClone(snapshot),termCode:'209801',termName:'Spring 2098'}
  for (const course of older.courses) for (const section of course.sections) section.campus='Newark'
  const data = [current,older,{...older,termCode:'209701',termName:'Spring 2097'}]
  const find = (query='')=>run(data,query).courses
  assert.deepEqual(find().map(c=>c.code),['DEMO 0101'])
  assert.equal(find()[0].sections.length,2)
  assert.equal(find('campus=Newark').length,0)
  assert.equal(find('open=1').length,0)
  assert.equal(find('term=209801').length,2)
})

test('delivery uses meetings within a single section, including mixed and unassigned locations', () => {
  const data = structuredClone(snapshot)
  const [a,b] = data.courses[0].sections
  const base = a.meetings[0]
  const meeting = (building:string | null) => ({...base,building})
  const web = meeting('ASYNCHRONOUS WEB')
  const remote = meeting('SYNCHRONOUS REMOTE')
  const hall = meeting('Jubilee Hall')
  const methods = (...times:typeof hall[]) => deliveryMethods(times,'Traditional')
  assert.deepEqual(methods(hall),['in-person'])
  assert.deepEqual(methods(remote),['online-synchronous'])
  assert.deepEqual(methods(web,remote),['online-asynchronous','online-synchronous'])
  assert.deepEqual(methods(hall,web),['hybrid'])
  assert.deepEqual(methods(meeting('Off Campus')),['in-person'])
  assert.deepEqual(methods(meeting('CLINICAL')),['in-person'])
  assert.deepEqual(methods(meeting('Off Campus'),remote),['hybrid'])
  assert.deepEqual(methods(meeting('NO')),[])
  assert.deepEqual(methods({...meeting(null),start:null,days:[]}),[])
  assert.deepEqual(methods(meeting(null)),['in-person'])
  a.meetings = [hall,remote]
  b.meetings = [web]
  b.campus = 'Newark'
  const results = (query:string) => run([data],query).courses.flatMap(c=>c.sections.map(s=>s.crn))
  assert.deepEqual(results('delivery=hybrid'),[a.crn])
  assert.deepEqual(results('delivery=hybrid&campus=Newark'),[])
  assert.deepEqual(results('delivery=online-asynchronous&campus=Newark'),[b.crn])
})

test('section-level eligibility overrides course numbers and survives subject replacements', async t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const term = snapshot.termCode
  const data = structuredClone(snapshot)
  data.courses[1].code = 'DEMO 5101'
  storeImports(db,[data])
  const {search,terms} = createSearch(db)
  const ids = (query = '') => search(new URLSearchParams(query)).flatMap(c => c.sections.map(s => s.crn))
  assert.deepEqual(ids('level=undergraduate'), ['00123','00124'])
  const page = (i:number) => ({success:true, pathMode:'search', totalCount:2, pageOffset:i,
    data:[{term,subject:'DEMO',courseNumber:i ? '5101' : '0101',courseReferenceNumber:i ? '00125' : '00124'}]})
  await syncLevel(db,term,'undergraduate',async i => page(i))
  assert.deepEqual(ids('level=undergraduate'), ['00124','00125'])
  assert.ok(terms()[0].subjects[0].campuses.undergraduate)
  assert.deepEqual(ids('graduate=0&q=00123'), [])
  assert.deepEqual(ids('graduate=1'), ['00123','00124','00125'])
  assert.deepEqual(ids('graduate=1&day=Fri&open=1'), ['00123'])
  assert.deepEqual(ids('level=undergraduate&q=Sam+Sample'), [])
  assert.deepEqual(ids('q=Sam+Sample'), ['00123'])
  assert.deepEqual(ids('graduate=1&q=Sam+Sample'), ['00123'])
  storeImports(db,[{...data,createdAt:'2099-01-02T00:00:00.000Z'}])
  assert.deepEqual(ids('level=undergraduate'), ['00124','00125'])
  await assert.rejects(syncLevel(db,term,'undergraduate',async i => i ? null : page(i)), /Incomplete/)
  await assert.rejects(syncLevel(db,term,'undergraduate',async i => ({...page(0),pageOffset:i})), /repeated/)
  await assert.rejects(syncLevel(db,'209902','undergraduate',async i => page(i)), /Invalid/)
  assert.deepEqual(ids('level=undergraduate'), ['00124','00125'])
  await syncLevel(db,term,'undergraduate',async () => ({...page(0),totalCount:1,
    data:[{term,subject:'OTHER',courseNumber:'0101',courseReferenceNumber:'00124'}]}))
  assert.deepEqual(ids('level=undergraduate'), [])
  assert.equal(terms()[0].subjects[0].campuses.undergraduate,undefined)
  assert.equal(ids('graduate=1').length,3)
})
test('a standalone four-letter subject is exact and respects section filters, other text still matches normally', () => {
  const honors: Snapshot = {...snapshot, subject:'HONS', ...parseBanner({
    success:true, totalCount:1, data:[{courseNumber:'101', courseTitle:'Demo Arts & Sciences',
      subject:'HONS',courseReferenceNumber:'00888',term:snapshot.termCode}]
  })}
  const codes = (q:string) => run([snapshot,honors],q).courses.map(course=>course.code)
  assert.deepEqual(codes('q=+dEmO+'),['DEMO 0101','DEMO 0200'])
  assert.deepEqual(codes('q=DEMO&subject=HONS'),[])
  assert.deepEqual(codes('q=demo&day=Fri'),['DEMO 0101'])
  assert.deepEqual(codes('q=Demo+Arts'),['HONS 101'])
  assert.deepEqual(codes('q=arts'),['HONS 101'])
  assert.deepEqual(codes('q=demo0101'),['DEMO 0101'])
})

test('delivery choices reflect actual campus and academic level pairs in one term', async t => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const data = structuredClone(snapshot)
  const [a,b] = data.courses[0].sections
  const meeting = a.meetings[0]
  a.campus = 'South Orange'
  a.meetings = [{...meeting,building:'Jubilee Hall'}]
  b.campus = 'Newark'
  b.meetings = [{...meeting,building:'SYNCHRONOUS REMOTE'}]
  data.courses[1].sections[0].meetings = []
  storeImports(db,[data])
  const term = data.termCode
  for (const [level,crn] of [['undergraduate',a.crn],['graduate',b.crn]] as const) {
    await syncLevel(db,term,level,async()=>({success:true,pathMode:'search',pageOffset:0,totalCount:1,
      data:[{term,subject:'DEMO',courseNumber:'0101',courseReferenceNumber:crn}]}))
  }
  const {delivery} = createSearch(db).terms()[0]
  assert.deepEqual(delivery['in-person'],{all:['South Orange'],undergraduate:['South Orange']})
  assert.deepEqual(delivery['online-synchronous'],{all:['Newark'],graduate:['Newark']})
  assert.equal(delivery.hybrid,undefined)
})

test('course codes accept mixed case, hyphens and spaces', () => {
  assert.equal(find('q=DeMo-0101')[0].sections.length, 2)
  assert.equal(find('q=demo+0101')[0].sections.length, 2)
})
test('instructor, CRN, labs and seat filters must match the same section', () => {
  assert.equal(find('q=Sam+Sample&day=Fri&open=1')[0].sections[0].crn, '00123')
  assert.equal(find('q=00124&open=1').length, 0)
  assert.equal(find('q=00124&day=Mon').length, 0)
  assert.equal(find('q=00124')[0].sections.length, 1)
})
test('unknown seats and closed cross-lists never count as open', () => {
  assert.equal(find('q=project&open=1').length, 0)
  const data = structuredClone(snapshot)
  const section = data.courses[0].sections[0]
  section.crossListSeats = 0
  assert.equal(run([data], 'open=1').courses.length, 0)
  section.crossListSeats = 2
  assert.equal(run([data], 'open=1').courses[0].sections[0].available, 2)
  section.open = false
  assert.equal(run([data], 'open=1').courses.length, 0)
})
test('semester and subject scope the results and filters leave input untouched', () => {
  assert.equal(find('term=209901&subject=DEMO&credits=3').length, 1)
  assert.equal(find('term=209902&q=00123').length, 0)
  assert.equal(find('subject=OTHER').length, 0)
  assert.equal(find('')[0].sections.length, 2)
  assert.deepEqual(run([snapshot]).terms[0].credits, [3])
})
test('search can match Banner names in either order and section-specific titles', () => {
  const data = structuredClone(snapshot)
  data.courses[0].sections[1].instructors = ['Example, Robin']
  data.courses[0].sections[1].title = 'Special Topics'
  for (const query of ['Example, Robin', 'Robin Example', 'Special Topics']) {
    const result = run([data], new URLSearchParams({q:query}).toString()).courses
    assert.equal(result[0].title, 'Special Topics')
    assert.equal(result[0].sections.length, 1)
    assert.deepEqual(result[0].sections[0].instructors, ['Robin Example'])
  }
})

test('Banner punctuation and faculty display use plain text and remain searchable', () => {
  const data = structuredClone(snapshot)
  const section = data.courses[0].sections[0]
  section.title = 'Law &amp;amp; Society&#39;s &ldquo;Future&rdquo; &#x2013; I'
  section.instructors = ['O&#39;Brien, Anne Marie', 'José Lee']
  section.meetings[0].instructors = section.instructors
  for (const q of ['Law & Society’s', "Anne Marie O'Brien", 'O’Brien, Anne Marie']) {
    const [course] = run([data], new URLSearchParams({q}).toString()).courses
    assert.equal(course.title, "Law & Society's “Future” – I")
    assert.deepEqual(course.sections[0].instructors, ["Anne Marie O'Brien", 'José Lee'])
    assert.deepEqual(course.sections[0].meetings[0].instructors, course.sections[0].instructors)
  }
  assert.equal(bannerText('A \\&amp; B & C &lt;3'), 'A & B & C <3')
  assert.equal(instructorName('de la Cruz, Alex, Jr.'), 'Alex de la Cruz Jr.')
})

test('keep numeric course order within subjects and match six credits by section', () => {
  const honors: Snapshot = {...snapshot, subject:'HONS', ...parseBanner({
    success:true, totalCount:2, data:[
      {courseNumber:'10', courseTitle:'Arts', creditHours:3, courseReferenceNumber:'00888'},
      {courseNumber:'2', courseTitle:'World', creditHours:6, courseReferenceNumber:'00999'}
    ].map(row => ({...row, subject:'HONS', term:snapshot.termCode}))
  })}
  const codes = (query:string) => run([honors,snapshot],query).courses.map(course => course.code)
  assert.deepEqual(codes(''), ['DEMO 0101','DEMO 0200','HONS 2','HONS 10'])
  assert.deepEqual(codes('subject=HONS&credits=6'), ['HONS 2'])
})

test('card and detail requests share section filters, titles, counts and order', t => {
  const db = openDatabase(':memory:')
  t.after(()=>db.close())
  const data = structuredClone(snapshot)
  const [a,b] = data.courses[0].sections
  b.title = 'Other section'
  a.meetings[0].building = 'Jubilee Hall'
  b.meetings = [{...a.meetings[0],building:'ASYNCHRONOUS WEB'}]
  storeImports(db,[data])
  const {search,summaries} = createSearch(db)
  for (const query of ['','open=1','subject=DEMO','q=Other+section','day=Fri','delivery=online-asynchronous','credits=3','level=all','q=missing']) {
    const params = new URLSearchParams(query)
    const full = search(params)
    const list = summaries(params)
    assert.deepEqual(list,full.map(c=>({
      code:c.code, subject:c.subject, subjectName:c.subjectName, title:c.title, credits:c.credits,
      sectionCount:c.sections.length, openCount:c.sections.filter(s=>(s.available ?? 0)>0).length,
      unknownSeats:c.sections.some(s=>s.available===null)
    })))
    for (const course of full) {
      params.set('code',course.code)
      assert.deepEqual(search(params),[course])
    }
    params.set('code','MISSING')
    assert.deepEqual(search(params),[])
  }
})

test('progress distinguishes pending listings from missing details and counts multi-level CRNs once',async t=>{
  const db = openDatabase(':memory:')
  t.after(()=>db.close())
  assert.deepEqual(importProgress(db),{terms:[],sections:0,detailed:0,missing:0})
  const data = structuredClone(snapshot)
  const term = data.termCode
  data.courses[0].sections[0].details = {description:null,prerequisites:null,restrictions:null,attributes:[]}
  storeImports(db,[data])
  db.prepare('INSERT INTO banner_subjects VALUES (?, ?, ?, ?)').run(term,'PEND','Pending',0)
  db.prepare('INSERT INTO banner_subjects VALUES (?, ?, ?, ?)').run(term,'NONE','Empty',1)
  for (const level of ['professional','graduate-law'] as const) {
    await syncLevel(db,term,level,async()=>({success:true,pathMode:'search',pageOffset:0,totalCount:1,
      data:[{term,subject:'DEMO',courseNumber:'0101',courseReferenceNumber:'00123'}]}))
  }
  const result = importProgress(db)
  assert.deepEqual([result.sections,result.detailed,result.missing],[3,1,2])
  const [row] = result.terms
  assert.deepEqual([row.levelsChecked,row.unclassified,row.pendingSubjects],[2,2,1])
})

test('faculty links are direct public SHU profiles and use exact display names',()=>{
  assert.equal(faculty.get('Jason Hemann'),'https://www.shu.edu/profiles/hemannja.html')
  assert.equal(faculty.get('Hemann'),undefined)
  assert.equal(faculty.get('Instructor TBA'),undefined)
  for (const url of faculty.values()) {
    assert.match(url,/^https:\/\/(?:www|law)\.shu\.edu\/profiles\/[\w-]+\.html$/)
  }
})
