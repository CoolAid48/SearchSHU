import { staleMinutes } from './config.js'
import type { Connection } from './database/store.js'
import { bannerText, instructorName, normalize } from './text.js'
import { levels, type AcademicLevel } from './scraper/levels.js'
import type { Snapshot } from './scraper/snapshots.js'

type Offering = Snapshot['courses'][number]
type RawSection = Offering['sections'][number]
export type Section = RawSection & { available: number | null, delivery: string[] }
export type Course = Omit<Offering, 'sections'> & {
  sections:Section[], title:string, credits:number | null, updated:string, seatsChecked:string
}

export type CourseSummary = Pick<Course,'code'|'subject'|'subjectName'|'title'|'credits'> & {
  sectionCount:number, openCount:number, unknownSeats:boolean
}

export type Campuses = Partial<Record<AcademicLevel | 'all',string[]>>
type Subject = { code:string, name:string, campuses:Campuses }

export interface Term {
  code: string
  name: string
  viewOnly: boolean
  seatsValidUntil: number | null
  subjects: Subject[]
  delivery: Record<string,Campuses>
  credits: number[]
}

type TermRow = { checked:string, term:string, name:string, viewOnly:number, subject:string, subjectName:string,
  campus:string | null, credits:number | null, level:AcademicLevel | null, format:RawSection['format'], meetings:string }
type SearchRow = Omit<Section, 'delivery' | 'details' | 'instructors' | 'meetings' | 'open'> & {
  code:string, subject:string, subjectName:string, updated:string, seatsChecked:string, isOpen:number | null,
  description:string | null, prerequisites:string | null, restrictions:string | null,
  attributes:string | null, instructors:string, meetings:string
}

const label = (value:string | null) => value === null ? null : bannerText(value)
const natural = new Intl.Collator('en', {numeric:true, sensitivity:'base'})
function ordered<T extends {code:string,subject:string}>(courses:Map<string,T>) {
  return [...courses.values()].sort((a,b) => a.subject.localeCompare(b.subject) || natural.compare(a.code, b.code))
}

function addSubject(subjects:Map<string,Subject>, row:TermRow) {
  let subject = subjects.get(row.subject)
  if (!subject) {
    subject = {code:row.subject, name:bannerText(row.subjectName), campuses:{}}
    subjects.set(row.subject,subject)
  }
  addCampus(subject.campuses,row)
}

// Record actual level/campus pairs for both subjects and delivery options.
function addCampus(locations:Campuses, row:TermRow) {
  for (const key of ['all', row.level] as const) {
    if (!key) continue
    const campuses = locations[key] ??= []
    if (row.campus && !campuses.includes(row.campus)) campuses.push(row.campus)
  }
}

function requestedLevel(params: URLSearchParams) {
  const value = params.get('level')
  if (!value && params.get('graduate') === '0') return 'undergraduate'
  return levels.find(level => level === value) ?? 'all'
}

// Retain the numeric fallback only for terms awaiting their first level sync.
const estimatedUndergraduate = `(
  s.term NOT IN (SELECT term FROM level_syncs)
  AND CAST(substr(s.code, instr(s.code, ' ') + 1) AS INTEGER) < 5000
)`
const levelKey = 'l.term=s.term AND l.crn=s.crn AND l.code=s.code'
const matchesLevel = `(
  EXISTS (SELECT 1 FROM section_levels l WHERE ${levelKey} AND l.level=:level)
  OR (:level='undergraduate' AND ${estimatedUndergraduate})
)`

// Banner frequently says "Traditional" even for fully online sections.
type DeliveryMeeting = Pick<RawSection['meetings'][number], 'building' | 'start' | 'days'>
export function deliveryMethods(meetings: DeliveryMeeting[], format: RawSection['format']) {
  let physical = false
  const online = new Set<string>()
  for (const meeting of meetings) {
    const location = meeting.building?.trim().toUpperCase()
    if (location === 'ASYNCHRONOUS WEB') online.add('online-asynchronous')
    else if (location === 'SYNCHRONOUS REMOTE') online.add('online-synchronous')
    else if (!location) {
      // Many regular meetings get their room assignments later in the semester.
      physical ||= format === 'Traditional' && !!meeting.start && meeting.days.length > 0
    } else if (!['NO','NO ROOM','TBA','TBD'].includes(location)) physical = true
  }
  // Clinical sites and other off-campus rooms are physical locations.
  if (physical) return online.size ? ['hybrid'] : ['in-person']
  return [...online]
}

const filters = `
  AND (:subject = '' OR c.subject = :subject)
  AND (:campus = '' OR s.campus = :campus)
  AND (:level = 'all' OR ${matchesLevel})
  AND (:credits = '' OR s.credits = :credits OR (:credits = '7+' AND s.credits > 6))
`

