import test from 'node:test'
import assert from 'node:assert/strict'
import { courses, search } from './catalog.js'

const find = (query: string) => search(courses, new URLSearchParams(query))

test('course codes allow spaces, hyphens and mixed case', () => {
  assert.equal(find('q=CsAs-1200')[0].sections.length, 2)
})
test('a catalogue entry can have no sections', () => {
  assert.equal(find('q=database')[0].sections.length, 0)
  assert.equal(find('q=database&open=1').length, 0)
})
test('availability and instructor must match the same section', () => {
  assert.deepEqual(find('q=Chen&open=1').map(c => c.code), ['CSAS 2210'])
  assert.equal(find('q=90102&open=1').length, 0)
  assert.equal(find('q=90102')[0].sections.length, 1)
})
test('unknown capacity is not advertised as open', () => {
  assert.equal(find('q=networks&open=1').length, 0)
  assert.equal(find('q=networks')[0].sections[0].seats, null)
})
test('subject filtering leaves the source untouched', () => {
  assert.equal(find('subject=MATH&open=1').length, 1)
  assert.equal(find('')[0].sections.length, 2)
})


test('term selection scopes sections and CRN searches', () => {
  assert.equal(find('q=81101').length, 0)
  assert.equal(find('q=81101&term=Fall+2026')[0].sections[0].term, 'Fall 2026')
  assert.equal(find('q=database&term=Fall+2026')[0].sections.length, 1)
})
test('meeting filters include labs and apply to the same section as the seat filter', () => {
  assert.equal(find('day=Fri&open=1')[0].sections[0].crn, '90101')
  assert.equal(find('day=Tue&open=1&q=CSAS1200').length, 0)
})
test('subject names and credits combine', () => {
  assert.deepEqual(find('q=computer+science&credits=4').map(c => c.code), ['CSAS 1200'])
})
