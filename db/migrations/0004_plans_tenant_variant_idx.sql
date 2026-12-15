-- Coordinator dashboard's plans-table queries (track distribution, avg EC,
-- top electives) filter by (tenant_id, active_variant) with no supporting
-- index, forcing a sequential scan of the whole plans table. Add it.
-- Safe to run multiple times — IF NOT EXISTS guard.
--
-- Apply via Neon SQL editor or:
--   psql "$DATABASE_URL" -f db/migrations/0004_plans_tenant_variant_idx.sql

CREATE INDEX IF NOT EXISTS plans_tenant_variant_idx ON plans (tenant_id, active_variant);
