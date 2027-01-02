import type { SectionDetails } from './details.js'

// Normalize Banner class search results.
type Row = Record<string, unknown>

function object(value: unknown, field: string): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${field}.`)
  return value as Row
}

function list(value: unknown, field: string): unknown[] {
  if (value == null) return []
  if (!Array.isArray(value)) throw new Error(`Invalid ${field}.`)
  return value
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Missing or invalid ${field}.`)
  return value.trim()
}

function optional(value: unknown, field: string) {
  return value == null || value === '' ? null : text(value, field)
}

function number(value: unknown, field: string, fractional = false) {
  if (value == null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || (!fractional && !Number.isSafeInteger(value))) {
    throw new Error(`Invalid ${field}.`)
  }
  return value
}

const weekdays = ['monday','tuesday','wednesday','thursday','friday','saturday','sunday']
function clock(value: unknown) {
  if (value == null || value === '') return null
  if (typeof value !== 'string' || !/^([01]\d|2[0-3])[0-5]\d$/.test(value)) throw new Error('Invalid meeting time.')
  return value.slice(0,2) + ':' + value.slice(2)
}

function facultyNames(value: unknown) {
  return list(value, 'faculty').map(member => text(object(member,'faculty member').displayName,'faculty displayName'))
}

function sectionCredits(row: Row) {
  const hours = number(row.creditHours, 'creditHours', true)
  const creditLow = number(row.creditHourLow, 'creditHourLow', true)
  const creditHigh = number(row.creditHourHigh, 'creditHourHigh', true)
  const indicator = optional(row.creditHourIndicator, 'creditHourIndicator')
  if ([hours, creditLow, creditHigh].some(value => value !== null && value < 0)) {
    throw new Error('Negative credit hours.')
  }
  if (creditLow !== null && creditHigh !== null && creditLow > creditHigh) {
    throw new Error('Invalid credit range.')
  }
  // SHU also represents fixed credits with only the lower bound populated.
  const fixed = creditHigh === null && indicator === null ? creditLow : null
  return {credits: hours ?? fixed, creditLow, creditHigh}
}

function section(row: Row) {
  // SHU can supply the only instructor here, leaving each meeting's faculty empty.
  const instructors = new Set(facultyNames(row.faculty))
  const meetings = list(row.meetingsFaculty, 'meetingsFaculty').map(entry => {
    const group = object(entry, 'meeting group')
    const faculty = facultyNames(group.faculty)
    for (const name of faculty) instructors.add(name)
    const time = object(group.meetingTime, 'meetingTime')
    const days = weekdays.filter(day => {
      if (time[day] != null && typeof time[day] !== 'boolean') throw new Error(`Invalid ${day} flag.`)
      return time[day] === true
    })
    return {
      days, start: clock(time.beginTime), end: clock(time.endTime),
      building: optional(time.buildingDescription ?? time.building, 'building'),
      room: optional(time.room, 'room'), instructors: faculty
    }
  })
  if (row.openSection != null && typeof row.openSection !== 'boolean') throw new Error('Invalid openSection.')
  // Allowlist fields. Never pass through raw faculty records, emails or internal IDs.
  return {
    crn: text(row.courseReferenceNumber, 'CRN'),
    section: optional(row.sequenceNumber, 'sequenceNumber'),
    title: text(row.courseTitle, 'courseTitle'),
    ...sectionCredits(row),
    campus: optional(row.campusDescription, 'campusDescription'),
    format: optional(row.instructionalMethodDescription, 'instructionalMethodDescription'),
    instructors: [...instructors], meetings,
    open: row.openSection ?? null,
    seats: number(row.seatsAvailable, 'seatsAvailable'),
    capacity: number(row.maximumEnrollment, 'maximumEnrollment'),
    waitlistSeats: number(row.waitAvailable, 'waitAvailable'),
    crossListSeats: number(row.crossListAvailable, 'crossListAvailable')
  }
}

type BannerSection = ReturnType<typeof section> & {details?: SectionDetails}

export function parseBanner(payload: unknown) {
  const pages = Array.isArray(payload) ? payload : [payload]
  const grouped = new Map<string, BannerSection[]>()
  const crns = new Set<string>()
  let termCode: string | undefined
  let termName: string | null = null
  const subjects = new Map<string, string>()
  let total: number | undefined

  for (const raw of pages) {
    const page = object(raw, 'Banner search response')
    if (page.success !== true || !Array.isArray(page.data)) throw new Error('Expected a successful Banner search response.')
    if (page.pathMode != null && page.pathMode !== 'search') throw new Error('Expected Banner search pathMode.')
    const count = number(page.totalCount, 'totalCount')
    if (count === null || count <= 0 || !page.data.length) throw new Error('Empty or missing section count.')
    total ??= count
    if (total !== count) throw new Error('Section count changed between pages.')
    if ((page.pageOffset ?? 0) !== crns.size) throw new Error('Missing, overlapping or out-of-order Banner pages.')
    for (const item of page.data) {
      const row = object(item, 'section')
      const term = text(row.term, 'term')
      termCode ??= term
      if (term !== termCode) throw new Error('Mixed terms. Import one semester at a time.')
      termName ??= optional(row.termDesc, 'termDesc')
      // courseDisplay is a label. Group by the underlying course number.
      if (row.courseDisplay != null && typeof row.courseDisplay !== 'string') throw new Error('Invalid courseDisplay.')
      const subject = text(row.subject, 'subject').toUpperCase()
      const name = optional(row.subjectDescription, 'subjectDescription')
      if (name) subjects.set(subject, name)
      const code = subject + ' ' + text(row.courseNumber, 'courseNumber')
      const parsed = section(row)
      if (crns.has(parsed.crn)) throw new Error(`Duplicate CRN in term ${term}: ${parsed.crn}.`)
      crns.add(parsed.crn)
      const sections = grouped.get(code) ?? []
      sections.push(parsed)
      grouped.set(code, sections)
    }
  }
  if (!termCode || crns.size !== total) throw new Error('Incomplete Banner response. Include all pages of one search.')
  const courses = Array.from(grouped, ([code, sections]) => {
    const subject = code.split(' ')[0]
    return {code, subject, subjectName: subjects.get(subject) ?? subject, sections}
  })
  return { termCode, termName, sectionCount: crns.size, courses }
}
