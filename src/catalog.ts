import { curriculum } from './curriculum.js'

// Keep the browser's data contract separate from any future SHU export format.
export interface Section {
  term: string
  crn: string
  instructor: string
  meetings: { days: string[], time: string, room: string }[]
  seats: number | null  // null means unknown here
}

export interface Course {
  code: string
  title: string
  credits: number | null
  description: string
  prerequisites: string
  sections: Section[]
}

// All assignments, meetings, CRNs and seat counts are examples, independent of Banner.
const spring = 'Spring 2027'
const fall = 'Fall 2026'
const hemann = 'Jason Hemann'
const kahl = 'Nathan Kahl'
const minimair = 'Manfred Minimair'
const kenneth = 'Kenneth Ganning'
const evan = 'Evan Ganning'
const albagli = 'Sivan Albagli-Kim'
const anand = 'Shajina Anand'
const reynolds = 'Eugene Reynolds'

const meeting = (days: string[], time: string, room: string) => ({ days, time, room })
function section(term: string, crn: string, instructor: string, seats: number | null,
                 ...meetings: Section['meetings']): Section {
  return { term, crn, instructor, seats, meetings }
}

const demoSections: Record<string, Section[]> = {
  'CSAS 1114': [
    section(spring, '90101', hemann, 6,
      meeting(['Mon', 'Wed'], '10:00–10:50 AM', 'Room 204'), meeting(['Fri'], '10:00–10:50 AM', 'Lab 3')),
    section(spring, '90102', kenneth, 0, meeting(['Tue', 'Thu'], '2:00–3:15 PM', 'Room 110')),
    section(fall, '81101', hemann, 0, meeting(['Tue', 'Thu'], '11:00 AM–12:15 PM', 'Lab 1'))
  ],
  'CSAS 2126': [
    section(spring, '90201', kenneth, 8, meeting(['Tue', 'Thu'], '9:30–10:45 AM', 'Room 105')),
    section(spring, '90202', evan, 2, meeting(['Mon', 'Wed'], '1:00–2:15 PM', 'Room 204')),
    section(fall, '81205', kenneth, 5, meeting(['Mon', 'Wed'], '8:30–9:45 AM', 'Room 210'))
  ],
  'CSAS 3113': [
    section(spring, '90301', hemann, 0, meeting(['Wed'], '5:00–7:30 PM', 'Lab 3')),
    section(fall, '81301', hemann, 4, meeting(['Mon', 'Wed'], '2:00–3:15 PM', 'Lab 3'))
  ],
  'CSAS 1115': [
    section(spring, '90302', evan, 5, meeting(['Tue', 'Thu'], '11:00 AM–12:15 PM', 'Lab 1')),
    section(fall, '81302', evan, 10, meeting(['Mon', 'Wed'], '10:00–11:15 AM', 'Lab 1'))
  ],
  'CSAS 2123': [
    section(spring, '90303', albagli, 3, meeting(['Mon', 'Wed'], '11:30 AM–12:45 PM', 'Room 110')),
    section(fall, '81303', albagli, 0, meeting(['Tue', 'Thu'], '2:00–3:15 PM', 'Room 110'))
  ],
  'CSAS 2124': [
    section(spring, '90304', anand, 1, meeting(['Tue', 'Thu'], '3:30–4:45 PM', 'Lab 3'))
  ],
  'CSAS 2125': [
    section(spring, '90305', reynolds, 7, meeting(['Mon', 'Wed'], '2:30–3:45 PM', 'Lab 1')),
    section(fall, '81305', reynolds, 2, meeting(['Mon', 'Wed'], '11:30 AM–12:45 PM', 'Room 210'))
  ],
  'CSAS 3111': [
    section(spring, '90306', reynolds, 0, meeting(['Tue', 'Thu'], '9:30–10:45 AM', 'Lab 3'))
  ],
  'CSAS 4113': [
    section(fall, '81307', kahl, 7, meeting(['Mon', 'Wed'], '1:00–2:15 PM', 'Room 105'))
  ],
  'CSAS 3211': [section(spring, '90401', reynolds, null)],
  'CSAS 4115': [
    section(fall, '81344', anand, 4, meeting(['Fri'], '1:00–3:30 PM', 'Lab 5'))
  ],
  'CSAS 4117': [
    section(fall, '81345', albagli, 6, meeting(['Mon', 'Wed'], '3:30–4:45 PM', 'Room 204'))
  ],
  'CSAS 4118': [
    section(spring, '90402', albagli, 2, meeting(['Mon', 'Wed'], '3:30–4:45 PM', 'Room 204'))
  ],
  'CSAS 3010': [
    section(spring, '90403', anand, 4, meeting(['Tue', 'Thu'], '11:00 AM–12:15 PM', 'Room 210'))
  ],
  'MATH 1611': [
    section(spring, '90501', kahl, 11, meeting(['Mon', 'Wed'], '3:30–4:45 PM', 'Room 215')),
    section(fall, '81501', kahl, 5, meeting(['Mon', 'Wed'], '3:30–4:45 PM', 'Room 215'))
  ],
  'MATH 1501': [
    section(spring, '90502', minimair, 9, meeting(['Mon', 'Tue', 'Wed', 'Thu'], '9:00–9:50 AM', 'Room 215')),
    section(fall, '81502', minimair, 3, meeting(['Mon', 'Tue', 'Wed', 'Thu'], '9:00–9:50 AM', 'Room 215'))
  ],
  'MATH 2814': [
    section(spring, '90503', minimair, 0, meeting(['Tue', 'Thu'], '2:00–3:15 PM', 'Room 215'))
  ],
  'DAVA 3000': [
    section(spring, '90601', minimair, 8, meeting(['Fri'], '1:00–3:30 PM', 'Lab 5'))
  ]
}

export const courses: Course[] = curriculum.map(course => ({
  ...course, sections: demoSections[course.code] ?? []
}))

const subjects: Record<string, string> = {
  CSAS: 'Computer Science', MATH: 'Mathematics', DAVA: 'Data Visualization and Analysis', PSYC: 'Psychology'
}

export function search(data: Course[], params: URLSearchParams): Course[] {
  const normalize = (value: string) => value.toLowerCase().replace(/[\s.-]+/g, '')
  const query = normalize(params.get('q') ?? '')
  const match = (text: string) => normalize(text).includes(query)
  const subject = params.get('subject')
  const credits = params.get('credits')
  const semester = params.get('term') || spring
  const day = params.get('day')
  const openOnly = params.get('open') === '1'
  const results: Course[] = []

  for (const course of data) {
    const prefix = course.code.split(' ')[0]
    if (subject && prefix !== subject) continue
    if (credits && course.credits !== Number(credits)) continue
    const department = subjects[prefix] ?? ''
    const courseMatches = [course.code, course.title, course.description, department].some(match)
    const sections = course.sections.filter(section =>
      section.term === semester &&
      (!openOnly || (section.seats ?? 0) > 0) &&
      (!day || section.meetings.some(meeting => meeting.days.includes(day))) &&
      (courseMatches || match(section.instructor) || match(section.crn))
    )
    // Keep unscheduled catalogue entries until the user requests a specific meeting or open seat.
    if (sections.length || (courseMatches && !openOnly && !day)) results.push({ ...course, sections })
  }
  return results
}
