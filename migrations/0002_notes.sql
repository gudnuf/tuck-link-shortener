-- Password-protected markdown notes (docs/notes/PLAN.md). Notes share the links'
-- code namespace through the two triggers below.
CREATE TABLE notes (
  id           INTEGER PRIMARY KEY,
  code         TEXT NOT NULL UNIQUE,
  body         TEXT NOT NULL,              -- markdown source, rendered on each unlock
  salt         TEXT NOT NULL,              -- 16 random bytes, hex
  hash         TEXT NOT NULL,              -- PBKDF2-HMAC-SHA256, 32 bytes, hex
  iterations   INTEGER NOT NULL,           -- per row, so the cost can rise later
  views        INTEGER NOT NULL DEFAULT 0,
  failures     INTEGER NOT NULL DEFAULT 0, -- wrong passwords since the last unlock or lock
  locked_until INTEGER NOT NULL DEFAULT 0, -- unix seconds
  is_alias     INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- RAISE(IGNORE) skips the row, so INSERT ... ON CONFLICT DO NOTHING RETURNING
-- returns nothing, exactly as for a code taken in the same table.
CREATE TRIGGER links_code_free BEFORE INSERT ON links
WHEN EXISTS (SELECT 1 FROM notes WHERE code = NEW.code)
BEGIN SELECT RAISE(IGNORE); END;

CREATE TRIGGER notes_code_free BEFORE INSERT ON notes
WHEN EXISTS (SELECT 1 FROM links WHERE code = NEW.code)
BEGIN SELECT RAISE(IGNORE); END;
