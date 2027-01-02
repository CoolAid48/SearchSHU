import assert from 'node:assert/strict'
import test from 'node:test'
import { parseAttributes, parseDetail } from '../scraper/details.js'

const panel = (label: string, html: string) => '<section aria-labelledby="' + label + '">' + html + '</section>'
const attributes = (body: string) => panel('attributes', body +
  '<span class="notvisible" id="term">209910</span>' +
  '<span class="notvisible" id="courseReferenceNumber">00123</span>' +
  '<span class="notvisible" id="courseTitle">Hidden text</span>')

test('decodes Banner HTML as text and keeps section descriptions without hidden markup', () => {
  const html = panel('courseDescription',
    '<!--comment--><p> Logic &amp;   language.</p><script>private()</script>' +
    '<div hidden>internal</div><b>Section description</b><br>Examples &lt; 10.')
  assert.equal(parseDetail(html,'courseDescription'), 'Logic & language.\nSection description\nExamples < 10.')
})

test('validates the term and CRN even for empty attributes', () => {
  const html = attributes('No Attribute information available.')
  assert.deepEqual(parseAttributes(html,'209910','00123'), [])
  assert.throws(() => parseAttributes(html,'209910','00124'), /CRN/)
  assert.throws(() => parseAttributes(html,'209920','00123'), /term/)
  assert.deepEqual(parseAttributes(attributes('Writing<br>Research &amp; practice'),'209910','00123'),
    ['Writing', 'Research & practice'])
})

test('preserves restrictions and recognizes explicit missing information', () => {
  assert.equal(parseDetail(panel('restrictions','<strong>Must be enrolled in</strong><br>Graduate<br>Doctoral'),
    'restrictions'), 'Must be enrolled in\nGraduate\nDoctoral')
  assert.equal(parseDetail(panel('restrictions','No course restriction information is available.'),'restrictions'),null)
  assert.equal(parseDetail(panel('preReqs','<h3>Prerequisites</h3>No prerequisite information available.'),'preReqs'),null)
  assert.equal(parseDetail(panel('courseDescription','No course description available.'),'courseDescription'),null)
})

test('preserves prerequisite grouping, tests, levels, scores, grades and alternative courses', () => {
  const head = ['And/Or','','Test','Score','Subject','Course Number','Level','Grade','']
  const rows = [
    ['', '(', '', '', 'DEMO - Sample', '0010', 'Undergraduate', 'D', ''],
    ['Or', '', 'Placement', '50', '', '', '', '', ')'],
    ['And', '', '', '', 'DEMO - Sample', '0020', '', 'B+', '']
  ]
  const table = '<table class="basePreqTable"><thead><tr>' +
    head.map(h => '<th>' + h + '</th>').join('') + '</tr></thead><tbody>' +
    rows.map(row => '<tr>' + row.map(v => '<td>' + v + '</td>').join('') + '</tr>').join('') +
    '</tbody></table>'
  assert.equal(parseDetail(panel('preReqs',table),'preReqs'),
    '(DEMO 0010 · Undergraduate · Grade D\nOR Placement · Score 50)\nAND DEMO 0020 · Grade B+')
  assert.throws(() => parseDetail(panel('preReqs',table.replace('Grade','Other')),'preReqs'), /table/)
})

test('keeps concurrent enrollment wording and line breaks in area requirements', () => {
  const area = '<table class="cappPreqTable"><thead><tr><th>Area Prerequisites</th></tr></thead>' +
    '<tbody><tr><td><strong><pre>Prerequisites:DEMO 1000 or higher</pre>' +
    '<pre>General Requirements: One course</pre><pre>( Course or Test: DEMO 1000' +
    ' May be taken concurrently.</pre><pre>)</pre></strong></td></tr></tbody></table>'
  assert.equal(parseDetail(panel('preReqs',area),'preReqs'),
    'DEMO 1000 or higher\nGeneral Requirements: One course\n(Course or Test: DEMO 1000 May be taken concurrently.)')
})

test('rejects missing or mismatched panels instead of treating errors as no requirements', () => {
  for (const html of ['<html>Sign in</html>',panel('preReqs','wrong'),panel('restrictions','')]) {
    assert.throws(() => parseDetail(html,'restrictions'), /panel/)
  }
})
