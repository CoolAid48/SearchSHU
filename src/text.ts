import { decodeHTMLStrict } from 'entities'

// Banner sometimes encodes a value twice. Keep the result as plain text.
export function bannerText(value: string) {
  for (let i = 0; i < 3 && value.includes('&'); i++) {
    const decoded = decodeHTMLStrict(value.replace(/\\(?=&(?:#\d+|#x[\da-f]+|[a-z]+);)/gi, ''))
    if (decoded === value) break
    value = decoded
  }
  return value.replace(/\u00a0/g, ' ')
}

export function instructorName(raw: string) {
  const name = bannerText(raw)
  const [last, first, ...suffix] = name.split(',').map(part => part.trim())
  if (!first || !last || /^(?:Jr\.?|Sr\.?|II|III|IV)$/i.test(first)) return name
  return [first, last, ...suffix].filter(Boolean).join(' ')
}

export function normalize(value: string) {
  return bannerText(value).toLowerCase().replace(/[\s.,'’‘‐‑–—-]+/g, '')
}

export function searchText(code:string, subject:string, title:string, crn:string, instructors:string[]) {
  return [code, subject, title, crn, ...instructors, ...instructors.map(instructorName)].map(normalize).join('\n')
}
