-- Private operational metadata only. Eight UTC days for each cron and one
-- latest queue canary. Never store connection, source, account or import IDs.
CREATE TABLE preview_job_receipts (
  slot INTEGER PRIMARY KEY CHECK (slot BETWEEN 0 AND 16),
  due_at TEXT NOT NULL,
  invoked_at TEXT NOT NULL,
  finished_at TEXT,
  git_sha TEXT NOT NULL CHECK (length(git_sha) = 40 AND git_sha NOT GLOB '*[^0-9a-f]*'),
  duplicate INTEGER NOT NULL DEFAULT 0 CHECK (duplicate IN (0,1)),
  price TEXT CHECK (price IN ('current','updated','partial','blocked','disabled','failed')),
  plaid INTEGER CHECK (plaid BETWEEN -2 AND 100),
  watch INTEGER CHECK (watch BETWEEN -1 AND 30),
  -- Opaque queue UUIDs only. The fixed manifest admits at most 100 results.
  deliveries TEXT NOT NULL DEFAULT '{}' CHECK (
    length(deliveries) <= 24576 AND json_valid(deliveries) AND json_type(deliveries) = 'object'
  )
) STRICT;
