-- 0013: incidents — self-healing / auto-remediation incident tracking.
-- Idempotent: all guards use IF NOT EXISTS / DO $$ blocks.
-- Apply manually to Neon before deploying the self-healing feature.

DO $$ BEGIN
  CREATE TYPE incident_status AS ENUM ('open', 'diagnosing', 'healing', 'monitoring', 'resolved', 'escalated');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE incident_severity AS ENUM ('low', 'medium', 'high', 'critical');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE incident_scope AS ENUM ('ai', 'backend', 'frontend', 'deploy');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

CREATE TABLE IF NOT EXISTS incidents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Nullable: infra-level incidents (e.g. bad deploy, global outage) aren't
  -- scoped to a single tenant.
  tenant_id          integer REFERENCES tenants(id) ON DELETE CASCADE,
  fingerprint        varchar(64) NOT NULL,
  scope              incident_scope NOT NULL,
  classification     text,
  severity           incident_severity NOT NULL DEFAULT 'low',
  status             incident_status NOT NULL DEFAULT 'open',
  error_signature    text,
  auto_action_taken  jsonb NOT NULL DEFAULT '[]',
  report_md          text,
  first_seen         timestamp NOT NULL DEFAULT now(),
  last_seen          timestamp NOT NULL DEFAULT now(),
  count              integer NOT NULL DEFAULT 1,
  watch_until        timestamp,
  samples            jsonb NOT NULL DEFAULT '[]',
  resolved_at        timestamp,
  -- Prod deploy SHA at incident-open time — rollback target if the fix regresses.
  deploy_sha         text,
  fix_deploy_sha     text,
  pr_url             text,
  created_at         timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS incidents_status_idx ON incidents (status);

CREATE INDEX IF NOT EXISTS incidents_tenant_created_idx ON incidents (tenant_id, created_at);

-- Partial unique index — enforces at most one active (non-terminal) incident
-- per fingerprint at the DB level, so concurrent monitor-scan upserts can't
-- both slip through the app-level check. Drizzle's uniqueIndex() builder
-- can't express the WHERE clause, so this is hand-added (mirrors 0008).
CREATE UNIQUE INDEX IF NOT EXISTS incidents_fingerprint_idx
    ON incidents (fingerprint)
    WHERE status NOT IN ('resolved', 'escalated');
