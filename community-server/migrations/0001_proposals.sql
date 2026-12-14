-- Adds the proposals table to a database created before the weekly proposal email.
CREATE TABLE IF NOT EXISTS proposals (
  hash TEXT PRIMARY KEY,   -- SHA-256 of the changes (category, from, to)
  created INTEGER NOT NULL
);
