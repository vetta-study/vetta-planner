-- Admin AI cohort digest cache (Phase D). Safe to run multiple times.
--   psql "$DATABASE_URL" -f db/migrations/0006_digest_cache.sql

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS digest_cache_text text;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS digest_cache_at timestamp;
