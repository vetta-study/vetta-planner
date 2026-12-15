-- Self-improving suggestion engine.
-- Two new tables: ai_suggestions (raw log) + course_keyword_affinity (aggregate).
-- Safe to run multiple times — all CREATE statements use IF NOT EXISTS.
--
-- Apply via Neon SQL editor or:
--   psql "$DATABASE_URL" -f db/migrations/0001_self_improving_suggestions.sql

CREATE TABLE IF NOT EXISTS "ai_suggestions" (
  "id" serial PRIMARY KEY NOT NULL,
  "tenant_id" integer REFERENCES "tenants"("id") ON DELETE CASCADE,
  "user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "track_code" varchar(32),
  "profile_code" varchar(32),
  "keywords" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "suggested_codes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "ai_suggestions_tenant_time_idx"
  ON "ai_suggestions" ("tenant_id", "created_at");

CREATE INDEX IF NOT EXISTS "ai_suggestions_user_time_idx"
  ON "ai_suggestions" ("user_id", "created_at");


CREATE TABLE IF NOT EXISTS "course_keyword_affinity" (
  "id" serial PRIMARY KEY NOT NULL,
  "tenant_id" integer NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "course_code" varchar(64) NOT NULL,
  "keyword" varchar(64) NOT NULL,
  "plan_count" integer DEFAULT 0 NOT NULL,
  "suggested_count" integer DEFAULT 0 NOT NULL,
  "accepted_count" integer DEFAULT 0 NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "course_keyword_uniq"
  ON "course_keyword_affinity" ("tenant_id", "course_code", "keyword");

CREATE INDEX IF NOT EXISTS "course_keyword_kw_idx"
  ON "course_keyword_affinity" ("tenant_id", "keyword");

CREATE INDEX IF NOT EXISTS "course_keyword_course_idx"
  ON "course_keyword_affinity" ("tenant_id", "course_code");
