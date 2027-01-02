import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseBanner } from './banner.js'
import { loadBanner } from './source.js'

async function main(args: string[]) {
  if (args.length > 1 || args[0] === '--help') {
    console.log('Usage: npm run scrape -- [path/to/banner.json] (defaults to simulated data)')
    if (args.length > 1) process.exitCode = 1
    return
  }

  const { file: source, sample, payload } = await loadBanner(args[0])
  const result = parseBanner(payload)
  const createdAt = new Date().toISOString()
  const kind = sample ? 'simulated' : 'local-unverified'
  const snapshot = { version: 1, source, kind, createdAt, ...result }
  const file = join('imports', 'banner-' + kind + '-' + createdAt.replace(/[:.]/g, '-') + '.json')
  await mkdir('imports', {recursive:true})
  await writeFile(file, JSON.stringify(snapshot, null, 2) + '\n', {flag:'wx'})
  console.log(`Banner preview (${kind}) from ${source}`)
  console.log(`Term ${result.termCode}: ${result.courses.length} course codes, ${result.sectionCount} sections.`)
  console.log(`Saved preview to ${file}. The website is unchanged.`)
}

main(process.argv.slice(2)).catch(error => {
  console.error('Scrape failed:', error instanceof Error ? error.message : error)
  process.exitCode = 1
})
