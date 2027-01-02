import type { BannerHealth } from './banner-health.js'
import { createPlanner } from './schedule.js'
import { readSaved } from './saved.js'
import type { importProgress } from './database/progress.js'
import type { workerStatus } from './database/maintenance.js'

type Report = ReturnType<typeof importProgress> & {worker:ReturnType<typeof workerStatus>,asOf:number}
const el = (id:string)=>document.getElementById(id)!
const button = el('refresh') as HTMLButtonElement
const number = (n:number)=>n.toLocaleString('en-US')
const clock = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZone:'America/New_York'})
const date = (n?:number)=>n ? clock.format(n) : '—'
function show(id:string,value:string) {el(id).textContent=value}

el('statusLink').setAttribute('aria-current','page')
const planner = createPlanner(message=>show('notice',message))
function updateSaved() { show('savedCount',String(readSaved().size)) }
updateSaved()
window.addEventListener('storage',updateSaved)

function render({worker:w,terms,asOf,sections,detailed,missing}:Report) {
  const latest = terms.find(t=>t.sections>0)
  planner.setTerm(latest && {code:latest.term,name:latest.semester,viewOnly:!latest.oldestSeatCheck})
  const semester = (code:string)=>terms.find(t=>t.term===code)?.semester ?? code
  const alert = []
  const paused = w.activity==='Paused'
  const waiting = (w.retryAt ?? 0)>asOf
  const good = w.running && !paused && !waiting
  show('health',!w.running?'Offline':paused?'Paused':waiting?'Retry pending':'Online')
  el('health').classList.toggle('good',good)
  const activity = (w.activity || 'Starting')
    .replace(/^Details · (\d+) ([A-Z0-9]+)$/,(_,term,subject)=>'Importing '+subject+' · '+semester(term))
    .replace(/^Seats · (\d+) · /,(_,term)=>semester(term)+' seats · ')
  show('activity',w.running ? activity : 'No recent heartbeat. Check the worker process.')
  show('beat',date(w.heartbeat))
  show('next',!w.running || paused?'—':w.nextSeats && w.nextSeats<=asOf ? 'Due now' : date(w.nextSeats))
  if (waiting) alert.push('Worker retries after '+date(w.retryAt)+' ET.')
  show('backup',date(w.lastBackup))
  const retries = w.sectionRetries ?? []
  const activeAlert = retries.some(r=>w.lastAlert?.includes('CRN '+r.crn))
  if (!activeAlert && w.lastAlert && w.alertAt && asOf-w.alertAt<86400000) {
    alert.push('Last alert · '+date(w.alertAt)+' · '+w.lastAlert)
  }
  el('retries').hidden=!retries.length
  show('retrySummary',number(retries.length)+(retries.length===1?' section':' sections')+' waiting for a retry')
  el('retryList').replaceChildren(...retries.map(r=>{
    const li=document.createElement('li')
    li.textContent=semester(r.term)+' · '+r.subject+' · CRN '+r.crn+' · '+(r.retryAt>asOf?'Retry after '+date(r.retryAt)+' ET':'Retry due')
    return li
  }))
  if (w.review?.length) alert.push('Listing changes · '+w.review.join(', '))
  if (!w.lastBackup || asOf-w.lastBackup>90000000) alert.push('No verified automatic backup in the last 25 hours.')
  const pending = terms.reduce((n,t)=>n+t.pendingSubjects,0)
  const unknown = terms.reduce((n,t)=>n+t.unclassified,0)
  if (pending || unknown) alert.push(pending+' pending subject searches · '+unknown+' sections without academic levels')
  show('sections',number(sections))
  show('coverageText',terms.length+' imported semesters')
  show('detailed',sections?(100*detailed/sections).toFixed(1)+'%':'—')
  show('remaining',number(detailed)+' imported · '+number(missing)+' left')
  const rows = document.createDocumentFragment()
  let active=0,fresh=0
  for (const term of terms) {
    const row = document.createElement('tr')
    function cell(text:string,heading=false) {
      const node = document.createElement(heading?'th':'td')
      node.textContent = text
      row.append(node)
      return node
    }
    cell(term.semester,true)
    cell(number(term.subjects))
    cell(number(term.courses))
    cell(number(term.sections))
    const meter = document.createElement('progress')
    meter.max=term.sections || 1
    meter.value=term.detailed
    meter.setAttribute('aria-label',term.semester+' section details')
    const details=cell(number(term.detailed)+' / '+number(term.sections))
    details.prepend(meter)
    if (term.sections && term.missing===0) meter.className='complete'
    row.querySelector('th')!.scope='row'
    if (term.oldestSeatCheck) {
      active++
      const at=Date.parse(term.oldestSeatCheck)
      const stale=asOf-at>=w.staleMinutes*60000
      if (!stale) fresh++
      cell((stale?'Overdue · ':'')+date(at)).className=stale?'stale':'fresh'
    } else cell('Archived').className='archive'
    rows.append(row)
  }
  if (active>fresh) alert.push('Seat checks overdue for '+(active-fresh)+' of '+active+' active semesters.')
  el('alert').hidden=!alert.length
  show('alert',alert.join('\n'))
  el('rows').replaceChildren(rows)
  show('fresh',active?fresh+' / '+active:'—')
  const interval=w.seatMinutes%60===0 ? (w.seatMinutes/60)+' hr' : w.seatMinutes+' min'
  show('cadence','Active semesters · every '+interval)
  show('timestamp','Updated '+date(asOf)+' · All times Eastern · Refreshes every 30 seconds')
  el('monitor').hidden=false
}
let checkingBanner=false
async function updateBanner() {
  if (checkingBanner) return
  checkingBanner=true
  const signal=el('bannerHealth')
  try {
    const response=await fetch('/api/banner-status',{signal:AbortSignal.timeout(9000)})
    if (!response.ok) throw new Error()
    const {status,checkedAt,httpStatus}:BannerHealth=await response.json()
    const labels={
      available:'Available',limited:'Rate limited',unavailable:'Unavailable',
      unreachable:'Unreachable',unexpected:'Unverified',paused:'Paused'
    }
    signal.classList.toggle('good',status==='available')
    signal.classList.toggle('bad',status==='unavailable' || status==='unreachable')
    show('bannerHealth',labels[status])
    const summary=status==='available'?'Class search':httpStatus?'HTTP '+httpStatus:'No response'
    show('bannerCheck',checkedAt?summary+' · Checked '+date(checkedAt)+' ET':'Waiting for requests to resume')
  } catch {
    signal.classList.remove('good','bad')
    show('bannerHealth','Unknown')
    show('bannerCheck','Could not retrieve the latest check')
  } finally { checkingBanner=false }
}
async function update() {
  if (button.disabled) return
  button.disabled=true
  void updateBanner()
  try {
    const response=await fetch('/api/status',{signal:AbortSignal.timeout(12000)})
    if (!response.ok) throw new Error()
    render(await response.json())
    el('network').hidden=true
  } catch {
    el('network').hidden=false
    show('network','Unable to reach the monitor. Displayed values may be outdated.')
    el('health').classList.remove('good')
    show('health','Unknown')
    show('activity','Could not retrieve importer status')
    if (el('monitor').hidden) {
      show('timestamp','Retrying in 30 seconds')
    }
  } finally {button.disabled=false}
}
button.onclick=update
void update()
setInterval(()=>{if (!document.hidden) void update()},30000)
document.addEventListener('visibilitychange',()=>{if (!document.hidden) void update()})