const meetingLocations = `(SELECT json_group_array(json_object('building', m.building, 'start', m.start_time, 'days', json(m.days)))
            FROM meetings m WHERE m.term = s.term AND m.crn = s.crn)`
const matchingSections = `
    FROM sections s JOIN courses c USING (term, code) JOIN imports i USING (term, subject)
    LEFT JOIN term_status t USING (term)
    WHERE s.term = :term AND (:code = '' OR s.code = :code)
      -- Give each eligible subject one random course, then choose three subjects.
      -- Group first so extra sections never increase a course's odds.
      AND (:preview = 0 OR s.code IN (
        SELECT code FROM (
          SELECT p.code, row_number() OVER (PARTITION BY pc.subject ORDER BY random()) AS pick
          FROM sections p JOIN courses pc USING (term, code)
          JOIN section_levels l USING (term, crn, code)
          LEFT JOIN term_status status USING (term)
          WHERE p.term = :term AND p.campus = :campus AND l.level = 'undergraduate'
            AND (status.view_only = 1 OR (p.is_open = 1 AND p.available > 0))
            AND substr(p.code, instr(p.code, ' ') + 1) GLOB '[0-9][0-9][0-9][0-9]'
            AND substr(p.code, instr(p.code, ' ') + 1) BETWEEN '0000' AND '2000'
          GROUP BY pc.subject, p.code
        ) WHERE pick = 1 ORDER BY random() LIMIT 3
      ))
      ${filters}
      AND (:openOnly = 0 OR (coalesce(t.view_only, 0) = 0 AND s.available > 0))
      AND (:day = '' OR EXISTS (
        SELECT 1 FROM meetings m, json_each(m.days) d
        WHERE m.term = s.term AND m.crn = s.crn AND substr(d.value, 1, 3) = :day
      ))
      AND (:exact = '' OR c.subject = :exact)
      AND instr(s.search_text, :query) > 0
    ORDER BY c.code, s.position
`

