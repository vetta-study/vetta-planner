#!/usr/bin/env node
// Profession-lookup agent, provenance columns — adds skills_meta / esco_uri /
// postings_count / postings_checked_at to `professions`. Supports
// api/_lib/professionAgent.js, which replaces the single-shot LinkedIn-
// flavoured Gemini call with a tool-calling agent over ESCO (EU occupation/
// skill taxonomy) + Arbeitsagentur Jobsuche (German federal job board).
// See db/migrations/0022_professions_agent_provenance.sql for the SQL and
// docs/... plan for the full design (per-skill provenance, esco-uri dedupe).
//
// Additive only (no existing column altered/dropped) — safe without a
// maintenance window. Down-step drops the four columns + index; nothing else
// reads them yet, so the down-step is genuinely safe.
//
// Usage (up):   node scripts/migrations/0010-professions-agent-provenance.js
// Usage (down): node scripts/migrations/0010-professions-agent-provenance.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, and a post-migration validation query after.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0010] current_database():", dbNameRows.rows[0]);

  await db.execute(sql`
    do $$
    begin
      if not exists (
        select 1 from information_schema.columns
        where table_name = 'professions' and column_name = 'skills_meta'
      ) then
        alter table professions add column skills_meta jsonb;
      end if;
      if not exists (
        select 1 from information_schema.columns
        where table_name = 'professions' and column_name = 'esco_uri'
      ) then
        alter table professions add column esco_uri text;
      end if;
      if not exists (
        select 1 from information_schema.columns
        where table_name = 'professions' and column_name = 'postings_count'
      ) then
        alter table professions add column postings_count integer;
      end if;
      if not exists (
        select 1 from information_schema.columns
        where table_name = 'professions' and column_name = 'postings_checked_at'
      ) then
        alter table professions add column postings_checked_at timestamptz;
      end if;
    end $$;
  `);
  await db.execute(sql`
    create index if not exists professions_tenant_esco_idx on professions (tenant_id, esco_uri)
  `);

  console.log("[migration 0010] added skills_meta/esco_uri/postings_count/postings_checked_at (or already existed)");

  const post = await db.execute(sql`
    select column_name, data_type from information_schema.columns
    where table_name = 'professions'
      and column_name in ('skills_meta', 'esco_uri', 'postings_count', 'postings_checked_at')
    order by column_name
  `);
  console.log("[migration 0010] post-migration validation query result:");
  console.log(JSON.stringify(post.rows, null, 2));
}

async function down() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0010 down] current_database():", dbNameRows.rows[0]);

  await db.execute(sql`drop index if exists professions_tenant_esco_idx`);
  await db.execute(sql`
    alter table professions
      drop column if exists skills_meta,
      drop column if exists esco_uri,
      drop column if exists postings_count,
      drop column if exists postings_checked_at
  `);
  console.log("[migration 0010 down] dropped the four columns + index (if they existed)");

  const post = await db.execute(sql`
    select column_name from information_schema.columns
    where table_name = 'professions'
      and column_name in ('skills_meta', 'esco_uri', 'postings_count', 'postings_checked_at')
  `);
  console.log("[migration 0010 down] post-migration validation query result (should be empty):");
  console.log(JSON.stringify(post.rows, null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0010] failed:", err);
    process.exit(1);
  });
