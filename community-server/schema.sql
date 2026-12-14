-- ModelMancer community service (Cloudflare D1 / SQLite).
CREATE TABLE IF NOT EXISTS contributions (
  install TEXT NOT NULL,   -- random UUID chosen by the install, rotatable with /mancer share reset
  week TEXT NOT NULL,      -- ISO week, e.g. 2026-W50
  source TEXT NOT NULL DEFAULT 'live',  -- 'live', or 'history' (one past week, sent once; kept apart)
  body TEXT NOT NULL,      -- the validated contribution, as sent
  received INTEGER NOT NULL,
  PRIMARY KEY (install, week, source)
);
CREATE INDEX IF NOT EXISTS contributions_received ON contributions (received);

-- Proposals already emailed to the owner: a hash of the suggested changes, nothing else.
CREATE TABLE IF NOT EXISTS proposals (
  hash TEXT PRIMARY KEY,   -- SHA-256 of the changes (category, from, to)
  created INTEGER NOT NULL
);

-- The proposal the owner approved: its hash and pooled defaults, served to READ_SECRET (one row).
CREATE TABLE IF NOT EXISTS approved (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  hash TEXT NOT NULL,      -- SHA-256 of the approved changes
  defaults TEXT NOT NULL,  -- the pooled CommunityDefaults at approval, as JSON
  at INTEGER NOT NULL
);

-- The weekly totals kept for research (never deleted): one row per ISO week, written by the weekly
-- job: sums per cell, cells of 10+ installs only (community-server/weekly.ts).
CREATE TABLE IF NOT EXISTS weekly_totals (
  week TEXT PRIMARY KEY,   -- ISO week, e.g. 2026-W51
  body TEXT NOT NULL,      -- WeeklyTotals as JSON
  updated INTEGER NOT NULL
);
