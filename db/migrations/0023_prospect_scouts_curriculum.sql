-- 0023: prospect_scouts.faculty / credit_system / total_credits /
-- elective_credits / elective_share / constraint_complexity / buyer_hint
-- — supports the stage-1 split into an Institution Scout (breadth, org
-- granularity) and a Track Miner (depth, faculty -> programme -> track), see
-- .claude/agents/prospect-institution-scout.md and prospect-track-miner.md.
--
-- Until now the only curriculum evidence on a spotted track was the free-text
-- elective_rationale plus a low|medium|high confidence. That is enough to
-- decide "worth researching" and not enough to write a cold-email HOOK, so
-- stage 2 re-derived the same curriculum facts with its own search budget —
-- budget it needed for finding a contact. These columns let the Miner hand the
-- numbers forward once.
--
-- faculty: the faculty/school the track sits under. The product's own course
--   model has no faculty concept (see scripts/catalogues/SCHEMA.md), but staff
--   directories are organised by faculty, so this is what points find_contact
--   at the right page.
-- credit_system: ECTS | CATS | us_semester_hours | au_units | other. Free text,
--   not an enum, for the same reason institution_type is — the ICP is every
--   educational system and an enum would need constant widening. Without it a
--   US "12 credits" silently compares against a Dutch "12 ECTS".
-- total_credits / elective_credits: raw native values, kept so an email can
--   quote the programme's own numbers in the programme's own unit.
-- elective_share: (elective + free choice) / total, 0..1. The cross-system
--   comparable. Enforced 0..1 by scripts/scouts-write.mjs, not by a check
--   constraint, so a bad row is rejected with a readable reason rather than a
--   Postgres error.
-- constraint_complexity: low | medium | high. The signal that actually predicts
--   fit — a track with 60% electives and no rules is a student picking freely
--   and feeling no pain; 40% electives with interacting prerequisite chains,
--   block minimums and cross-faculty caps is planning hell, and that is the
--   buyer.
-- buyer_hint: coordinator | advisor | central_it. Which of the three buyer
--   personas the mined evidence points at; drives find_contact's roleHint
--   instead of its "programme coordinator or track lead" default.
--
-- Additive only — safe to run without a maintenance window. Idempotent:
-- guarded with a DO block + IF NOT EXISTS so re-running is a no-op.
--
-- Down-step (scripts/migrations/0020-prospect-scouts-curriculum.js --down)
-- drops these seven columns; nothing else reads them, so it is safe with no
-- reader impact. Production spot_track (api/_lib/prospectScoutTools.js) never
-- writes them and does not need to — every column is nullable.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'prospect_scouts' AND column_name = 'faculty'
  ) THEN
    ALTER TABLE prospect_scouts ADD COLUMN faculty varchar(255);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'prospect_scouts' AND column_name = 'credit_system'
  ) THEN
    ALTER TABLE prospect_scouts ADD COLUMN credit_system varchar(32);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'prospect_scouts' AND column_name = 'total_credits'
  ) THEN
    ALTER TABLE prospect_scouts ADD COLUMN total_credits real;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'prospect_scouts' AND column_name = 'elective_credits'
  ) THEN
    ALTER TABLE prospect_scouts ADD COLUMN elective_credits real;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'prospect_scouts' AND column_name = 'elective_share'
  ) THEN
    ALTER TABLE prospect_scouts ADD COLUMN elective_share real;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'prospect_scouts' AND column_name = 'constraint_complexity'
  ) THEN
    ALTER TABLE prospect_scouts ADD COLUMN constraint_complexity varchar(16);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'prospect_scouts' AND column_name = 'buyer_hint'
  ) THEN
    ALTER TABLE prospect_scouts ADD COLUMN buyer_hint varchar(32);
  END IF;
END $$;

-- Partial index: the Miner's own dedupe/reporting queries filter on "tracks
-- that actually carry mined numbers", which is a small slice of the table.
CREATE INDEX IF NOT EXISTS prospect_scouts_mined_idx
  ON prospect_scouts (elective_share)
  WHERE elective_share IS NOT NULL;
