import { instructorList } from './instructors.js'
import { readSaved, savedKey } from './saved.js'
import { createPlanner, easternTime, meetingZone } from './schedule.js'
import type { Campuses, Course, CourseSummary, Section, Term } from './search.js'
import type { SeatEvent } from './database/seats.js'

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const input = el<HTMLInputElement>('q')
const filters = el<HTMLFormElement>('filters')
const openSeats = filters.querySelector<HTMLInputElement>('[name=open]')!
const level = filters.querySelector<HTMLSelectElement>('[name=level]')!
const campus = filters.querySelector<HTMLSelectElement>('[name=campus]')!
const delivery = filters.querySelector<HTMLSelectElement>('[name=delivery]')!
const deliveryOptions = Array.from(delivery.options).slice(1)
function campusName(value:string | null) {
  return value && (Array.from(campus.options).find(option => option.value === value)?.text ?? value)
}
const lookup = el<HTMLFormElement>('lookup')
const termButton = el<HTMLButtonElement>('term')
const semesters = el<HTMLFieldSetElement>('semesters')
const termOptions: HTMLInputElement[] = []
let terms: Term[] = []
function currentTerm() {
  const code = termOptions.find(option => option.checked)?.value
  return terms.find(term => term.code === code)
}
function matchesScope(campuses:Campuses) {
  const locations = campuses[level.value as keyof Campuses]
  return locations && (mode === 'home' || !campus.value || locations.includes(campus.value))
}
function visibleSubjects(term: Term) {
  return term.subjects.filter(item => matchesScope(item.campuses)).sort((a,b) => a.code.localeCompare(b.code))
}
function updateFilters() {
  const term = currentTerm()
  const subject = filters.querySelector<HTMLSelectElement>('[name=subject]')!
  const credits = filters.querySelector<HTMLSelectElement>('[name=credits]')!
  const previousDelivery = delivery.value
  const previousSubject = subject.value
  const previousCredits = credits.value
  subject.options.length = credits.options.length = 1
  if (!term) return
  openSeats.disabled = term.viewOnly
  if (term.viewOnly) openSeats.checked = false
  const methods = deliveryOptions.filter(option => matchesScope(term.delivery[option.value] ?? {}))
  delivery.options.length = 1
  for (const option of methods) delivery.add(option)
  delivery.disabled = !methods.length
  delivery.value = methods.some(item => item.value === previousDelivery) ? previousDelivery : ''
  const subjects = visibleSubjects(term)
  subject.disabled = !subjects.length
  subject.options[0].text = subjects.length ? 'All subjects' : 'No matching subjects'
  subject.selectedIndex = 0
  for (const option of subjects) subject.add(new Option(option.name, option.code))
  const values = [...new Set([...term.credits.filter(value => value <= 6), 6])].sort((a,b) => a-b)
  for (const value of values) credits.add(new Option(creditLabel(value), String(value)))
  credits.add(new Option(el('highCredits').textContent!, '7+'))
  if (subjects.some(s => s.code === previousSubject)) subject.value = previousSubject
  if (previousCredits === '7+' || (previousCredits && values.includes(Number(previousCredits)))) credits.value = previousCredits
}
const list = el('list')
const detail = el('detail')
const compact = matchMedia('(max-width: 760px)')
const saved = readSaved()

function tag<K extends keyof HTMLElementTagNameMap>(type: K, text = '', className = '') {
  const node = document.createElement(type)
  node.textContent = text
  node.className = className
  return node
}
function icon(id: string) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const use = document.createElementNS(ns, 'use')
  use.setAttribute('href', '#' + id)
  svg.setAttribute('aria-hidden','true')
  svg.append(use)
  return svg
}
let timer = 0
function announce(message: string) {
  el('notice').textContent = message
  clearTimeout(timer)
  timer = window.setTimeout(() => { el('notice').textContent = '' }, 2200)
}

