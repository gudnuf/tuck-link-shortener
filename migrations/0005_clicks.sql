-- Coarse click details, one counter per link, UTC hour and visitor class
-- (docs/clicks/PLAN.md). No IP, User-Agent, full referrer, city, region, ASN
-- or coordinates: the key holds only these classes, so rows stay bounded.
CREATE TABLE visits (
  code          TEXT NOT NULL,     -- links.code
  hour          TEXT NOT NULL,     -- UTC, truncated: 2026-12-18T14
  country       TEXT NOT NULL,     -- ISO 3166-1 alpha-2, '' when unknown
  device        TEXT NOT NULL,     -- mobile | tablet | desktop
  browser       TEXT NOT NULL,     -- chrome | safari | firefox | edge | samsung | opera | other
  bot           INTEGER NOT NULL,  -- 1 when the visitor looks automated
  referrer_host TEXT NOT NULL,     -- host only, '' for none
  count         INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (code, hour, country, device, browser, bot, referrer_host)
) WITHOUT ROWID;
