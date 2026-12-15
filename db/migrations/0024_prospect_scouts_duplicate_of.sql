-- 0024 — prospect_scouts.duplicate_of_scout_id
--
-- Stage 2 routinely finds that two scout rows resolve to the same inbox: two
-- tracks of one programme, or two programmes sharing one coordinator. Both rows
-- keep a full draft — the second is a reserve angle for a follow-up — but only
-- one may actually be sent.
--
-- scripts/research-write.mjs has always validated and printed that fact. It had
-- nowhere to store it, so the update dropped it and the only surviving warning
-- was prose inside report_md. On 2026-08-26 that left twelve rows across five
-- shared inboxes looking independently approvable in /owner, five of them
-- resolving to a single NTNU programme leader.
--
-- Nullable, because most rows are not duplicates and every row written before
-- this column existed stays valid with it unset. Additive and idempotent, so
-- re-running is a no-op and no maintenance window is needed.
--
-- The applied migration is scripts/migrations/0021-prospect-scouts-duplicate-of.js;
-- this file keeps the drizzle-kit history in step with it.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'prospect_scouts' AND column_name = 'duplicate_of_scout_id'
  ) THEN
    ALTER TABLE prospect_scouts ADD COLUMN duplicate_of_scout_id integer;
  END IF;
END $$;

-- Partial: duplicates are the rare case, and the only query that matters is
-- "which rows must I not send".
CREATE INDEX IF NOT EXISTS prospect_scouts_duplicate_of_idx
  ON prospect_scouts (duplicate_of_scout_id)
  WHERE duplicate_of_scout_id IS NOT NULL;
