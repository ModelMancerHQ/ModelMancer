-- Adds the table for the owner-approved defaults (served to READ_SECRET instead of the live pool).
-- The proposal the owner approved: its hash and pooled defaults, served to READ_SECRET (one row).
CREATE TABLE IF NOT EXISTS approved (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  hash TEXT NOT NULL,      -- SHA-256 of the approved changes
  defaults TEXT NOT NULL,  -- the pooled CommunityDefaults at approval, as JSON
  at INTEGER NOT NULL
);
