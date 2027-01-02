import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { backup } from '../../database/backup.js'
import { restore } from '../../database/restore.js'
import { claim, workerStatus } from '../../database/maintenance.js'
import { openDatabase, storeImports } from '../../database/store.js'
import { createSearch } from '../../search.js'

const dir=process.argv[2]
const db=openDatabase(join(dir,'source.sqlite'))
try {
  storeImports(db,[JSON.parse(readFileSync(0,'utf8'))])
  const worker=claim(db)
  worker.beat()
  const saved=backup(db,true,dir)
  const target=join(dir,'restored.sqlite')
  assert.equal(restore(saved.file,target),3)
  assert.throws(()=>restore(saved.file,target),/empty destination/)
  const copy=openDatabase(target)
  try {
    assert.equal(workerStatus(copy).running,false)
    assert.equal(workerStatus(db).running,true)
    assert.deepEqual(createSearch(copy).search(new URLSearchParams()),createSearch(db).search(new URLSearchParams()))
  } finally { copy.close() }
} finally { db.close() }
