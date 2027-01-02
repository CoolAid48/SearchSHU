import { chmodSync, constants, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { verifyBackup } from './backup.js'
import { databasePath, openDatabase } from './store.js'

export function restore(source:string, target=databasePath) {
  if (!source) throw new Error('Pass a standalone backup file.')
  if (['','-wal','-shm','-journal'].some(s=>existsSync(target+s))) {
    throw new Error('Restore requires an empty destination. Existing database files were left alone.')
  }
  const count = verifyBackup(source)
  mkdirSync(dirname(target),{recursive:true})
  copyFileSync(source,target,constants.COPYFILE_EXCL)
  chmodSync(target,0o600)
  const db = openDatabase(target)
  try {
    // Runtime ownership and backup timestamps belong to the original installation.
    db.exec("UPDATE maintenance SET owner=NULL,heartbeat=0,state='{}' WHERE id=1")
  } finally { db.close() }
  if (verifyBackup(target)!==count) throw new Error('Restored section count mismatch.')
  return count
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  console.log('Restored '+restore(process.argv[2])+' sections.')
}
