-- Migration 0014: link galleries
--
-- Two NEW tables, one with an index; no existing table, column, index or row is
-- touched, and it switches nothing on.
--
--   gallery_links     one row per link that has been on, or taken off, the
--                     gallery page of its domain. The page starts from this
--                     table, so a removed link is gone at the next page load.
--                     `listed` 0 is a tombstone with its texts cleared: it
--                     keeps the `version` of the removal, so an older copy of
--                     the route does not put the link back. The routes in KV
--                     stay the record of truth; a half-hourly job compares.
--                     `waiting` 1 is a marked link the full page has no room
--                     for yet; it is not listed.
--                     Holds public text only: never a target.
--                     Its index gives a page its listed rows in order, without
--                     reading the rows of links taken off.
--   gallery_settings  the per-domain switches. NO ROW MEANS EVERYTHING OFF.
--
-- Apply it before the Worker that uses it. A Worker that runs first serves no
-- gallery and logs one line when a link marked for one is saved; nothing
-- breaks, and an older Worker ignores the tables. Additive only, idempotent
-- (IF NOT EXISTS on all three), no data statement.

CREATE TABLE IF NOT EXISTS gallery_links (
  domain TEXT NOT NULL,
  path TEXT NOT NULL,
  listed INTEGER NOT NULL DEFAULT 0 CHECK (listed IN (0, 1)),
  waiting INTEGER NOT NULL DEFAULT 0 CHECK (waiting IN (0, 1)),
  title TEXT NOT NULL DEFAULT '',
  description TEXT,
  link_group TEXT NOT NULL DEFAULT 'other',
  kind TEXT NOT NULL DEFAULT 'page',
  featured INTEGER NOT NULL DEFAULT 0 CHECK (featured IN (0, 1)),
  version INTEGER NOT NULL,
  PRIMARY KEY (domain, path)
);

CREATE INDEX IF NOT EXISTS idx_gallery_links_listed ON gallery_links(domain, listed, featured DESC, path);

CREATE TABLE IF NOT EXISTS gallery_settings (
  domain TEXT NOT NULL PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  indexable INTEGER NOT NULL DEFAULT 0 CHECK (indexable IN (0, 1)),
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);
