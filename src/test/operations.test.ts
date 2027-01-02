import { bannerMonitor } from '../banner-health.js'
import { firstSubjectPage, SubjectBrowser } from '../scraper/subject.js'
import { detailCache } from '../scraper/details.js'
import type { Browser } from 'playwright-core'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { claim, tasks, workerStatus, retryDelay } from '../database/maintenance.js'
import { publishTermSeats } from '../database/seats.js'
import { openDatabase, saveTermLabels, storeImports } from '../database/store.js'
import { loadBanner } from '../scraper/source.js'
import { parseBanner } from '../scraper/banner.js'
import { detailBackfill } from '../database/backfill.js'
import { collect, makeSnapshot } from '../scraper/snapshots.js'
import { createSearch } from '../search.js'
import { rateLimiter } from '../limits.js'

const {payload} = await loadBanner('fixtures/banner-shu-demo.json')
const pages = payload as unknown[]
function sample(term='209910') {
  const data = parseBanner(JSON.parse(JSON.stringify(pages).replaceAll('209910',term)))
  return makeSnapshot({term,subject:'DEMO'},data,'2026-12-01T00:00:00.000Z')
}

test('lease excludes a second worker, recovers after expiration and fences stale owners', t=>{
  const db=openDatabase(':memory:')
  t.after(()=>db.close())
  const first=claim(db,1)
  assert.throws(()=>claim(db,100),/already running/)
  assert.equal(workerStatus(db,120001).running,false)
  const second=claim(db,120001)
  assert.throws(()=>first.beat(),/lost/)
  first.release()
  second.state.activity='Checking seats'
  second.beat()
  assert.equal(workerStatus(db).activity,'Checking seats')
  assert.equal(workerStatus(db).running,true)
  second.release()
  assert.equal(workerStatus(db).running,false)
})

test('priority terms precede other terms and archived seats are excluded',t=>{
  const db=openDatabase(':memory:')
  t.after(()=>db.close())
  storeImports(db,['202630','202710','202705','202730'].map(sample))
  saveTermLabels(db,[{code:'202630',description:'Fall 2026 (View Only)'}])
  const queue=tasks(db,120)
  assert.deepEqual(queue.details.map(j=>j.term),['202710','202705','202730','202630'])
  assert.equal(queue.seats.length,3)
  assert.ok(queue.seats.every(j=>j.term!=='202630' && j.due===Date.parse('2026-12-01T02:00:00Z')))
  assert.equal(createSearch(db).terms().find(t=>t.code==='202630')?.seatsValidUntil,null)
})

test('a failing CRN stays incomplete, its siblings save, and automatic retry restores eligibility',async t=>{
  const db=openDatabase(':memory:')
  t.after(()=>db.close())
  const job={term:'209910',subject:'DEMO'}
  storeImports(db,[sample()])
  const retry={...job,crn:'00123',retryAt:100}
  const worker=claim(db)
  worker.state.sectionRetries=[retry]
  worker.beat()
  worker.release()
  const held=workerStatus(db).sectionRetries!
  assert.deepEqual(held,[retry])
  assert.deepEqual(tasks(db,120,held,99).details,[job])
  const checkpoint=detailBackfill(db,job)
  const result=await collect(job,async i=>pages[i],async (_,crn,_n,total,code)=>{
    assert.notEqual(crn,retry.crn)
    return checkpoint.read(crn,code,total,async()=>({
      attributes:[],description:'Verified',prerequisites:null,restrictions:null
    }))
  },new Set([retry.crn]))
  assert.equal(result.sectionCount,3)
  assert.equal(result.courses[0].sections[0].details,undefined)
  assert.equal(detailBackfill(db,job).missing,1)
  assert.deepEqual(tasks(db,120,held,99).details,[])
  assert.deepEqual(tasks(db,120,held,100).details,[job])
  assert.equal(tasks(db,120,held,99).seats.length,1)
})

