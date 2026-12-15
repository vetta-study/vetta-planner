#!/usr/bin/env node
// docs/archive/growth-engine-plan.md Phase A — CRM-lite tables for the owner-only
// Growth section of the Command Center: leads, drafts (agent-proposed
// outreach, never auto-sent), and weekly funnel reports.
//
// All three tables are platform-level (no tenant_id) and owner-gated only —
// see api/owner/growth.js's requireOwner reuse. Genuine DDL (not a config
// backfill like 0001/0002), so the down-step actually drops the tables.
//
// Usage (up):   node scripts/migrations/0004-growth-tables.js
// Usage (down): node scripts/migrations/0004-growth-tables.js --down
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
  console.log("[migration 0004] current_database():", dbNameRows.rows[0]);

  await db.execute(sql`
    do $$ begin
      create type lead_stage as enum ('prospect', 'contacted', 'demo', 'pilot', 'negotiation', 'won', 'lost');
    exception when duplicate_object then null; end $$;
  `);
  await db.execute(sql`
    do $$ begin
      create type growth_draft_kind as enum ('email', 'linkedin', 'experiment');
    exception when duplicate_object then null; end $$;
  `);
  await db.execute(sql`
    do $$ begin
      create type growth_draft_status as enum ('proposed', 'approved', 'dismissed');
    exception when duplicate_object then null; end $$;
  `);

  await db.execute(sql`
    create table if not exists leads (
      id serial primary key,
      org text not null,
      contact_name text,
      email varchar(255),
      role text,
      source varchar(16) not null default 'manual',
      stage lead_stage not null default 'prospect',
      notes text,
      last_touch_at timestamp,
      next_action text,
      next_action_due timestamp,
      created_at timestamp not null default now(),
      updated_at timestamp not null default now()
    )
  `);
  await db.execute(sql`create index if not exists leads_stage_idx on leads (stage)`);
  await db.execute(sql`create index if not exists leads_next_action_due_idx on leads (next_action_due)`);

  await db.execute(sql`
    create table if not exists growth_drafts (
      id serial primary key,
      kind growth_draft_kind not null,
      lead_id integer references leads(id) on delete cascade,
      subject text,
      body text not null,
      status growth_draft_status not null default 'proposed',
      meta jsonb not null default '{}',
      created_at timestamp not null default now(),
      decided_at timestamp
    )
  `);
  await db.execute(sql`create index if not exists growth_drafts_status_idx on growth_drafts (status, created_at)`);
  await db.execute(sql`create index if not exists growth_drafts_lead_idx on growth_drafts (lead_id)`);

  await db.execute(sql`
    create table if not exists growth_reports (
      id serial primary key,
      week_start date not null unique,
      report_text text not null,
      metrics jsonb not null default '{}',
      created_at timestamp not null default now()
    )
  `);

  console.log("[migration 0004] created leads, growth_drafts, growth_reports (or already existed)");

  const post = await db.execute(sql`
    select table_name from information_schema.tables
    where table_name in ('leads', 'growth_drafts', 'growth_reports')
    order by table_name
  `);
  console.log("[migration 0004] post-migration validation query result:");
  console.log(JSON.stringify(post.rows, null, 2));
}

async function down() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0004 down] current_database():", dbNameRows.rows[0]);

  await db.execute(sql`drop table if exists growth_drafts`);
  await db.execute(sql`drop table if exists growth_reports`);
  await db.execute(sql`drop table if exists leads`);
  await db.execute(sql`drop type if exists growth_draft_status`);
  await db.execute(sql`drop type if exists growth_draft_kind`);
  await db.execute(sql`drop type if exists lead_stage`);
  console.log("[migration 0004 down] dropped leads, growth_drafts, growth_reports (if they existed)");

  const post = await db.execute(sql`
    select table_name from information_schema.tables
    where table_name in ('leads', 'growth_drafts', 'growth_reports')
  `);
  console.log("[migration 0004 down] post-migration validation query result (should be empty):");
  console.log(JSON.stringify(post.rows, null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0004] failed:", err);
    process.exit(1);
  });
