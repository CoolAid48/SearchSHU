import type { Connection } from './store.js'

type TermProgress = {
  term:string, semester:string, subjects:number, courses:number, sections:number, detailed:number,
  missing:number, unclassified:number, pendingSubjects:number, levelsChecked:number,
  oldestSeatCheck:string|null
}

// Count sections once even if Banner lists a CRN under two academic levels.
// A recorded [] means the attributes panel was checked and had no entries.
export function importProgress(db:Connection) {
  const terms = db.prepare(`
    WITH known AS (
      SELECT term FROM imports UNION SELECT term FROM banner_subjects
    )
    SELECT k.term, coalesce(max(i.term_name),k.term) AS semester,
      count(DISTINCT c.subject) AS subjects, count(DISTINCT c.code) AS courses,
      count(s.crn) AS sections, count(s.attributes) AS detailed,
      count(s.crn) - count(s.attributes) AS missing,
      sum(CASE WHEN s.crn IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM section_levels l WHERE l.term=s.term AND l.crn=s.crn AND l.code=s.code
      ) THEN 1 ELSE 0 END) AS unclassified,
      (SELECT count(*) FROM level_syncs ls WHERE ls.term=k.term) AS levelsChecked,
      (SELECT count(*) FROM banner_subjects b WHERE b.term=k.term AND b.checked_empty=0
       AND NOT EXISTS (SELECT 1 FROM imports done WHERE done.term=b.term AND done.subject=b.subject)
      ) AS pendingSubjects,
      min(CASE WHEN coalesce(t.view_only,0)=0 THEN i.seats_checked_at END) AS oldestSeatCheck
    FROM known k LEFT JOIN imports i ON i.term=k.term
    LEFT JOIN courses c ON c.term=i.term AND c.subject=i.subject
    LEFT JOIN sections s ON s.term=c.term AND s.code=c.code
    LEFT JOIN term_status t ON t.term=k.term
    GROUP BY k.term ORDER BY k.term DESC
  `).all() as TermProgress[]
  const sections = terms.reduce((sum,row) => sum+row.sections,0)
  const detailed = terms.reduce((sum,row) => sum+row.detailed,0)
  return {sections,detailed,missing:sections-detailed,terms}
}
