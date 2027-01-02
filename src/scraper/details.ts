import { parseFragment, type DefaultTreeAdapterTypes as DOM } from 'parse5'

export interface SectionDetails {
  description: string | null
  prerequisites: string | null
  restrictions: string | null
  attributes: string[]
}

type Panel = 'attributes' | 'courseDescription' | 'preReqs' | 'restrictions'

function attr(node: DOM.Element, key: string) {
  return node.attrs.find(a => a.name === key)?.value
}

function elements(node: DOM.ParentNode) {
  return node.childNodes.filter((n): n is DOM.Element => 'tagName' in n)
}

function panel(html: string, label: Panel) {
  const roots = elements(parseFragment(html))
  const root = roots[0]
  if (roots.length !== 1 || root.tagName !== 'section' || attr(root, 'aria-labelledby') !== label) {
    throw new Error('Unexpected Banner detail panel for ' + label)
  }
  return root
}

// Preserve Banner's row order, parentheses, tests, grade and AND/OR operators.
// These are display lines, never an eligibility decision.
function prerequisiteTable(table: DOM.Element) {
  const rows = elements(table).flatMap(group => elements(group).filter(row => row.tagName === 'tr'))
  const [head, ...body] = rows
  const headers = head && elements(head).map(cell => plain(cell).trim().toLowerCase())
  if (!headers || headers.join('|') !== 'and/or||test|score|subject|course number|level|grade|' || !body.length) {
    throw new Error('Unexpected Banner prerequisite table.')
  }
  return body.map(row => {
    const cells = elements(row).map(cell => plain(cell).trim())
    const [op, left, test, score, subject, number, level, grade, right] = cells
    if (cells.length !== headers.length || (!test && !subject && !number)) {
      throw new Error('Unexpected Banner prerequisite row.')
    }
    const course = [subject.split(' - ')[0], number].filter(Boolean).join(' ')
    const requirement = [test, score && 'Score ' + score, course, level, grade && 'Grade ' + grade]
      .filter(Boolean).join(' · ')
    return (op ? op.toUpperCase() + ' ' : '') + left + requirement + right
  }).join('\n')
}

function plain(node: DOM.ChildNode): string {
  if (node.nodeName === '#text' && 'value' in node) return node.value.replace(/\s+/g, ' ')
  if (!('tagName' in node)) return ''
  const tag = node.tagName
  const classes = (attr(node,'class') ?? '').split(/\s+/)
  if (classes.includes('notvisible') || attr(node, 'hidden') !== undefined || attr(node,'aria-hidden') === 'true'
      || ['script','style','template','noscript','form'].includes(tag)) return ''
  if (tag === 'br') return '\n'
  if (tag === 'table' && classes.includes('basePreqTable')) return '\n' + prerequisiteTable(node) + '\n'
  const text = node.childNodes.map(plain).join('')
  if (tag === 'h3' && /^(?:\w+ )?prerequisites$/i.test(text.trim())) return ''
  if (tag === 'td' || tag === 'th') return text + ' '
  if (['p','pre','div','h3','h4','li','tr'].includes(tag)) return '\n' + text + '\n'
  return text
}

function content(root: DOM.Element) {
  const lines = plain(root).split('\n').map(line => line.replace(/\s+/g,' ').trim()).filter(Boolean)
  if (!lines.length) throw new Error('Empty Banner detail panel for ' + attr(root, 'aria-labelledby'))
  const empty = /^no (?:course |section )?(?:attribute|description|prerequisite|restriction)s?(?: information)? (?:is )?available\.?$/i
  return lines.filter(line => !empty.test(line)).join('\n') || null
}

export function parseAttributes(html: string, term: string, crn: string) {
  const root = panel(html, 'attributes')
  const metadata = (key: string) => elements(root).find(node => attr(node, 'id') === key)
    ?.childNodes.map(plain).join('').trim()
  if (metadata('term') !== term || metadata('courseReferenceNumber') !== crn) {
    throw new Error('Banner detail term or CRN does not match the search result.')
  }
  return content(root)?.split('\n') ?? []
}

// Area rules use free text instead of the course/grade columns. Keep the wording.
export function formatAreaRules(text: string) {
  return text.replace(/^Area Prerequisites\s+Prerequisites:\s*/gim, '')
    .replace(/\s+General Requirements:/gi, '\nGeneral Requirements:')
    .replace(/\s+\(\s*Course or Test:/gi, '\n(Course or Test:')
    .replace(/\s+\)/g, ')')
}

export function parseDetail(html: string, label: Exclude<Panel, 'attributes'>) {
  const text = content(panel(html, label))
  return label === 'preReqs' && text?.includes('Area Prerequisites') ? formatAreaRules(text) : text
}

// Scope a small cache to a single subject search. Each CRN must still return
// its own successful response. Even a single character difference is a miss.
export function detailCache() {
  type Label=Exclude<Panel,'attributes'>
  const entries=new Map<string,{html:string, value:string|null}>()
  let hits=0
  return {
    get hits() { return hits },
    read(term:string, code:string, label:Label, html:string) {
      const key=JSON.stringify([term,code,label])
      const previous=entries.get(key)
      if (previous && previous.html===html) {
        hits++
        return previous.value
      }
      const value=parseDetail(html,label)
      if (html.length<=65536) {
        if (entries.size>=128 && !entries.has(key)) entries.delete(entries.keys().next().value!)
        entries.set(key,{html,value})
      }
      return value
    }
  }
}
