import { mkdirSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'libsql'
import { backupDir } from '../config.js'
import type { Connection } from './store.js'

export function verifyBackup(file:string) {
  const copy = new Database(file,{readonly:true})
  try {
    const check = copy.prepare('PRAGMA integrity_check').get() as {integrity_check:string}
    if (check.integrity_check!=='ok' || copy.prepare('PRAGMA foreign_key_check').get()) throw new Error('Invalid backup')
    return (copy.prepare('SELECT count(*) AS n FROM sections').get() as {n:number}).n
  } finally { copy.close() }
}

export function backup(db:Connection, automatic=false, dir=backupDir) {
  mkdirSync(dir,{recursive:true})
  const name = (automatic ? 'auto-' : 'searchshu-') + new Date().toISOString().replace(/[:.]/g,'-') + '.sqlite'
  const file = join(dir,name)
  db.prepare('VACUUM INTO ?').run(file)
  const sections = verifyBackup(file)
  if (automatic) {
    const copies = readdirSync(dir).filter(f=>/^auto-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z\.sqlite$/.test(f)).sort()
    for (const old of copies.slice(0,-7)) unlinkSync(join(dir,old))
  }
  return {file,sections}
}
