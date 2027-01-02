import { backup } from './backup.js'
import { importProgress } from './progress.js'
import { loadSnapshots } from '../scraper/snapshots.js'
import { databasePath, openDatabase, storeImports } from './store.js'

async function main(command: string) {
  if (!['setup','status','progress','backup'].includes(command)) throw new Error('Use setup, status, progress or backup.')
  const db = openDatabase()
  try {
    console.log('Database:', databasePath)
    if (command === 'progress') {
      const progress = importProgress(db)
      console.table(progress.terms)
      console.log(progress.detailed,'of',progress.sections,'sections have details.',progress.missing,'remaining.')
      return
    }
    if (command === 'setup') {
      const existing = await loadSnapshots()
      const changed = storeImports(db, existing)
      console.log('Migrated ' + changed + ' of ' + existing.length + ' subject imports. Older or equal records are skipped.')
    }
    if (command === 'backup') {
      const result = backup(db)
      console.log('Backup:', result.file, result.sections, 'sections verified')
      return
    }
    const imports = db.prepare(`
      SELECT i.term, i.term_name AS semester, i.subject, count(DISTINCT c.code) AS courses,
             count(*) AS sections, i.imported_at AS imported, i.seats_checked_at AS seats_checked
      FROM imports i JOIN courses c USING (term, subject) JOIN sections s USING (term, code)
      GROUP BY i.term, i.subject ORDER BY i.term DESC, i.subject
    `).all()
    if (imports.length) console.table(imports)
    else console.log('No sections yet. Run npm run import:banner -- <term> <subject>.')
  } finally {
    db.close()
  }
}

main(process.argv[2]).catch(error => {
  console.error('Database command failed:', error.message)
  process.exitCode = 1
})