const planner = createPlanner(announce)

type Mode = 'home' | 'courses' | 'saved'
function route(p: URLSearchParams): Mode {
  return p.get('view') === 'saved' ? 'saved' : p.get('view') === 'courses' ? 'courses' : 'home'
}
let mode = route(new URLSearchParams(location.search))
document.body.dataset.view = mode
let selected = ''
let courses: CourseSummary[] = []
let detailRequest: AbortController | undefined
let request: AbortController | undefined
let sequence = 0
function params() {
  if (mode === 'home') return new URLSearchParams({term: currentTerm()?.code ?? ''})
  const p = new URLSearchParams()
  for (const form of [lookup, filters]) {
    new FormData(form).forEach((v,k) => {
      if (typeof v === 'string' && v.trim()) p.set(k,v.trim())
    })
  }
  return p
}
function link(view: Mode, code = '', keepFilters = true) {
  const p = keepFilters ? params() : new URLSearchParams({term: currentTerm()?.code ?? ''})
  if (view !== 'home') p.set('view',view)
  if (code) p.set('course',code)
  return '/?' + p
}
function updateNav() {
  for (const id of ['courses','saved'] as const) {
    el<HTMLAnchorElement>(id).href = link(id, '', false)
    if (id === mode) el(id).setAttribute('aria-current','page')
    else el(id).removeAttribute('aria-current')
  }
  el<HTMLAnchorElement>('all').href = link('courses')
  el('savedCount').textContent = String(saved.size)
}
function bookmark(code: string) {
  const button = tag('button','','bookmark')
  button.append(icon('mark'))
  button.dataset.code = code
  function state(node: HTMLButtonElement) {
    node.title = (saved.has(code) ? 'Unsave ' : 'Save ') + code
    node.setAttribute('aria-label',node.title)
    node.setAttribute('aria-pressed',String(saved.has(code)))
  }
  state(button)
  button.onclick = () => {
    if (saved.has(code)) saved.delete(code)
    else saved.add(code)
    try {
      localStorage.setItem(savedKey,JSON.stringify([...saved]))
      announce(code + (saved.has(code) ? ' saved on this browser' : ' removed from saved courses'))
    } catch { announce('Storage unavailable. Changes last until you leave this page.') }
    updateNav()
    document.querySelectorAll<HTMLButtonElement>('.bookmark').forEach(node => {
      if (node.dataset.code === code) state(node)
    })
    if (mode === 'saved') {
      if (selected === code) selected = ''
      refresh()
    }
  }
  return button
}
function creditLabel(credits: Course['credits']) {
  if (credits === null) return 'See section credits'
  return credits === 1 ? '1 credit' : credits + ' credits'
}
function availability({sectionCount,openCount,unknownSeats}: CourseSummary) {
  if (currentTerm()?.viewOnly) return tag('span',sectionCount + (sectionCount === 1 ? ' section' : ' sections'),'availability')
  if (openCount) return tag('span',openCount + ' of ' + sectionCount + (sectionCount === 1 ? ' section open' : ' sections open'),'availability open')
  if (unknownSeats) return tag('span','Availability unknown','availability')
  return tag('span','FULL','availability full')
}
function card(course: CourseSummary) {
  const box = tag('div','','card')
  const a = tag('a')
  a.href = link(mode === 'saved' ? 'saved' : 'courses',course.code)
  a.dataset.course = course.code
  const bottom = tag('div','','row')
  bottom.append(availability(course),tag('span',creditLabel(course.credits)))
  const title = tag('h3',course.title)
  if (mode === 'home') title.title = course.title
  a.append(tag('strong',course.code,'code'),title,bottom)
  box.append(a,bookmark(course.code))
  a.onclick = event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || mode === 'home') return
    event.preventDefault()
    if (selected !== course.code) history.pushState({},'',a.href)
    selected = course.code
    renderDetails()
    if (compact.matches) {
      detail.focus({preventScroll:true})
      window.scrollTo(0,0)
    }
  }
  return box
}