test('term refresh rejects mismatched terms and preserves the last good subject on CRN drift',t=>{
  const db=openDatabase(':memory:')
  t.after(()=>db.close())
  storeImports(db,[sample()])
  const at='2026-12-02T00:00:00.000Z'
  assert.throws(()=>publishTermSeats(db,'202710',pages,at),/Unexpected/)
  const changed=JSON.parse(JSON.stringify(pages).replaceAll('00123','09999'))
  assert.deepEqual(publishTermSeats(db,'209910',changed,at),{saved:0,changed:['DEMO']})
  assert.deepEqual(publishTermSeats(db,'209910',pages,at),{saved:1,changed:[]})
  assert.equal(createSearch(db).search(new URLSearchParams())[0].seatsChecked,at)
})

test('restore from a verified online backup preserves searchable rows and drops runtime state',t=>{
  const dir=mkdtempSync(join(tmpdir(),'shu-backup-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}))
  // Windows releases native SQLite file handles when the child process exits.
  const fixture=fileURLToPath(new URL('./fixtures/restore.fixture.js',import.meta.url))
  execFileSync(process.execPath,[fixture,dir],{input:JSON.stringify(sample())})
})

test('retry respects both Banner delay formats and API limits reset independently',()=>{
  assert.equal(retryDelay(0),120000)
  assert.equal(retryDelay(12),3600000)
  assert.equal(retryDelay(0,'7200'),7200000)
  assert.equal(retryDelay(0,new Date(300000).toUTCString(),0),300000)
  const limit=rateLimiter(1)
  assert.equal(limit('a',0),0)
  assert.equal(limit('a',1000),59)
  assert.equal(limit('b',1000),0)
  assert.equal(limit('a',60000),0)
})

test('web server limits requests, omits queries from logs and serves health independently',{timeout:15000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'shu-server-'))
  const probe=createServer().listen(0,'127.0.0.1')
  await once(probe,'listening')
  const address=probe.address()
  assert.ok(address && typeof address!=='string')
  const port=address.port
  probe.close()
  await once(probe,'close')
  const child=spawn(process.execPath,[fileURLToPath(new URL('../server.js',import.meta.url))],{
    env:{...process.env,PORT:String(port),HOST:'127.0.0.1',SEARCHSHU_DATA_DIR:dir,API_LIMIT_PER_MINUTE:'2',TRUST_PROXY:'false'}
  })
  t.after(async()=>{
    if (child.exitCode===null && child.signalCode===null) {
      const exit=once(child,'exit')
      child.kill()
      await exit
    }
    rmSync(dir,{recursive:true,force:true,maxRetries:3})
  })
  let logs=''
  for await (const chunk of child.stdout.iterator({destroyOnReturn:false})) {
    logs+=chunk
    if (logs.includes('"listening"')) break
  }
  child.stdout.on('data',chunk=>{logs+=chunk})
  const get=(path:string)=>fetch('http://127.0.0.1:'+port+path,{headers:{'X-Real-IP':'192.0.2.1'}})
  assert.equal((await get('/data/searchshu.sqlite')).status,404)
  assert.equal((await get('/.env')).status,404)
  const status=await get('/status')
  assert.ok(status.headers.has('content-security-policy'))
  const dashboard=await status.text()
  const home=await (await get('/')).text()
  for (const tag of ['header','footer']) {
    const pattern=new RegExp('<'+tag+'>[\\s\\S]*?</'+tag+'>')
    const shared=home.match(pattern)?.[0]
    assert.ok(shared)
    assert.equal(dashboard.match(pattern)?.[0],shared)
  }
  assert.match(dashboard,/href="\/\?view=courses"/)
  assert.equal((await get('/api/status')).status,200)
  assert.equal((await get('/api/courses?q=privateQuery')).status,200)
  const blocked=await fetch('http://127.0.0.1:'+port+'/api/terms')
  assert.equal(blocked.status,429)
  assert.ok(blocked.headers.has('retry-after'))
  assert.deepEqual(await (await get('/healthz')).json(),{ok:true})
  assert.doesNotMatch(logs,/privateQuery|192\.0\.2\.1/)
})

