-- Adds where a contribution comes from: 'live' (this week's tasks) or 'history' (one past week,
-- sent once, kept apart). The primary key becomes (install, week, source), which SQLite only allows
-- by rebuilding the table. Every row is kept, as 'live'. Apply before deploying the worker that
-- writes the column.
CREATE TABLE contributions_new (
  install TEXT NOT NULL,
  week TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'live',
  body TEXT NOT NULL,
  received INTEGER NOT NULL,
  PRIMARY KEY (install, week, source)
);
INSERT INTO contributions_new (install, week, source, body, received) SELECT install, week, 'live', body, received FROM contributions;
DROP TABLE contributions;
ALTER TABLE contributions_new RENAME TO contributions;
CREATE INDEX IF NOT EXISTS contributions_received ON contributions (received);