type Details = NonNullable<Section['details']>

function description(text: string | null) {
  return text ? tag('p',text,'description') : tag('small','Banner has no description for this section.')
}

function requirements(info: Details) {
  const box = tag('dl','','requirements')
  for (const [label, value] of [
    ['Prerequisites', info.prerequisites],
    ['Restrictions', info.restrictions],
    ['Attributes', info.attributes.join('\n')]
  ] as const) {
    box.append(tag('dt',label),tag('dd',value || 'Not listed in Banner',value ? '' : 'unlisted'))
  }
  return box
}

function seatHistory(term: string, crn: string) {
  const history = tag('details','','seat-history')
  const summary = tag('summary','Seat history')
  summary.setAttribute('aria-label','Seat history for CRN ' + crn)
  const body = tag('div')
  history.append(summary,body)
  history.ontoggle = async () => {
    if (!history.open || body.childElementCount) return
    body.textContent = 'Loading…'
    try {
      const response = await fetch('/api/seat-history?' + new URLSearchParams({term,crn}))
      if (!response.ok) throw new Error()
      const events: SeatEvent[] = await response.json()
      body.replaceChildren()
      if (!events.length) body.textContent = 'No seat checks recorded.'
      for (const [index,event] of events.entries()) {
        const line = tag('div','','row')
        // Seat counts may have stayed the same across several checks.
        const timestamp = index === 0 ? event.lastChecked ?? event.observedAt : event.observedAt
        const date = new Date(timestamp).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})
        const capacity = event.capacity === null ? '' : ' of ' + event.capacity
        const seats = event.available === null ? 'Open seats unknown' : event.available + capacity +
          ((event.capacity ?? event.available) === 1 ? ' seat open' : ' seats open')
        const waitlist = event.waitlistSeats === null ? '' : ' · ' + event.waitlistSeats +
          (event.waitlistSeats === 1 ? ' waitlist spot open' : ' waitlist spots open')
        line.append(tag('span',index === 0 ? 'Last checked: ' + date : date),tag('span',seats + waitlist))
        body.append(line)
      }
    } catch {
      body.textContent = 'Could not load seat history. Reopen to retry.'
    }
  }
  return history
}

