CREATE TABLE links (
  id         INTEGER PRIMARY KEY,
  code       TEXT NOT NULL UNIQUE,          -- random codes and aliases share one namespace
  url        TEXT NOT NULL,                 -- normalized, emitted verbatim as Location
  clicks     INTEGER NOT NULL DEFAULT 0,
  is_alias   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
