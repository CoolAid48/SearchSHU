import type { Course, Section } from './catalog.js'

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const input = el<HTMLInputElement>('q')
const filters = el<HTMLFormElement>('filters')
const lookup = el<HTMLFormElement>('lookup')
const termButton = el<HTMLButtonElement>('term')
const semesters = el<HTMLFieldSetElement>('semesters')
const termOptions = Array.from(semesters.querySelectorAll<HTMLInputElement>('input'))
function currentTerm() {
  return termOptions.find(option => option.checked)!.value
}
const list = el('list')
const detail = el('detail')
const compact = matchMedia('(max-width: 760px)')
const key = 'SearchSHU:saved'
let saved = new Set<string>()
try {
  const values: unknown = JSON.parse(localStorage.getItem(key) || '[]')
  if (Array.isArray(values)) saved = new Set(values.filter(x => typeof x === 'string'))
} catch { /* Private browsing may disable storage. */ }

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

type Mode = 'home' | 'catalog' | 'saved'
let mode: Mode = 'home'
let selected = ''
let courses: Course[] = []
let request: AbortController | undefined
let sequence = 0
function params() {
  const p = new URLSearchParams()
  for (const form of [lookup, filters]) {
    new FormData(form).forEach((v,k) => {
      if (typeof v === 'string' && v.trim()) p.set(k,v.trim())
    })
  }
  if (mode === 'home') p.delete('q')
  return p
}
function link(view: Mode, code = '', keepFilters = true) {
  const p = keepFilters ? params() : new URLSearchParams({term: currentTerm()})
  if (view !== 'home') p.set('view',view)
  if (code) p.set('course',code)
  return '/?' + p
}
function updateNav() {
  for (const id of ['catalog','saved'] as const) {
    el<HTMLAnchorElement>(id).href = link(id, '', false)
    if (id === mode) el(id).setAttribute('aria-current','page')
    else el(id).removeAttribute('aria-current')
  }
  el<HTMLAnchorElement>('all').href = link('catalog')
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
      localStorage.setItem(key,JSON.stringify([...saved]))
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
  if (credits === null) return 'Credits unverified'
  return credits === 1 ? '1 credit' : credits + ' credits'
}
function availability(sections: Section[]) {
  const open = sections.filter(s => (s.seats ?? 0) > 0).length
  if (!sections.length) return tag('span','No demo sections','availability')
  if (open) return tag('span',open + ' of ' + sections.length + (sections.length === 1 ? ' section open' : ' sections open'),'availability open')
  if (sections.some(s => s.seats === null)) return tag('span','Availability unknown','availability')
  return tag('span','Full','availability full')
}
function card(course: Course) {
  const box = tag('div','','card')
  const a = tag('a')
  a.href = link(mode === 'saved' ? 'saved' : 'catalog',course.code)
  a.dataset.course = course.code
  const bottom = tag('div','','row')
  bottom.append(availability(course.sections),tag('span',creditLabel(course.credits)))
  a.append(tag('strong',course.code,'code'),tag('h3',course.title),bottom)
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

function sectionRow(section: Section) {
  const row = tag('section','','section')
  const top = tag('div','','row')
  const seats = section.seats
  const label = seats === null ? 'Seats unknown' : seats === 0 ? 'Full' : seats === 1 ? '1 seat open' : seats + ' seats open'
  const badge = tag('span',label,'badge ' + (seats === null ? '' : seats === 0 ? 'full' : 'open'))
  top.append(tag('strong',section.instructor),badge)
  row.append(top)
  for (const m of section.meetings) {
    const meeting = tag('div','','meeting')
    meeting.append(tag('b',m.days.join(' / ')),tag('span',m.time),tag('span',m.room))
    row.append(meeting)
  }
  if (!section.meetings.length) row.append(tag('p','Meeting time to be announced'))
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
  row.append(copy)
  return row
}
function renderDetails() {
  // Wide screens preview the first match. Small screens wait for a tap.
  const course = courses.find(c => c.code === selected) ?? courses[0]
  const show = !!course && mode !== 'home' && (!compact.matches || !!selected)
  document.body.classList.toggle('show-detail',show)
  detail.replaceChildren()
  for (const item of list.querySelectorAll('a[data-course]')) {
    if (show && item.getAttribute('data-course') === course.code) item.setAttribute('aria-current','true')
    else item.removeAttribute('aria-current')
  }
  if (!show) return
  const back = tag('button','← Back to results','back')
  back.onclick = () => {
    selected = ''
    history.replaceState({},'',link(mode))
    renderDetails()
    const previous = Array.from(list.querySelectorAll<HTMLAnchorElement>('a[data-course]')).find(a => a.dataset.course === course.code)
    previous?.focus()
  }
  const title = tag('div','','row')
  title.append(tag('strong',course.code,'code'), bookmark(course.code))
  const meta = tag('div','','meta')
  meta.append(tag('span',creditLabel(course.credits)),tag('span',currentTerm()),tag('span','Demo schedule'))
  detail.append(back,title,tag('h2',course.title),meta,tag('p',course.description))
  const requirements = tag('div','','requirements')
  requirements.append(tag('strong','Prerequisites'),tag('span',course.prerequisites))
  detail.append(requirements)
  const n = course.sections.length
  detail.append(tag('h3','Sample sections (' + n + ')'))
  if (!n) detail.append(tag('p','This demo has no sections for the selected semester.'))
  else detail.append(tag('small','Instructor assignments, CRNs, meeting details and seats are simulated.'))
  detail.append(...course.sections.map(sectionRow))
  detail.scrollTop = 0
}

function layout() {
  document.body.dataset.view = mode
  el('termName').textContent = currentTerm()
  updateNav()
  el('heading').textContent = mode === 'home' ? 'Explore courses' : mode === 'saved' ? 'Saved courses' : 'Courses'
}
async function refresh() {
  layout()
  request?.abort()
  const current = new AbortController()
  request = current
  const id = ++sequence
  try {
    const response = await fetch('/api/courses?' + params(), {signal:current.signal})
    if (!response.ok) throw new Error('Request failed')
    const found: Course[] = await response.json()
    if (id !== sequence) return
    courses = mode === 'saved' ? found.filter(c => saved.has(c.code)) : found
    if (selected && !courses.some(c => c.code === selected)) {
      selected = ''
      history.replaceState({},'',link(mode))
    }
    const n = courses.length
    el('status').textContent = n + (n === 1 ? ' course' : ' courses')
    if (mode !== 'home') el('heading').textContent += ' (' + n + ')'
    const displayed = mode === 'home' ? courses.slice(0,3) : courses
    list.replaceChildren(...displayed.map(card))
    if (!n) {
      const empty = mode === 'saved' && !saved.size
      const box = tag('div','','empty')
      const reset = tag('a',empty ? 'Browse courses' : 'Clear search and filters')
      reset.href = link(empty ? 'catalog' : mode,'',false)
      box.append(tag('strong',empty ? 'No saved courses yet' : 'No matching courses'),tag('p',empty ? 'Select the bookmark on a course to save it here.' : 'Try a different keyword, day or semester.'),reset)
      list.append(box)
    }
    renderDetails()
    if (selected) list.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'})
    else el('results').scrollTop = 0
  } catch {
    if (current.signal.aborted) return
    courses = []
    renderDetails()
    const retry = tag('button','Try again')
    retry.onclick = refresh
    list.replaceChildren(tag('p','Could not load courses.'),retry)
  }
}
function restore() {
  const p = new URLSearchParams(location.search)
  mode = p.get('view') === 'saved' ? 'saved' : p.get('view') === 'catalog' ? 'catalog' : 'home'
  selected = p.get('course') || ''
  input.value = p.get('q') ?? ''
  const semester = termOptions.find(option => option.value === p.get('term')) ?? termOptions[0]
  semester.checked = true
  for (const field of document.querySelectorAll('select')) {
    field.value = p.get(field.name) ?? ''
    if (field.selectedIndex < 0) field.selectedIndex = 0
  }
  filters.querySelector('input')!.checked = p.get('open') === '1'
  refresh()
}
function apply(push = false, preserveSelection = false) {
  if (!preserveSelection) selected = ''
  history[push ? 'pushState' : 'replaceState']({},'',link(mode,selected))
  refresh()
}
lookup.onsubmit = event => {
  event.preventDefault()
  const home = mode === 'home'
  if (home) mode = 'catalog'
  apply(home)
  input.focus()
}
for (const btn of document.querySelectorAll<HTMLButtonElement>('#examples button')) {
  btn.onclick = () => {
    input.value = btn.textContent!
    input.focus()
  }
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
semesters.onchange = () => apply(false,true)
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
filters.onchange = () => apply(false,true)
filters.onreset = () => queueMicrotask(() => apply(false,true))
el('toggle').onclick = () => {
  const shown = filters.classList.toggle('expanded')
  el('toggle').setAttribute('aria-expanded',String(shown))
}
document.addEventListener('keydown', event => {
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !['INPUT','SELECT','TEXTAREA'].includes(document.activeElement?.tagName || '')) {
    event.preventDefault()
    input.focus()
    input.select()
  }
})
compact.addEventListener('change',renderDetails)
window.addEventListener('popstate',restore)
restore()
