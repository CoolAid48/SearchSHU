import { instructorList } from './instructors.js'
import type { Course, Section, Term } from './search.js'

type PlannerTerm = Pick<Term,'code'|'name'|'viewOnly'>
type Choice = {code:string,crn:string}
type Planned = Choice & {section?:Section}
type Block = Choice & {start:string,end:string,place:string,conflict:boolean}
const days = ['monday','tuesday','wednesday','thursday','friday','saturday','sunday']

// These are weekly patterns. Banner sections with different date ranges can
// share the same weekday and time, so collisions are advisory.
export function weeklyPlan(items:Planned[]) {
  const week = new Map(days.map(day=>[day,[] as Block[]]))
  const conflicts = new Map<string,Set<string>>()
  for (const {code,crn,section} of items) {
    for (const {days,start,end,building,room} of section?.meetings ?? []) {
      if (!start || !end || start >= end) continue
      const place = [building,room].filter(Boolean).join(' ')
      for (const day of days) {
        const slots = week.get(day)
        if (!slots || slots.some(b=>b.crn === crn && b.start === start && b.end === end && b.place === place)) continue
        const block = {code,crn,start,end,place,conflict:false}
        for (const other of slots) {
          if (other.crn === crn || start >= other.end || end <= other.start) continue
          block.conflict = other.conflict = true
          for (const [a,b] of [[crn,other.crn],[other.crn,crn]]) {
            if (!conflicts.has(a)) conflicts.set(a,new Set())
            conflicts.get(a)!.add(b)
          }
        }
        slots.push(block)
      }
    }
  }
  for (const slots of week.values()) slots.sort((a,b)=>a.start.localeCompare(b.start))
  return {week,conflicts}
}

const easternZone = new Intl.DateTimeFormat('en-US',{
  timeZone:'America/New_York', timeZoneName:'short'
})

// Meetings are weekly patterns without dates. Bound the reference date to the
// selected Banner term so winter and summer stay correct when viewed off-season.
export function meetingZone(term:string, now=Date.now()) {
  const year=Number(term.slice(0,4))
  const months:Record<string,[number,number]>={
    '05':[1,1], '10':[1,5], '20':[6,8], '30':[8,12]
  }
  const range=months[term.slice(4)]
  if (range && Number.isInteger(year)) {
    const first=Date.UTC(year,range[0]-1,1,12)
    const last=Date.UTC(year,range[1],0,12)
    now=Math.min(last,Math.max(first,now))
  }
  return easternZone.formatToParts(now).find(part=>part.type==='timeZoneName')!.value
}

export function easternTime(value:string) {
  const [hour,minute] = value.split(':')
  const h = Number(hour)
  return (h % 12 || 12) + ':' + minute + (h < 12 ? ' AM' : ' PM')
}

function element<K extends keyof HTMLElementTagNameMap>(tag:K,text='',name='') {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = name
  return node
}