function sectionRow(section: Section, course: Course, showDescription: boolean, showRequirements: boolean) {
  const row = tag('section','','section')
  const top = tag('div','','row')
  const seats = section.available
  const label = seats === null ? 'Seats unknown' : seats === 0 ? 'FULL' : seats === 1 ? '1 seat open' : seats + ' seats open'
  top.append(instructorList(section.instructors))
  if (!currentTerm()?.viewOnly) top.append(tag('span',label,'badge ' + (seats === null ? '' : seats === 0 ? 'full' : 'open')))
  row.append(top)
  if (section.title !== course.title) row.append(tag('p',section.title))
  const credits = section.credits !== null ? creditLabel(section.credits)
    : section.creditLow !== null && section.creditHigh !== null
      ? section.creditLow + '–' + section.creditHigh + ' credits' : 'Credits TBA'
  const methods = deliveryOptions.filter(option => section.delivery.includes(option.value))
  const method = methods.map(option => option.text).join(' / ') || section.format
  row.append(tag('small', [section.section, campusName(section.campus), method, course.credits === null && credits].filter(Boolean).join(' · ')))
  for (const m of section.meetings) {
    const meeting = tag('div','','meeting')
    const days = m.days.map(d => d[0].toUpperCase() + d.slice(1,3)).join(' / ')
    const time = [m.start, m.end].filter(t => t !== null).map(easternTime).join(' – ') || 'Time TBA'
    const place = [m.building, m.room].filter(Boolean).join(' ')
    meeting.append(tag('b',days || 'Days TBA'),tag('span',time),tag('span',place))
    row.append(meeting)
  }
  if (!section.meetings.length) row.append(tag('p','Meeting time to be announced'))
  if (section.details) {
    if (showDescription) row.append(description(section.details.description))
    if (showRequirements) row.append(requirements(section.details))
  } else if (showRequirements) {
    row.append(tag('small','Section details were not imported.'))
  }
  const copy = tag('button','CRN ' + section.crn,'copy')
  copy.append(icon('copy'))
  copy.title = 'Copy CRN ' + section.crn
  copy.setAttribute('aria-label',copy.title)
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(section.crn)
      announce('Copied CRN ' + section.crn)
    } catch {
      const range = document.createRange()
      range.selectNodeContents(copy)
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(range)
      announce('Copy manually with Ctrl+C or ⌘C')
    }
  }
  const actions = tag('div','','row section-actions')
  actions.append(copy,planner.button(course.code,section.crn))
  row.append(actions)
  const term = currentTerm()
  if (term && !term.viewOnly) row.append(seatHistory(term.code, section.crn))
  return row
}
async function renderDetails() {
  detailRequest?.abort()
  // Wide screens preview the first match. Small screens wait for a tap.
  const summary = courses.find(c => c.code === selected) ?? courses[0]
  const show = !!summary && mode !== 'home' && (!compact.matches || !!selected)
  document.body.classList.toggle('show-detail',show)
  detail.replaceChildren()
  for (const item of list.querySelectorAll('a[data-course]')) {
    if (show && item.getAttribute('data-course') === summary.code) item.setAttribute('aria-current','true')
    else item.removeAttribute('aria-current')
  }
  if (!show) return
  const back = tag('button','← Back to results','back')
  back.onclick = () => {
    selected = ''
    history.replaceState({},'',link(mode))
    renderDetails()
    const previous = Array.from(list.querySelectorAll<HTMLAnchorElement>('a[data-course]')).find(a => a.dataset.course === summary.code)
    previous?.focus()
  }
  const title = tag('div','','row')
  title.append(tag('strong',summary.code,'code'), bookmark(summary.code))
  const meta = tag('div','','meta')
  meta.append(tag('span',creditLabel(summary.credits)),tag('span',currentTerm()?.name))
  const warning=el('seatWarning').cloneNode(true) as HTMLElement
  warning.id='detailSeatWarning'
  detail.append(back,warning,title,tag('h2',summary.title),meta)
  detail.scrollTop = 0
  const current = new AbortController()
  detailRequest = current
  const query = params()
  query.set('code',summary.code)
  const loading = tag('p','Loading sections…')
  const delay = window.setTimeout(() => detail.append(loading),250)
  let course:Course
  try {
    const response = await fetch('/api/course?' + query, {signal:current.signal})
    if (!response.ok) throw new Error()
    course = await response.json()
    if (current.signal.aborted) return
  } catch {
    if (current.signal.aborted) return
    const retry = tag('button','Retry')
    retry.onclick = () => refresh()
    detail.append(tag('p','Could not load sections for this course.'),retry)
    return
  } finally {
    clearTimeout(delay)
    loading.remove()
  }
  // Compare only the displayed sections. Different rules must stay with their own CRNs.
  const first = course.sections[0].details
  const sharedDescription = first && course.sections.every(s => s.details?.description === first.description)
  const sharedRequirements = first && course.sections.every(({details}) =>
    details && details.prerequisites === first.prerequisites && details.restrictions === first.restrictions &&
    details.attributes.join('\n') === first.attributes.join('\n'))
  if (sharedDescription) detail.append(description(first.description))
  if (sharedRequirements) detail.append(requirements(first))
  detail.append(tag('h3','Sections (' + course.sections.length + ')'))
  if (course.sections.some(s => s.meetings.some(m => m.start || m.end))) {
    const zone = meetingZone(currentTerm()?.code ?? '')
    detail.append(tag('small','Meeting times are shown in Eastern Time (' + zone + ').'))
  }
  detail.append(...course.sections.map(s => sectionRow(s, course, !sharedDescription, !sharedRequirements)))
  planner.sync()
  detail.scrollTop = 0
}

