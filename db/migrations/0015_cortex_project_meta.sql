-- 0015: cortex_project_meta — founder overlay on discovered Claude Code
-- projects (goals/notes/status), keyed by (user_id, project_id).
--
-- Reference documentation only (this repo's push-only workflow: schema.js is
-- the source of truth, applied via `npm run db:push`; this file is not
-- consumed by an automated migration runner). Recorded here because the live
-- table was actually created via direct SQL execution against Neon (not via
-- `db:push`), since `db:push`'s interactive rename-detection prompt could not
-- be answered non-interactively — it was tripped by an unrelated, pre-existing
-- drift table (`course_content_sources`, live in the DB but absent from
-- schema.js, predating this change) that still needs a separate reconciliation
-- pass before `db:push` can run cleanly again. This DDL is the exact statement
-- set that was run, so it can be diffed against schema.js:512+ (cortexProjectMeta)
-- to confirm no drift.
--
-- Idempotent. Requires the `users` table (0001).

CREATE TABLE IF NOT EXISTS "cortex_project_meta" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "project_id" text NOT NULL,
  "display_name" text,
  "goals" text,
  "repo_url" text,
  "notes" text,
  "status" text DEFAULT 'active' NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

DO $$ BEGIN
  ALTER TABLE "cortex_project_meta" ADD CONSTRAINT "cortex_project_meta_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "cortex_project_meta_uniq" ON "cortex_project_meta" ("user_id","project_id");