export function createPlanner(announce:(message:string)=>void) {
  const dialog = document.querySelector<HTMLDialogElement>('#plan')!
  const trigger = document.querySelector<HTMLButtonElement>('#schedule')!
  const content = document.getElementById('planContent')!
  const count = document.getElementById('planCount')!
  const notice = document.getElementById('planNotice')!
  const choices = new Map<string,Choice[]>()
  let term:PlannerTerm|undefined
  let active:AbortController|undefined
  const storageKey = (code:string) => 'SearchSHU:schedule:' + code

  function current() {
    if (!term) return []
    if (!choices.has(term.code)) {
      let picks:Choice[] = []
      try {
        const data = JSON.parse(localStorage.getItem(storageKey(term.code)) ?? '[]')
        if (Array.isArray(data)) picks = data.filter(item =>
          typeof item?.code === 'string' && typeof item.crn === 'string' && /^\d{5}$/.test(item.crn))
      } catch { /* Continue with a session-only plan. */ }
      choices.set(term.code,picks)
    }
    return choices.get(term.code)!
  }

  // Links may open a second catalogue tab. Keep its add/remove controls current.
  window.addEventListener('storage',event => {
    if (event.key && !event.key.startsWith('SearchSHU:schedule:')) return
    choices.clear()
    sync()
    if (dialog.open) void open()
  })

  function sync() {
    const picks = current()
    count.hidden = !picks.length
    count.textContent = String(picks.length)
    trigger.disabled = !term
    for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-plan-crn]')) {
      const added = picks.some(p=>p.crn === button.dataset.planCrn && p.code === button.dataset.planCode)
      button.setAttribute('aria-pressed',String(added))
      button.textContent = added ? '✓ In schedule' : '+ Add to schedule'
      button.title = (added ? 'Remove from schedule' : 'Add to schedule') + ' · CRN ' + button.dataset.planCrn
      button.setAttribute('aria-label',button.title)
    }
  }

  function toggle(choice:Choice) {
    if (!term) return
    const picks = current()
    const index = picks.findIndex(p=>p.crn === choice.crn && p.code === choice.code)
    if (index === -1) picks.push({code:choice.code,crn:choice.crn})
    else picks.splice(index,1)
    sync()
    let message = choice.code + (index === -1 ? ' added to ' : ' removed from ') + term.name
    try {
      localStorage.setItem(storageKey(term.code),JSON.stringify(picks))
    } catch { message = 'Storage unavailable. Changes last until this tab reloads.' }
    if (dialog.open) notice.textContent = message
    else announce(message)
  }

  function render(semester:PlannerTerm, items:Planned[]) {
    const {week,conflicts} = weeklyPlan(items)
    content.replaceChildren()
    const browse = element('a','Browse courses','browse-plan')
    browse.href = '/?' + new URLSearchParams({view:'courses',term:semester.code})
    if (!items.length) {
      const empty = element('div','','empty-plan')
      empty.append(element('h3','Start your week'),element('p','Choose a course and select “Add to schedule” on a section.'),browse)
      content.append(empty)
      return
    }
    const credits = items.reduce((sum,p)=>sum+(p.section?.credits ?? 0),0)
    const partial = items.some(p=>p.section?.credits == null)
    const totals = element('div','','plan-totals')
    totals.append(element('strong',items.length + (items.length === 1 ? ' class' : ' classes')),
      element('span',credits + (partial ? '+ credits' : credits === 1 ? ' credit' : ' credits')),browse)
    content.append(totals)
    const full = semester.viewOnly ? [] : items.filter(item=>item.section?.available === 0)
    if (full.length) {
      const warning = element('p','','plan-warning')
      warning.setAttribute('role','status')
      warning.append(element('strong','FULL'),full.map(item=>item.code + ' (CRN ' + item.crn + ')').join(', ') +
        (full.length === 1 ? ' has' : ' have') + ' no open seats. Check Banner for waitlist options.')
      content.append(warning)
    }
    if (conflicts.size) content.append(element('p','Possible time conflicts in ' + conflicts.size +
      ' classes. Check the meeting dates in Banner.','conflict-warning'))
    const calendar = element('div','','week')
    const colors = new Map(items.map((item,i)=>[item.crn,'tone-' + i%5]))
    for (const [day,blocks] of week) {
      if (!blocks.length && (day === 'saturday' || day === 'sunday')) continue
      const column = element('section','',blocks.length ? 'weekday' : 'weekday unscheduled')
      column.append(element('h3',day.slice(0,3)))
      for (const block of blocks) {
        const slot = element('div','','slot ' + colors.get(block.crn))
        slot.append(element('strong',block.code),element('span',easternTime(block.start) + ' – ' + easternTime(block.end)),
          element('span',block.place || 'Location TBA'))
        if (block.conflict) slot.append(element('b','Time overlap','full'))
        column.append(slot)
      }
      if (!blocks.length) column.append(element('span','—'))
      calendar.append(column)
    }
    if ([...week.values()].some(slots=>slots.length)) content.append(calendar)
    const roster = element('div','','roster')
    for (const item of items) {
      const {code,crn,section} = item
      const line = element('div','','planned ' + colors.get(crn))
      const info = element('div')
      const course = element('a',code + (section?.section ? ' · ' + section.section : ''))
      course.href = '/?' + new URLSearchParams({view:'courses',term:semester.code,level:'all',campus:'',course:code,q:crn})
      info.append(section ? course : element('strong',code),element('span','CRN ' + crn + ' · ' + (section?.title ?? 'Section no longer listed')))
      if (section) {
        if (!semester.viewOnly && section.available === 0) info.prepend(element('b','FULL','badge full'))
        info.append(element('span',section.credits === null ? 'Variable credits'
          : section.credits + (section.credits === 1 ? ' credit' : ' credits')),instructorList(section.instructors))
        if (!section.meetings.length || section.meetings.some(m=>!m.days.length || !m.start || !m.end)) {
          info.append(element('span',section.delivery.includes('online-asynchronous')
            ? 'Asynchronous remote work' : 'Some meeting times are unassigned'))
        }
      }
      const others = items.filter(other=>conflicts.get(crn)?.has(other.crn))
      if (others.length) info.append(element('b','Overlaps ' + others.map(o=>o.code+' ('+o.crn+')').join(', '),'full'))
      const remove = element('button','Remove')
      remove.setAttribute('aria-label','Remove ' + code + ' CRN ' + crn)
      remove.onclick = () => {
        toggle(item)
        render(semester,items.filter(other=>other !== item))
        dialog.querySelector<HTMLElement>('.planned button,.empty-plan a')?.focus()
      }
      line.append(info,remove)
      roster.append(line)
    }
    content.append(roster)
  }

  async function open() {
    if (!term) return
    const semester = term
    active?.abort()
    const controller = new AbortController()
    active = controller
    document.getElementById('planSemester')!.textContent = semester.name
    notice.textContent = ''
    content.textContent = 'Loading schedule…'
    if (!dialog.open) dialog.showModal()
    try {
      const picks = current()
      const sections = new Map<string,Section[]>()
      await Promise.all([...new Set(picks.map(p=>p.code))].map(async code=>{
        const query = new URLSearchParams({term:semester.code,code,level:'all'})
        const response = await fetch('/api/course?' + query,{signal:controller.signal})
        if (response.status === 404) return
        if (!response.ok) throw new Error()
        const course:Course = await response.json()
        sections.set(code,course.sections)
      }))
      if (!controller.signal.aborted) render(semester,picks.map(p=>({...p,section:sections.get(p.code)?.find(s=>s.crn === p.crn)})))
    } catch {
      if (controller.signal.aborted) return
      const retry = element('button','Try again')
      retry.onclick = open
      content.replaceChildren(element('p','Could not load your schedule. Your selections are still saved.'),retry)
    }
  }
  trigger.onclick = open
  // A backdrop event targets the dialog too. Ignore clicks in its padding
  // and drags that start inside the schedule.
  function outside(event:MouseEvent) {
    const rect=dialog.getBoundingClientRect()
    return event.target===dialog && (event.clientX<rect.left || event.clientX>=rect.right ||
      event.clientY<rect.top || event.clientY>=rect.bottom)
  }
  let pressedOutside=false
  dialog.onpointerdown = event => { pressedOutside=outside(event) }
  dialog.onclick = event => {
    if (pressedOutside && outside(event)) dialog.close()
    pressedOutside=false
  }
  dialog.onclose = () => {
    pressedOutside=false
    active?.abort()
  }
  return {
    setTerm(next:PlannerTerm|undefined) {
      if (next?.code !== term?.code && dialog.open) dialog.close()
      term = next
      sync()
    },
    button(code:string,crn:string) {
      const button = element('button','','plan-toggle')
      button.dataset.planCrn = crn
      button.dataset.planCode = code
      const semester = term?.code
      button.onclick = () => {
        if (semester === term?.code) toggle({code,crn})
      }
      return button
    },
    sync
  }
}