function resultsHeading() {
  return mode === 'home' ? 'Explore courses' : mode === 'saved' ? 'Saved courses' : 'Courses'
}
function updateSeatWarning() {
  const until = currentTerm()?.seatsValidUntil
  const hidden = until == null || Date.now() < until
  el('seatWarning').hidden = hidden
  const detailWarning=document.getElementById('detailSeatWarning')
  if (detailWarning) detailWarning.hidden=hidden
}
window.setInterval(updateSeatWarning,60000)
function layout() {
  updateSeatWarning()
  // Keep the previous result count while a filter request is pending.
  if (document.body.dataset.view !== mode) el('heading').textContent = resultsHeading()
  document.body.dataset.view = mode
  const term = currentTerm()
  planner.setTerm(term)
  el('termName').textContent = term?.name || 'Semester'
  termButton.title = term ? 'Banner term ' + term.code : ''
  const subjects = term ? visibleSubjects(term) : []
  if (mode === 'home' && term) {
    const links = Array.from(campus.options).filter(option => option.value).map(option => {
      const a = tag('a')
      a.href = '/?' + new URLSearchParams({view:'courses', term:term.code, campus:option.value})
      a.title = option.title || option.text
      a.setAttribute('aria-label', 'Browse ' + a.title + ' courses')
      a.append(icon('pin'),option.text)
      return a
    })
    el('campuses').replaceChildren(...links)
  }
  const coverage = subjects.length === 1 ? subjects[0].code + ' only' : subjects.length + ' subjects'
  el('coverage').textContent = 'SETON HALL UNIVERSITY' + (term ? ' · ' + coverage.toUpperCase() : '')
  updateNav()
}
function shuffled<T>(items: Iterable<T>) {
  const result = Array.from(items)
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const item = result[i]
    result[i] = result[j]
    result[j] = item
  }
  return result
}

