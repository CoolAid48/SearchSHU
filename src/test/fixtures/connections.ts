import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { Snapshot } from '../../scraper/snapshots.js'
import { createSearch } from '../../search.js'
import { openDatabase, storeImports } from '../../database/store.js'

const [, , file, action] = process.argv
const reader = openDatabase(file)
const live = createSearch(reader)
const all = new URLSearchParams()
try {
  if (action === 'import') {
    const writer = openDatabase(file)
    try {
      const data: Snapshot = JSON.parse(readFileSync(0, 'utf8'))
      assert.deepEqual(live.terms(), [])
      storeImports(writer, [data])
      assert.equal(live.terms()[0].code, data.termCode)
      assert.equal(live.search(all).length, 2)
      data.createdAt = '2026-01-02T00:00:00.000Z'
      data.courses[0].sections[0].seats = 7
      storeImports(writer, [data])
    } finally {
      writer.close()
    }
  }
  assert.equal(live.search(all)[0].sections[0].available, 7)
  assert.deepEqual(reader.pragma('integrity_check'), [{integrity_check:'ok'}])
} finally {
  reader.close()
}
