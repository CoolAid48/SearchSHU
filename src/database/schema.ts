import type { Connection } from './store.js'
import { searchText } from '../text.js'

// Each migration runs once. Append future changes so existing files can be upgraded in place.
export const migrations = [`
  CREATE TABLE imports (
    term TEXT NOT NULL, subject TEXT NOT NULL, term_name TEXT, subject_name TEXT NOT NULL,
    imported_at TEXT NOT NULL,
    PRIMARY KEY (term, subject)
  ) STRICT;

  CREATE TABLE courses (
    term TEXT NOT NULL, subject TEXT NOT NULL, code TEXT NOT NULL,
    PRIMARY KEY (term, code),
    FOREIGN KEY (term, subject) REFERENCES imports ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX courses_by_subject ON courses(term, subject);

  CREATE TABLE sections (
    term TEXT NOT NULL, crn TEXT NOT NULL, code TEXT NOT NULL,
    position INTEGER NOT NULL, section TEXT, title TEXT NOT NULL,
    credits REAL, credit_low REAL, credit_high REAL, campus TEXT, format TEXT,
    is_open INTEGER CHECK (is_open IN (0,1)), seats INTEGER, capacity INTEGER,
    waitlist_seats INTEGER, cross_list_seats INTEGER,
    available INTEGER GENERATED ALWAYS AS (
      CASE WHEN is_open = 0 OR cross_list_seats <= 0 THEN 0
           WHEN seats IS NULL THEN NULL
           ELSE max(0, min(seats, coalesce(cross_list_seats, seats))) END
    ) VIRTUAL,
    description TEXT, prerequisites TEXT, restrictions TEXT,
    attributes TEXT CHECK (attributes IS NULL OR json_type(attributes) = 'array'),
    search_text TEXT NOT NULL,
    PRIMARY KEY (term, crn),
    FOREIGN KEY (term, code) REFERENCES courses ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX sections_by_course ON sections(term, code, position);
  CREATE INDEX sections_by_credits ON sections(term, credits);

  CREATE TABLE section_instructors (
    term TEXT NOT NULL, crn TEXT NOT NULL, position INTEGER NOT NULL, name TEXT NOT NULL,
    PRIMARY KEY (term, crn, position),
    FOREIGN KEY (term, crn) REFERENCES sections ON DELETE CASCADE
  ) STRICT;

  CREATE TABLE meetings (
    term TEXT NOT NULL, crn TEXT NOT NULL, position INTEGER NOT NULL,
    days TEXT NOT NULL CHECK (json_type(days) = 'array'),
    start_time TEXT, end_time TEXT, building TEXT, room TEXT,
    instructors TEXT NOT NULL CHECK (json_type(instructors) = 'array'),
    PRIMARY KEY (term, crn, position),
    FOREIGN KEY (term, crn) REFERENCES sections ON DELETE CASCADE
  ) STRICT;
`, `
  -- Banner's term picker can mark a semester view-only even with positive seat counts.
  CREATE TABLE term_status (
    term TEXT PRIMARY KEY, label TEXT NOT NULL, view_only INTEGER NOT NULL CHECK (view_only IN (0,1))
  ) STRICT;
`, `
  ALTER TABLE imports ADD COLUMN seats_checked_at TEXT;
  UPDATE imports SET seats_checked_at = imported_at;

  -- Full imports replace section rows, so history deliberately survives their deletion.
  CREATE TABLE seat_history (
    term TEXT NOT NULL, crn TEXT NOT NULL, code TEXT NOT NULL, observed_at TEXT NOT NULL,
    available INTEGER, capacity INTEGER, waitlist_seats INTEGER,
    PRIMARY KEY (term, crn, code, observed_at)
  ) STRICT;
  INSERT INTO seat_history
    SELECT s.term, s.crn, s.code, i.imported_at, s.available, s.capacity, s.waitlist_seats
    FROM sections s JOIN courses c USING (term, code) JOIN imports i USING (term, subject);
`, `
  CREATE TABLE banner_subjects (
    term TEXT NOT NULL, subject TEXT NOT NULL, name TEXT NOT NULL,
    checked_empty INTEGER NOT NULL DEFAULT 0 CHECK (checked_empty IN (0,1)),
    PRIMARY KEY (term, subject)
  ) STRICT;
`, (db: Connection) => {
  // Rebuild the search index for older imports without touching original Banner fields or history.
  const rows = db.prepare(`
    SELECT s.term, s.crn, s.code, i.subject_name AS subject, s.title,
      (SELECT json_group_array(f.name) FROM section_instructors f
       WHERE f.term = s.term AND f.crn = s.crn) AS names
    FROM sections s JOIN courses c USING (term, code) JOIN imports i USING (term, subject)
  `).all() as {term:string, crn:string, code:string, subject:string, title:string, names:string}[]
  const update = db.prepare('UPDATE sections SET search_text = ? WHERE term = ? AND crn = ?')
  for (const row of rows) {
    update.run(searchText(row.code, row.subject, row.title, row.crn, JSON.parse(row.names)), row.term, row.crn)
  }
}, `
  -- The level picker is a separate Banner result set. Keep it across subject replacements.
  CREATE TABLE undergraduate_sections (
    term TEXT NOT NULL, crn TEXT NOT NULL, code TEXT NOT NULL,
    PRIMARY KEY (term, crn)
  ) STRICT;
`, `
  -- A section may be listed at more than one level. Preserve the earlier
  -- undergraduate results and record completed searches even for zero matches.
  CREATE TABLE level_syncs (
    term TEXT NOT NULL, level TEXT NOT NULL, total INTEGER NOT NULL CHECK (total >= 0),
    PRIMARY KEY (term, level)
  ) STRICT;
  CREATE TABLE section_levels (
    term TEXT NOT NULL, crn TEXT NOT NULL, code TEXT NOT NULL, level TEXT NOT NULL,
    PRIMARY KEY (term, crn, level),
    FOREIGN KEY (term, level) REFERENCES level_syncs ON DELETE CASCADE
  ) STRICT;
  INSERT INTO level_syncs SELECT term, 'undergraduate', count(*) FROM undergraduate_sections GROUP BY term;
  INSERT INTO section_levels SELECT term, crn, code, 'undergraduate' FROM undergraduate_sections;
  DROP TABLE undergraduate_sections;
`, `
  CREATE TABLE maintenance (
    id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT, heartbeat INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(state))
  ) STRICT;
  INSERT INTO maintenance(id) VALUES(1);
`]
