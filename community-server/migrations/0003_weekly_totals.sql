-- Adds the weekly totals kept for research: one row per ISO week, written by the weekly job from
-- the raw contributions that week still has, and never deleted (raw rows go after 26 weeks).
-- body: WeeklyTotals as JSON (community-server/weekly.ts): sums per cell, cells of 10+ installs only.
CREATE TABLE IF NOT EXISTS weekly_totals (
  week TEXT PRIMARY KEY,   -- ISO week, e.g. 2026-W51
  body TEXT NOT NULL,
  updated INTEGER NOT NULL
);
