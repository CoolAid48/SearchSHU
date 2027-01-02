import { faculty } from './profiles.js'

export function instructorList(names:string[]) {
  const list = document.createElement('div')
  list.className = 'instructors'
  for (const raw of names.length ? names : ['Instructor TBA']) {
    const name = raw.trim()
    const person = document.createElement('div')
    const title = document.createElement('strong')
    title.textContent = name || 'Instructor TBA'
    person.append(title)
    list.append(person)
    const profile = faculty.get(name)
    if (!profile) continue
    const link = document.createElement('a')
    link.href = profile
    link.textContent = 'SHU profile'
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.setAttribute('aria-label','SHU profile for ' + name + ' (opens in a new tab)')
    person.append(link)
  }
  return list
}
