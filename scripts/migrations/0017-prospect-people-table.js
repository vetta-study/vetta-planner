#!/usr/bin/env node
// Prospect People — stage 3 of the prospecting chain (.claude/agents/
// prospect-people.md, written through scripts/people-write.mjs).
//
// Why a separate table rather than more columns on prospect_scouts: that table
// carries exactly ONE contact (contact_name/role/email/source_url, deliberately
// minimal — see its comment in db/schema.js). Stage 2's find_contact is happy
// to settle for a generic programme-office mailbox, which is why ~28 rows in
// docs/prospects/outreach-queue.json sit blocked with nobody to address. This
// table is the depth pass: MANY named people per institution, tier-ranked by
// how much curriculum authority the role actually carries. Widening
// prospect_scouts instead would cap us at N contacts and break the researcher's
// single-contact read path.
//
// Platform-level (no tenant_id), owner-gated only — same as leads/
// growth_drafts/growth_reports/prospect_scouts.
//
// GDPR: every row stores source_url (where this person was found) and evidence
// (the quoted line proving the role). Those are not bookkeeping — they are the
// legitimate-interest record for B2B outreach to a named individual, and the
// reason src/pages/Legal.jsx's contact-discovery paragraph has to cover this
// table before the first live run.
//
// Usage (up):   node scripts/migrations/0017-prospect-people-table.js
// Usage (down): node scripts/migrations/0017-prospect-people-table.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, and a post-migration validation query after. Brand-new table whose
// only dependent is its own FK to prospect_scouts, so the down-step is a clean
// drop — same shape as migration 0013, no data-loss caveat needed.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0017] current_database():", dbNameRows.rows[0]);

  await db.execute(sql`
    do $$ begin
      create type prospect_person_status as enum ('found', 'approved', 'rejected', 'queued', 'contacted');
    exception when duplicate_object then null; end $$;
  `);

  await db.execute(sql`
    create table if not exists prospect_people (
      id serial primary key,
      scout_id integer references prospect_scouts(id) on delete set null,
      full_name varchar(255) not null,
      role_title varchar(255) not null,
      role_tier varchar(1) not null,
      role_canonical varchar(128),
      org_name varchar(255) not null,
      org_country varchar(128),
      department varchar(255),
      email varchar(255),
      email_source varchar(32),
      linkedin_url text,
      source_url text not null,
      evidence text,
      confidence numeric(3, 2),
      status prospect_person_status not null default 'found',
      notes text,
      found_at timestamp not null default now(),
      decided_at timestamp,
      created_at timestamp not null default now(),
      updated_at timestamp not null default now()
    )
  `);

  await db.execute(sql`create index if not exists prospect_people_status_idx on prospect_people (status, found_at)`);
  await db.execute(sql`create index if not exists prospect_people_scout_idx on prospect_people (scout_id)`);
  await db.execute(sql`create index if not exists prospect_people_tier_idx on prospect_people (role_tier)`);
  // THE dedupe key. Functional (lower()) so "Jan de Vries" / "jan de vries" at
  // the same org collide — schema.js's uniqueIndex() declaration is a plain
  // (non-functional) placeholder for db:push, this is the real DDL, same
  // precedent as prospect_scouts_org_track_idx (migration 0013) and
  // leads_email_unique_idx (migration 0011).
  await db.execute(sql`
    create unique index if not exists prospect_people_name_org_idx
    on prospect_people (lower(full_name), lower(org_name))
  `);
  // Second guard: the same human found under two name spellings would slip past
  // the index above, but never past their own email address. Partial so the
  // many rows with no published email don't collide with each other.
  await db.execute(sql`
    create unique index if not exists prospect_people_email_idx
    on prospect_people (lower(email)) where email is not null
  `);

  console.log("[migration 0017] created prospect_people (or already existed)");

  const post = await db.execute(sql`
    select table_name from information_schema.tables where table_name = 'prospect_people'
  `);
  console.log("[migration 0017] post-migration validation query result:");
  console.log(JSON.stringify(post.rows, null, 2));
}

async function down() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0017 down] current_database():", dbNameRows.rows[0]);

  await db.execute(sql`drop table if exists prospect_people`);
  await db.execute(sql`drop type if exists prospect_person_status`);
  console.log("[migration 0017 down] dropped prospect_people (if it existed)");

  const post = await db.execute(sql`
    select table_name from information_schema.tables where table_name = 'prospect_people'
  `);
  console.log("[migration 0017 down] post-migration validation query result (should be empty):");
  console.log(JSON.stringify(post.rows, null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0017] failed:", err);
    process.exit(1);
  });
