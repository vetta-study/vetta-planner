-- 0020: bilingual EN/DE toggle (docs plan "Bilingual EN/DE Toggle — TUM
-- Tenant", Phase 1) — nullable `i18n jsonb` column on courses, tracks,
-- profiles, professions. Shape: {"de": {"name": "...", "desc": "...", ...}},
-- resolved client-side by src/lib/i18n.js's localizeEntity() with per-field
-- EN fallback. No new table, no join changes.
--
-- TUM-only in effect: only TUM rows ever get a non-NULL value (backfilled by
-- scripts/migrations/0005-tum-de-backfill.js from scripts/catalogues/
-- tum.json's `i18n` fields). Every other tenant's rows (tudelft included)
-- stay NULL — api/courses.js strips a null `i18n` from the response, so
-- non-TUM catalogue payloads are byte-identical to before this migration.
--
-- Idempotent: guarded with a DO block so re-running is safe.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'courses' AND column_name = 'i18n'
  ) THEN
    ALTER TABLE courses ADD COLUMN i18n jsonb;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'tracks' AND column_name = 'i18n'
  ) THEN
    ALTER TABLE tracks ADD COLUMN i18n jsonb;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'profiles' AND column_name = 'i18n'
  ) THEN
    ALTER TABLE profiles ADD COLUMN i18n jsonb;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'professions' AND column_name = 'i18n'
  ) THEN
    ALTER TABLE professions ADD COLUMN i18n jsonb;
  END IF;
END $$;
