import { readFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'

const examples = ['fixtures/banner-demo.json', 'fixtures/banner-shu-demo.json']

// Preview only local JSON. Keep live Banner requests out of the parser and tests.
export async function loadBanner(input = examples[0]) {
  if (!/\.json$/i.test(input) || /^(?:[a-z][\w+.-]*:\/\/|[\\/]{2})/i.test(input)) {
    throw new Error('Expected a local Banner JSON file. Run npm run scrape -- --help for usage.')
  }
  const raw = await readFile(input, 'utf8')
  let payload: unknown
  try {
    payload = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('Invalid JSON. Expected a Banner section search response.')
  }
  const sample = examples.some(example => resolve(input) === resolve(example))
  return { file: basename(input), sample, payload }
}
