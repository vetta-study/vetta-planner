#!/usr/bin/env node
// Global Prospect Scout — new table for the on-demand, two-stage worldwide
// track-finding agent (api/_lib/prospectScoutTools.js, api/owner/growth.js's
// scout-scan/scout-research/scout-decide actions). Separate from
// leads/growth_drafts: this is org+TRACK granularity (one org can have many
// spotted tracks) and the dedupe log the agent reads before proposing again.
//
// Platform-level (no tenant_id), owner-gated only — same as leads/
// growth_drafts/growth_reports (migration 0004).
//
// Usage (up):   node scripts/migrations/0013-prospect-scouts-table.js
// Usage (down): node scripts/migrations/0013-prospect-scouts-table.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, and a post-migration validation query after. Unlike migration
// 0012 (an enum-value add, lossy down), this is a brand-new table with no
// other dependents besides its own FK to leads — the down-step is a clean
// drop, no data-loss caveat needed.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0013] current_database():", dbNameRows.rows[0]);

  await db.execute(sql`
    do $$ begin
      create type prospect_scout_status as enum ('spotted', 'researched', 'approved', 'dismissed');
    exception when duplicate_object then null; end $$;
  `);

  await db.execute(sql`
    create table if not exists prospect_scouts (
      id serial primary key,
      org varchar(255) not null,
      track varchar(255) not null,
      institution_type varchar(64),
      country varchar(128),
      region varchar(32),
      elective_rationale text not null,
      elective_evidence_urls jsonb not null default '[]',
      confidence varchar(8) not null default 'medium',
      contact_name varchar(255),
      contact_role varchar(255),
      contact_email varchar(255),
      contact_source_url text,
      report_md text,
      email_draft_subject varchar(255),
      email_draft_body text,
      status prospect_scout_status not null default 'spotted',
      lead_id integer references leads(id),
      spotted_at timestamp not null default now(),
      researched_at timestamp,
      decided_at timestamp,
      created_at timestamp not null default now(),
      updated_at timestamp not null default now()
    )
  `);

  await db.execute(sql`create index if not exists prospect_scouts_status_idx on prospect_scouts (status, spotted_at)`);
  await db.execute(sql`create index if not exists prospect_scouts_lead_idx on prospect_scouts (lead_id)`);
  // THE dedupe key. Functional (lower()) so "TU Delft" / "tu delft" and
  // "MSc Finance" / "msc finance" collide — schema.js's uniqueIndex()
  // declaration is a plain (non-functional) placeholder for db:push, this is
  // the real DDL, same precedent as migration 0011's leads_email_unique_idx.
  await db.execute(sql`
    create unique index if not exists prospect_scouts_org_track_idx
    on prospect_scouts (lower(org), lower(track))
  `);

  console.log("[migration 0013] created prospect_scouts (or already existed)");

  const post = await db.execute(sql`
    select table_name from information_schema.tables where table_name = 'prospect_scouts'
  `);
  console.log("[migration 0013] post-migration validation query result:");
  console.log(JSON.stringify(post.rows, null, 2));
}

async function down() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0013 down] current_database():", dbNameRows.rows[0]);

  await db.execute(sql`drop table if exists prospect_scouts`);
  await db.execute(sql`drop type if exists prospect_scout_status`);
  console.log("[migration 0013 down] dropped prospect_scouts (if it existed)");

  const post = await db.execute(sql`
    select table_name from information_schema.tables where table_name = 'prospect_scouts'
  `);
  console.log("[migration 0013 down] post-migration validation query result (should be empty):");
  console.log(JSON.stringify(post.rows, null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0013] failed:", err);
    process.exit(1);
  });
