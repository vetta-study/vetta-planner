-- 0018: plans.ics_token — stable per-plan token for the ICS calendar-subscribe feed.
-- Idempotent: guarded with a DO block so re-running is safe.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'plans' AND column_name = 'ics_token'
  ) THEN
    ALTER TABLE plans ADD COLUMN ics_token varchar(64);
  END IF;
END $$;

-- Postgres treats NULLs as distinct in unique indexes, so plans without a
-- token yet don't collide with each other.
CREATE UNIQUE INDEX IF NOT EXISTS plans_ics_token_idx
  ON plans (ics_token);