async function refresh() {
  layout()
  if (!terms.length) {
    list.replaceChildren(tag('p','No Banner sections have been imported yet.','empty'))
    return
  }
  request?.abort()
  detailRequest?.abort()
  const current = new AbortController()
  request = current
  const id = ++sequence
  try {
    const query = params()
    query.set('summary','1')
    if (mode === 'home') query.set('preview','1')
    const response = await fetch('/api/courses?' + query, {signal:current.signal})
    if (!response.ok) throw new Error('Request failed')
    const found: CourseSummary[] = await response.json()
    if (id !== sequence) return
    courses = mode === 'saved' ? found.filter(c => saved.has(c.code)) : found
    if (selected && !courses.some(c => c.code === selected)) {
      selected = ''
      history.replaceState({},'',link(mode))
    }
    const n = courses.length
    el('status').textContent = n + (n === 1 ? ' course' : ' courses')
    const heading = resultsHeading() + (mode === 'home' ? '' : ' (' + n + ')')
    if (el('heading').textContent !== heading) el('heading').textContent = heading
    const displayed = mode === 'home' ? shuffled(courses).slice(0,3) : courses
    const results = document.createDocumentFragment()
    const grouped = mode !== 'home' && displayed[0]?.subject !== displayed.at(-1)?.subject
    for (const [i,course] of displayed.entries()) {
      if (grouped && course.subject !== displayed[i-1]?.subject) {
        results.append(tag('h3', course.subjectName, 'subject-heading'))
      }
      results.append(card(course))
    }
    list.replaceChildren(results)
    if (!n && mode === 'home') {
      const term = currentTerm()
      const message = term?.viewOnly
        ? 'No introductory undergraduate courses are listed at South Orange for this semester.'
        : 'No introductory undergraduate courses have confirmed openings at South Orange for this semester.'
      list.append(tag('p',message,'empty'))
    } else if (!n) {
      const empty = mode === 'saved' && !saved.size
      const box = tag('div','','empty')
      const reset = tag('a',empty ? 'Browse courses' : 'Clear search and filters')
      reset.href = link(empty ? 'courses' : mode,'',false)
      const term = currentTerm()
      const hint = term && !visibleSubjects(term).length
        ? 'No subjects match this academic level and campus. Try a different level, campus or semester.'
        : 'Try a different keyword, filter or semester.'
      box.append(tag('strong',empty ? 'No saved courses yet' : 'No matching courses'),tag('p',empty ? 'Select the bookmark on a course to save it here.' : hint),reset)
      list.append(box)
    }
    await renderDetails()
    if (id !== sequence) return
    if (selected) list.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'})
    else el('results').scrollTop = 0
  } catch {
    if (current.signal.aborted || id !== sequence) return
    el('heading').textContent = resultsHeading()
    courses = []
    renderDetails()
    const retry = tag('button','Try again')
    retry.onclick = refresh
    list.replaceChildren(tag('p','Could not load courses.'),retry)
  }
}
function restore() {
  const p = new URLSearchParams(location.search)
  mode = route(p)
  selected = p.get('course') || ''
  input.value = p.get('q') ?? ''
  const requested = p.get('term')
  const code = terms.find(term => term.name === requested)?.code ?? requested
  const semester = termOptions.find(option => option.value === code) ?? termOptions[0]
  if (semester) semester.checked = true
  const showFilters = mode !== 'home'
  const requestedLevel = p.get('level') ?? (p.get('graduate') === '0' ? 'undergraduate' : 'all')
  level.value = showFilters ? requestedLevel : 'all'
  if (level.selectedIndex < 0) level.selectedIndex = 0
  campus.value = showFilters ? p.get('campus') ?? '' : ''
  if (campus.selectedIndex < 0) campus.selectedIndex = 0
  openSeats.checked = showFilters && p.get('open') === '1'
  updateFilters()
  for (const field of filters.querySelectorAll<HTMLSelectElement>('select[name=subject], select[name=credits], select[name=delivery], select[name=day]')) {
    const value = showFilters ? p.get(field.name) ?? '' : ''
    field.value = field.name === 'credits' && Number(value) > 6 ? '7+' : value
    if (field.selectedIndex < 0) field.selectedIndex = 0
  }
  return refresh()
}
function apply(push = false, preserveSelection = false) {
  if (!preserveSelection) selected = ''
  history[push ? 'pushState' : 'replaceState']({},'',link(mode,selected))
  refresh()
}
lookup.onsubmit = event => {
  event.preventDefault()
  const home = mode === 'home'
  if (home) mode = 'courses'
  apply(home)
  input.focus()
}
input.oninput = () => {
  if (mode !== 'home') apply()
}
function toggleSemesters(open: boolean) {
  semesters.hidden = !open
  termButton.setAttribute('aria-expanded', String(open))
  if (open) semesters.querySelector<HTMLInputElement>('input:checked')!.focus({preventScroll:true})
}
termButton.onclick = () => toggleSemesters(semesters.hidden)
semesters.onchange = () => {
  updateFilters()
  apply(false,true)
}
function finishSemesterChoice() {
  toggleSemesters(false)
  termButton.focus({preventScroll:true})
}
semesters.onclick = event => {
  if (event.target instanceof HTMLInputElement) finishSemesterChoice()
}
lookup.addEventListener('keydown', event => {
  if (!semesters.hidden && (event.key === 'Escape' || event.key === 'Enter')) {
    event.preventDefault()
    finishSemesterChoice()
  }
})
function dismissSemesters(event: Event) {
  if (!semesters.hidden && event.target instanceof Node && !termButton.parentElement!.contains(event.target)) {
    toggleSemesters(false)
  }
}
document.addEventListener('pointerdown', dismissSemesters)
document.addEventListener('focusin', dismissSemesters)
filters.onchange = event => {
  if (event.target === level || event.target === campus) updateFilters()
  apply(false,true)
}
// Read the controls after the browser completes the native reset action.
filters.onreset = () => window.setTimeout(() => {
  updateFilters()
  apply(false,true)
}, 0)
el('toggle').onclick = () => {
  const shown = filters.classList.toggle('expanded')
  el('toggle').setAttribute('aria-expanded',String(shown))
}
document.addEventListener('keydown', event => {
  if (event.key === '/' && !document.querySelector('dialog[open]') && !event.ctrlKey && !event.metaKey && !event.altKey && !['INPUT','SELECT','TEXTAREA'].includes(document.activeElement?.tagName || '')) {
    event.preventDefault()
    input.focus()
    input.select()
  }
})
compact.addEventListener('change',renderDetails)
async function start() {
  el('heading').textContent = resultsHeading()
  try {
    const response = await fetch('/api/terms')
    if (!response.ok) throw new Error()
    terms = await response.json()
    for (const term of terms) {
      const radio = tag('input','','sr')
      radio.type = 'radio'
      radio.name = 'term'
      radio.value = term.code
      const label = tag('label')
      label.append(radio,term.name,icon('check'))
      semesters.append(label)
      termOptions.push(radio)
    }
    termButton.disabled = !terms.length
    window.addEventListener('popstate',restore)
    await restore()
  } catch {
    termButton.disabled = true
    list.replaceChildren(tag('p','Could not load semesters. Reload to try again.','empty'))
  } finally {
    delete document.body.dataset.loading
  }
}
start()

