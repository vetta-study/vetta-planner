-- 0016: cortex_prompts, cortex_decisions, cortex_contexts, cortex_session_meta
-- — founder authoring surfaces on top of cortex_project_meta (0015).
-- cortex_session_meta is not consumed by any Phase C task; it's added now
-- as part of the same DDL batch for Phase D's AI summaries/action-items.
--
-- Reference documentation only (this repo's push-only workflow: schema.js is
-- the source of truth, applied via `npm run db:push`; this file is not
-- consumed by an automated migration runner). Recorded here because
-- `db:push` is currently broken for this repo — it hits an interactive
-- rename-detection TUI prompt it can't answer non-interactively, tripped by
-- an unrelated, pre-existing drift table (`course_content_sources`, live in
-- the DB but absent from schema.js, predating this change) that still needs
-- a separate reconciliation pass before `db:push` can run cleanly again.
-- Applied out-of-band via direct SQL execution against Neon, the same way
-- 0015 was applied. This DDL is the exact statement set to run, so it can be
-- diffed against schema.js (cortexPrompts / cortexDecisions / cortexContexts
-- / cortexSessionMeta) to confirm no drift.
--
-- Idempotent. Requires the `users` table (0001).

CREATE TABLE IF NOT EXISTS "cortex_prompts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "title" text NOT NULL,
  "body" text NOT NULL,
  "category" text DEFAULT 'custom' NOT NULL,
  "tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "rating" integer,
  "use_count" integer DEFAULT 0 NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "parent_id" uuid,
  "archived" boolean DEFAULT false NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

DO $$ BEGIN
  ALTER TABLE "cortex_prompts" ADD CONSTRAINT "cortex_prompts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

CREATE INDEX IF NOT EXISTS "cortex_prompts_user_idx" ON "cortex_prompts" ("user_id","archived","category");

CREATE TABLE IF NOT EXISTS "cortex_decisions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "decision" text NOT NULL,
  "rationale" text,
  "alternatives" text,
  "impact" text,
  "category" text DEFAULT 'custom' NOT NULL,
  "project_ref" text,
  "session_ref" text,
  "decided_at" timestamp DEFAULT now() NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

DO $$ BEGIN
  ALTER TABLE "cortex_decisions" ADD CONSTRAINT "cortex_decisions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

CREATE INDEX IF NOT EXISTS "cortex_decisions_user_idx" ON "cortex_decisions" ("user_id","project_ref");

CREATE TABLE IF NOT EXISTS "cortex_contexts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "title" text NOT NULL,
  "body" text NOT NULL,
  "kind" text DEFAULT 'context' NOT NULL,
  "pinned" boolean DEFAULT false NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

DO $$ BEGIN
  ALTER TABLE "cortex_contexts" ADD CONSTRAINT "cortex_contexts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

CREATE INDEX IF NOT EXISTS "cortex_contexts_user_idx" ON "cortex_contexts" ("user_id","pinned");

CREATE TABLE IF NOT EXISTS "cortex_session_meta" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "project_id" text NOT NULL,
  "session_id" text NOT NULL,
  "objective" text,
  "status" text DEFAULT 'active' NOT NULL,
  "tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "summary_json" jsonb,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

DO $$ BEGIN
  ALTER TABLE "cortex_session_meta" ADD CONSTRAINT "cortex_session_meta_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "cortex_session_meta_uniq" ON "cortex_session_meta" ("user_id","project_id","session_id");