test('50-row subject search saves requests and rejects a changed first page',async()=>{
  const job={term:'209910',subject:'DEMO'}
  const results=(totalCount:number,n:number)=>({
    success:true,pathMode:'search',pageOffset:0,totalCount,
    data:Array.from({length:n},(_,i)=>({...job,courseReferenceNumber:String(i+10000)}))
  })
  for (const n of [10,11,20]) {
    const first=results(n,10)
    assert.equal(await firstSubjectPage(job,first,async()=>assert.fail('unnecessary request')),first)
  }
  for (const n of [21,50,51,381]) {
    const first=results(n,10), large=results(n,Math.min(50,n))
    assert.equal(await firstSubjectPage(job,first,async()=>large),large)
    await assert.rejects(firstSubjectPage(job,first,async()=>({...large,totalCount:n+1})),/pagination/)
    large.data.reverse()
    await assert.rejects(firstSubjectPage(job,first,async()=>large),/pagination/)
  }
})

test('only identical successful panels can reuse parsed values in the same course, label and term',()=>{
  const cache=detailCache()
  const panel=(value:string)=>'<section aria-labelledby="courseDescription">'+value+'</section>'
  const read=(text:string)=>cache.read('202710','DEMO 1000','courseDescription',panel(text))
  assert.equal(read('First'),'First')
  assert.equal(read('First'),'First')
  assert.equal(cache.hits,1)
  assert.equal(read('first'),'first')
  assert.equal(read('first '),'first')
  cache.read('202705','DEMO 1000','courseDescription',panel('first '))
  cache.read('202710','DEMO 1001','courseDescription',panel('first '))
  assert.throws(()=>cache.read('202710','DEMO 1000','restrictions',panel('first ')),/Unexpected/)
  assert.throws(()=>read(''),/Empty/)
  assert.equal(cache.hits,1)
  assert.equal(read('No course description available.'),null)
  assert.equal(read('No course description available.'),null)
  assert.equal(cache.hits,2)
})

test('one browser reuses the context within a term and resets it on errors',async()=>{
  const events:string[]=[]
  const pool=new SubjectBrowser(async()=>{
    events.push('launch')
    return {
      isConnected:()=>true,
      newContext:async()=>{
        events.push('context')
        return {clearCookies:async()=>events.push('clear'),close:async()=>events.push('dispose'),
          newPage:async()=>({close:async()=>events.push('page closed')})}
      },
      close:async()=>events.push('close')
    } as unknown as Browser
  })
  await pool.visit('202710',async()=>{})
  await pool.visit('202710',async()=>{})
  await assert.rejects(pool.visit('202705',async()=>{throw Error('test error')}),/test error/)
  await pool.visit('202705',async()=>{})
  await pool.close()
  assert.deepEqual(events,['launch','context','page closed','clear','page closed','dispose','context','page closed','close','launch','context','page closed','close'])
})

test('Banner probe checks the actual selector, shares concurrent results and honors cooldowns',async()=>{
  let now=10000,calls=0
  const html=(body:string)=>new Response(body,{headers:{'Content-Type':'text/html'}})
  const monitor=bannerMonitor(async()=>{
    calls++
    if (calls===1) return html('<input id="txt_term"><button id="term-go">Continue</button>')
    if (calls===2) return html('<title>Sign in</title>')
    if (calls===3) return new Response('',{status:429,headers:{'retry-after':'600'}})
    if (calls===4) return new Response('',{status:503})
    throw Error('Timeout')
  },()=>now)
  assert.equal((await monitor(true)).status,'paused')
  const results=await Promise.all([monitor(),monitor(),monitor()])
  assert.ok(results.every(r=>r.status==='available'))
  assert.equal(calls,1)
  now+=299999
  assert.equal((await monitor()).status,'available')
  now++
  assert.equal((await monitor()).status,'unexpected')
  now+=300000
  assert.equal((await monitor()).status,'limited')
  now+=599999
  assert.equal((await monitor()).status,'limited')
  now++
  assert.equal((await monitor()).status,'unavailable')
  now+=300000
  assert.equal((await monitor()).status,'unreachable')
  assert.equal(calls,5)
})
