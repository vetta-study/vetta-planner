#!/usr/bin/env node
// Backs the leads.email dedupe growth-intake.js has always assumed but never
// enforced (select-then-branch on eq(leads.email, ...), no unique index) —
// a real TOCTOU under concurrent submissions, though a low-impact one
// (duplicate row, not a lost lead). manual lead-save has no dedupe at all
// today; this closes both.
//
// Lowercases existing emails before indexing (Postgres unique constraints
// are case-sensitive by default, and growth-intake.js's parseIntake will be
// updated to lowercase on write). The lowercasing is a data change and is
// NOT reversed by --down — only the index is dropped.
//
// Usage (up):   node scripts/migrations/0011-leads-email-unique.js
// Usage (down): node scripts/migrations/0011-leads-email-unique.js --down

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0011] current_database():", dbNameRows.rows[0]);

  // Pre-flight: abort loudly if two leads already share an email
  // case-insensitively — a unique index would fail to create anyway, but
  // this gives a legible error instead of a raw Postgres constraint failure.
  const dupes = await db.execute(sql`
    select lower(email) as email, count(*) from leads
    where email is not null
    group by lower(email)
    having count(*) > 1
  `);
  if (dupes.rows.length > 0) {
    console.error("[migration 0011] ABORTING — duplicate emails (case-insensitive) already exist in leads:");
    console.error(JSON.stringify(dupes.rows, null, 2));
    console.error("Resolve these manually (merge or clear one row's email) before re-running.");
    process.exit(1);
  }

  await db.execute(sql`update leads set email = lower(email) where email is not null and email <> lower(email)`);
  await db.execute(
    sql`create unique index if not exists leads_email_unique_idx on leads (email) where email is not null`
  );

  console.log("[migration 0011] lowercased existing emails and created leads_email_unique_idx");

  const post = await db.execute(sql`
    select indexname from pg_indexes where tablename = 'leads' and indexname = 'leads_email_unique_idx'
  `);
  console.log("[migration 0011] post-migration validation query result:");
  console.log(JSON.stringify(post.rows, null, 2));
}

async function down() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0011 down] current_database():", dbNameRows.rows[0]);

  await db.execute(sql`drop index if exists leads_email_unique_idx`);
  console.log("[migration 0011 down] dropped leads_email_unique_idx (email lowercasing is NOT reversed)");

  const post = await db.execute(sql`
    select indexname from pg_indexes where tablename = 'leads' and indexname = 'leads_email_unique_idx'
  `);
  console.log("[migration 0011 down] post-migration validation query result (should be empty):");
  console.log(JSON.stringify(post.rows, null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0011] failed:", err);
    process.exit(1);
  });