function rotateHeadline() {
  const heading = document.querySelector<HTMLElement>('#intro h1')!
  const words = shuffled(heading.querySelectorAll<HTMLElement>('.rotating-word span'))
  if (words.length < 2) return
  // Avoid repeating the opening word on consecutive reloads in the same tab.
  try {
    const key = 'SearchSHU:openingWord'
    if (words[0].textContent === sessionStorage.getItem(key)) words.push(words.shift()!)
    sessionStorage.setItem(key, words[0].textContent!)
  } catch { /* Shuffling also works when browser storage is disabled. */ }
  for (const word of words) {
    word.classList.toggle('current', word === words[0])
    word.setAttribute('aria-hidden', String(word !== words[0]))
  }
  const motion = matchMedia('(prefers-reduced-motion: no-preference)')
  const timing = {duration: 500, easing: 'cubic-bezier(.65,0,.35,1)'}
  let index = 0
  let timeout: number

  function advance() {
    const previous = words[index]
    const before = heading.firstElementChild!.getBoundingClientRect().left
    index = (index + 1) % words.length
    const next = words[index]
    previous.classList.remove('current')
    next.classList.add('current')

    // The new phrase is already centered. Animate from the old position to avoid a jump.
    const offset = before - heading.firstElementChild!.getBoundingClientRect().left
    if (offset) heading.animate([{transform: `translateX(${offset}px)`}, {transform: 'none'}], timing)
    previous.animate([{transform:'none', opacity:1}, {transform:'translateY(-100%)', opacity:0}], timing)
    next.animate([{transform:'translateY(100%)', opacity:0}, {transform:'none', opacity:1}], timing)
    timeout = window.setTimeout(advance, 3000)
  }

  function syncRotation() {
    clearTimeout(timeout)
    if (motion.matches && !document.hidden && mode === 'home') {
      timeout = window.setTimeout(advance, 2500)
    }
  }
  motion.addEventListener('change',syncRotation)
  document.addEventListener('visibilitychange',syncRotation)
  new MutationObserver(syncRotation).observe(document.body, {attributes:true, attributeFilter:['data-view']})
  syncRotation()
}
rotateHeadline()
