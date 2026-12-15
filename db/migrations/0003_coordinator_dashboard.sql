-- Coordinator dashboard: per-tenant, token-gated read-only aggregate stats
-- view for program coordinators (institutional pitch / trial reporting).
-- Safe to run multiple times — all statements use IF NOT EXISTS guards.
--
-- Apply via Neon SQL editor or:
--   psql "$DATABASE_URL" -f db/migrations/0003_coordinator_dashboard.sql

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS coordinator_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS coordinator_token_hash varchar(64);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS coordinator_token_prev_hash varchar(64);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS coordinator_token_expires_at timestamp;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS coordinator_token_prev_expires_at timestamp;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS coordinator_cache_json jsonb NOT NULL DEFAULT '{}';
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS coordinator_cache_at timestamp;

ALTER TABLE events ADD COLUMN IF NOT EXISTS first_session_at timestamp;

CREATE INDEX IF NOT EXISTS events_tenant_anon_time_idx ON events (tenant_id, anon_id, created_at);
