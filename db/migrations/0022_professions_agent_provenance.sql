-- 0022: professions.skills_meta / esco_uri / postings_count / postings_checked_at
-- — supports the profession-lookup agent (api/_lib/professionAgent.js), which
-- replaces the single-shot LinkedIn-flavoured Gemini call with a tool-calling
-- agent over ESCO (EU occupation/skill taxonomy) + Arbeitsagentur Jobsuche
-- (German federal job board, real posting counts + citable URLs).
--
-- skills_meta: per-skill provenance tags ({name,nameDe,provenance,evidence}[])
-- esco_uri: the matched ESCO occupation URI, used both for citation and as a
--   free dedupe key (see professions_tenant_esco_idx below).
-- postings_count / postings_checked_at: live Arbeitsagentur count + a
--   timestamp so the UI can hide it once stale (30 days, see shapeRow() in
--   api/professions-lookup.js).
--
-- Additive only — safe to run without a maintenance window. Idempotent:
-- guarded with a DO block + IF NOT EXISTS so re-running is a no-op.
--
-- Down-step (scripts/migrations/0010-professions-agent-provenance.js --down)
-- drops these four columns and the new index; no other table/column reads
-- them, so it is safe with no reader impact.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'professions' AND column_name = 'skills_meta'
  ) THEN
    ALTER TABLE professions ADD COLUMN skills_meta jsonb;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'professions' AND column_name = 'esco_uri'
  ) THEN
    ALTER TABLE professions ADD COLUMN esco_uri text;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'professions' AND column_name = 'postings_count'
  ) THEN
    ALTER TABLE professions ADD COLUMN postings_count integer;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'professions' AND column_name = 'postings_checked_at'
  ) THEN
    ALTER TABLE professions ADD COLUMN postings_checked_at timestamptz;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS professions_tenant_esco_idx ON professions (tenant_id, esco_uri);
