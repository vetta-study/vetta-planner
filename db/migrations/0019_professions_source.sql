-- 0019: professions.source / professions.source_urls — distinguishes the
-- hand-curated seed catalogue (src/data/professions.js) from entries
-- generated on demand for a student's off-list career ambition. source_urls
-- records the actual grounding citation URLs Gemini returned, so an
-- 'ai_grounded' row is auditable back to what it read.
-- Idempotent: guarded with a DO block so re-running is safe.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'professions' AND column_name = 'source'
  ) THEN
    ALTER TABLE professions ADD COLUMN source varchar(16) NOT NULL DEFAULT 'seed';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'professions' AND column_name = 'source_urls'
  ) THEN
    ALTER TABLE professions ADD COLUMN source_urls jsonb;
  END IF;
END $$;
