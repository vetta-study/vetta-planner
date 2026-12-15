-- Track anonymous AI usage via a client-generated UUID stored in localStorage.
-- Safe to run multiple times — all statements use IF NOT EXISTS / IF EXISTS guards.
--
-- Apply via Neon SQL editor or:
--   psql "$DATABASE_URL" -f db/migrations/0002_anon_id.sql

ALTER TABLE events ADD COLUMN IF NOT EXISTS anon_id varchar(64);

CREATE INDEX IF NOT EXISTS events_anon_time_idx ON events (anon_id, created_at);