// Prepare once per connection. Each request sees the latest committed import.
export function createSearch(db: Connection) {
  const list = db.prepare(`
    SELECT DISTINCT i.term, i.seats_checked_at AS checked, coalesce(i.term_name, i.term) AS name, i.subject, s.campus, s.format,
           ${meetingLocations} AS meetings,
           coalesce(t.view_only, 0) AS viewOnly, i.subject_name AS subjectName, s.credits,
           coalesce(l.level, CASE WHEN ${estimatedUndergraduate} THEN 'undergraduate' END) AS level
    FROM imports i JOIN courses c USING (term, subject) JOIN sections s USING (term, code)
    LEFT JOIN term_status t USING (term)
    LEFT JOIN section_levels l ON ${levelKey}
    ORDER BY i.term DESC, i.subject_name, s.credits
  `)
  const knownSubject = db.prepare(`
    SELECT 1 FROM imports WHERE subject = ? UNION ALL SELECT 1 FROM banner_subjects WHERE subject = ? LIMIT 1
  `)
  const resolveTerm = db.prepare(`
    SELECT term FROM imports WHERE ? = '' OR term = ? OR term_name = ? ORDER BY term DESC LIMIT 1
  `)
  // Cards need seat totals and titles. Only delivery filtering needs meeting locations.
  const cards = db.prepare(`
    SELECT c.code, c.subject, i.subject_name AS subjectName, s.title, s.credits, s.format,
           CASE WHEN t.view_only THEN NULL ELSE s.available END AS available,
           CASE WHEN :delivery <> '' THEN ${meetingLocations} END AS meetings
    ${matchingSections}
  `)
  const find = db.prepare(`
    SELECT c.code, c.subject, i.subject_name AS subjectName, i.imported_at AS updated, i.seats_checked_at AS seatsChecked,
           s.crn, s.section, s.title, s.credits, s.credit_low AS creditLow, s.credit_high AS creditHigh,
           s.campus, s.format, CASE WHEN t.view_only THEN 0 ELSE s.is_open END AS isOpen,
           s.seats, s.capacity, s.waitlist_seats AS waitlistSeats, s.cross_list_seats AS crossListSeats,
           CASE WHEN t.view_only THEN NULL ELSE s.available END AS available,
           s.description, s.prerequisites, s.restrictions, s.attributes,
           (SELECT json_group_array(f.name ORDER BY f.position)
              FROM section_instructors f WHERE f.term = s.term AND f.crn = s.crn) AS instructors,
           (SELECT json_group_array(json_object(
                'days', json(m.days), 'start', m.start_time, 'end', m.end_time,
                'building', m.building, 'room', m.room, 'instructors', json(m.instructors)
              ) ORDER BY m.position)
              FROM meetings m WHERE m.term = s.term AND m.crn = s.crn) AS meetings
    ${matchingSections}
  `)

  function terms(): Term[] {
    const groups = new Map<string, Term>()
    const rows = list.all() as TermRow[]
    const subjects = new Map<string,Map<string,Subject>>()
    for (const row of rows) {
      const group: Term = groups.get(row.term) ?? {
        code:row.term, name:row.name, viewOnly:row.viewOnly === 1, seatsValidUntil:null, subjects:[], delivery:{}, credits:[]
      }
      if (!group.viewOnly) {
        const until = (Date.parse(row.checked) || 0) + staleMinutes*60000
        group.seatsValidUntil = Math.min(group.seatsValidUntil ?? until,until)
      }
      if (!subjects.has(row.term)) subjects.set(row.term,new Map())
      addSubject(subjects.get(row.term)!,row)
      for (const method of deliveryMethods(JSON.parse(row.meetings),row.format)) {
        addCampus(group.delivery[method] ??= {},row)
      }
      if (row.credits !== null && !group.credits.includes(row.credits)) group.credits.push(row.credits)
      groups.set(row.term, group)
    }
    for (const group of groups.values()) {
      group.subjects = [...subjects.get(group.code)!.values()]
      group.credits.sort((a,b) => a-b)
    }
    return [...groups.values()]
  }

  function selection(params: URLSearchParams) {
    const requested = params.get('term') ?? ''
    const selected = resolveTerm.get(requested,requested,requested) as {term:string} | undefined
    if (!selected) return null
    const preview = params.get('preview') === '1'
    const level = preview ? 'undergraduate' : requestedLevel(params)
    const common = {
      term:selected.term, subject:params.get('subject') ?? '',
      campus:preview ? 'South Orange' : params.get('campus') ?? '',
      credits:params.get('credits') ?? '', level
    }
    const openOnly = Number(!preview && params.get('open') === '1')
    const day = params.get('day')?.toLowerCase() ?? ''
    const text = (params.get('q') ?? '').trim()
    const code = text.toUpperCase()
    const exact = /^[A-Z]{4}$/.test(code) && knownSubject.get(code,code) ? code : ''
    const query = exact ? '' : normalize(text)
    return {...common,openOnly,day,query,exact,preview:Number(preview),code:params.get('code') ?? ''}
  }

  function summaries(params: URLSearchParams): CourseSummary[] {
    const scope = selection(params)
    if (!scope) return []
    const delivery = params.get('delivery') ?? ''
    type CardRow = Pick<SearchRow,'code'|'subject'|'subjectName'|'title'|'credits'|'available'|'format'|'meetings'>
    const rows = cards.all({...scope,delivery}) as CardRow[]
    const courses = new Map<string,CourseSummary>()
    for (const row of rows) {
      if (delivery && !deliveryMethods(JSON.parse(row.meetings),row.format).includes(delivery)) continue
      let course = courses.get(row.code)
      if (!course) {
        course = {code:row.code,subject:row.subject,subjectName:bannerText(row.subjectName),
          title:bannerText(row.title),credits:row.credits,sectionCount:0,openCount:0,unknownSeats:false}
        courses.set(row.code,course)
      }
      if (course.credits !== row.credits) course.credits = null
      course.sectionCount++
      if (row.available === null) course.unknownSeats = true
      else if (row.available > 0) course.openCount++
    }
    return ordered(courses)
  }

  function search(params: URLSearchParams): Course[] {
    const scope = selection(params)
    if (!scope) return []
    const delivery = params.get('delivery')
    const rows = find.all(scope) as SearchRow[]
    const courses = new Map<string, Course>()
    for (const row of rows) {
      const {code, subject, subjectName, updated, seatsChecked, isOpen, description, prerequisites, restrictions,
        attributes, instructors, meetings, ...section} = row
      const times: Section['meetings'] = JSON.parse(meetings)
      const methods = deliveryMethods(times, section.format)
      if (delivery && !methods.includes(delivery)) continue
      section.title = bannerText(section.title)
      section.campus = label(section.campus)
      section.format = label(section.format)
      let course = courses.get(code)
      if (!course) {
        course = {code, subject, subjectName:bannerText(subjectName), updated, seatsChecked,
          title:section.title, credits:section.credits, sections:[]}
        courses.set(code, course)
      }
      if (section.credits !== course.credits) course.credits = null
      for (const time of times) {
        time.building = label(time.building)
        time.room = label(time.room)
        time.instructors = time.instructors.map(instructorName)
      }
      course.sections.push({...section, delivery:methods, open:isOpen === null ? null : isOpen === 1,
        instructors:JSON.parse(instructors).map(instructorName), meetings:times,
        details:attributes === null ? undefined : {description:label(description), prerequisites:label(prerequisites),
          restrictions:label(restrictions), attributes:JSON.parse(attributes).map(bannerText)}
      })
    }
    return ordered(courses)
  }

  return {terms, search, summaries}
}
