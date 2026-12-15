#!/usr/bin/env node
// Cortex (founder-only internal tool: /cortex SPA, cortexd daemon,
// cortex_project_meta/cortex_prompts/cortex_decisions/cortex_contexts/
// cortex_session_meta) has been fully deleted from the codebase — decided
// not worth the maintenance surface. All 5 tables were confirmed empty
// (0 rows each) in prod before this migration was written; dropping them
// loses no data. Reverses 0015/0016 (db/migrations/*.sql, applied via direct
// SQL, not this repo's migration-runner).
//
// Usage (up):   node scripts/migrations/0009-drop-cortex-tables.js
// Usage (down): node scripts/migrations/0009-drop-cortex-tables.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, and a post-migration validation query after.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TABLES = ["cortex_prompts", "cortex_decisions", "cortex_contexts", "cortex_session_meta", "cortex_project_meta"];

async function up(db) {
  for (const t of TABLES) {
    await db.execute(sql.raw(`DROP TABLE IF EXISTS "${t}" CASCADE`));
    console.log(`dropped ${t}`);
  }
}

async function down(db) {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "cortex_project_meta" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "user_id" uuid NOT NULL REFERENCES "users"("id"),
      "project_id" text NOT NULL,
      "display_name" text,
      "goals" text,
      "repo_url" text,
      "notes" text,
      "status" text DEFAULT 'active' NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    )
  `);
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "cortex_project_meta_uniq" ON "cortex_project_meta" ("user_id","project_id")`
  );

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "cortex_prompts" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "user_id" uuid NOT NULL REFERENCES "users"("id"),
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
    )
  `);
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "cortex_prompts_user_idx" ON "cortex_prompts" ("user_id","archived","category")`
  );

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "cortex_decisions" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "user_id" uuid NOT NULL REFERENCES "users"("id"),
      "decision" text NOT NULL,
      "rationale" text,
      "alternatives" text,
      "impact" text,
      "category" text DEFAULT 'custom' NOT NULL,
      "project_ref" text,
      "session_ref" text,
      "decided_at" timestamp DEFAULT now() NOT NULL,
      "created_at" timestamp DEFAULT now() NOT NULL
    )
  `);
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "cortex_decisions_user_idx" ON "cortex_decisions" ("user_id","project_ref")`
  );

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "cortex_contexts" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "user_id" uuid NOT NULL REFERENCES "users"("id"),
      "title" text NOT NULL,
      "body" text NOT NULL,
      "kind" text DEFAULT 'context' NOT NULL,
      "pinned" boolean DEFAULT false NOT NULL,
      "created_at" timestamp DEFAULT now() NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    )
  `);
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "cortex_contexts_user_idx" ON "cortex_contexts" ("user_id","pinned")`
  );

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "cortex_session_meta" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "user_id" uuid NOT NULL REFERENCES "users"("id"),
      "project_id" text NOT NULL,
      "session_id" text NOT NULL,
      "objective" text,
      "status" text DEFAULT 'active' NOT NULL,
      "tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
      "summary_json" jsonb,
      "created_at" timestamp DEFAULT now() NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    )
  `);
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "cortex_session_meta_uniq" ON "cortex_session_meta" ("user_id","project_id","session_id")`
  );
  console.log("recreated cortex tables (empty)");
}

async function main() {
  const isDown = process.argv.includes("--down");
  const db = await getDb();
  const dbName = await db.execute(sql`select current_database()`);
  console.log("current_database:", dbName.rows[0].current_database);

  if (isDown) {
    await down(db);
  } else {
    await up(db);
  }

  const check = await db.execute(sql`
    select table_name from information_schema.tables
    where table_name in ('cortex_project_meta','cortex_prompts','cortex_decisions','cortex_contexts','cortex_session_meta')
    order by table_name
  `);
  console.log(
    "cortex tables now present:",
    check.rows.map((r) => r.table_name)
  );
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
