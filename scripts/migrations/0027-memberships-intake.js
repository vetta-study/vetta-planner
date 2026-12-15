#!/usr/bin/env node
// docs/superpowers/specs/2026-09-08-intake-autumn-spring-design.md §3.1 —
// records whether a student started in the autumn or the spring intake, so the
// planner can re-anchor their plan columns to their own start date while course
// data keeps its true calendar slot.
//
// TWO COLUMNS, ONE MIGRATION:
//   intake         — the value. NOT NULL DEFAULT 'autumn', so every existing
//                    membership backfills to autumn, which is offset 0, which
//                    is exactly today's behaviour. Nobody's plan moves.
//   intake_set_at  — nullable, and the ONLY thing that records "this student
//                    has been asked". The value column cannot answer that: it
//                    defaults to 'autumn', so a student who chose autumn and a
//                    student who was never asked are indistinguishable by value
//                    alone. Without this column the first-run picker either
//                    shows to every existing student forever or to nobody.
//
// varchar(8), not a pgEnum: 'autumn' and 'spring' are 6 chars, leaving two
// chars of headroom. A university with a third intake is then an application
// change plus a wider varchar, rather than an enum value addition. Widen the
// column before adding a longer value.
//
// NOT DECLARED IN db/schema.js UNTIL THIS HAS RUN. drizzle's select()
// enumerates every declared column, so a column declared before it exists in
// the database 500s EVERY query against `memberships` — not just the new
// feature, but auth.js's role lookup, which is on the path of essentially every
// authenticated request. That failure has shipped three times (2026-07-27,
// 2026-08-19, 2026-08-28). Adoption order is: run this migration -> declare
// memberships.intake / memberships.intakeSetAt in db/schema.js -> ship the code
// that reads them.
//
// NO TRANSACTION, DELIBERATELY. db/client.js uses drizzle-orm/neon-http, which
// has no interactive transactions (migrations 0003, 0013 and 0025 set the same
// precedent). Both statements below are independently idempotent
// (`if not exists` / `if exists`), so a run that dies halfway is safe to re-run.
//
// NO INDEX. `intake` is only ever read alongside a membership row already being
// fetched by its (user_id, tenant_id) primary key. An index on a two-value
// column behind a PK lookup would be pure write cost.
//
// Usage (up):   node scripts/migrations/0027-memberships-intake.js
// Usage (down): node scripts/migrations/0027-memberships-intake.js --down

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0027] current_database():", dbNameRows.rows[0]);

  const before = await db.execute(sql`select count(*)::int as memberships from memberships`);
  console.log("[migration 0027] memberships before:", JSON.stringify(before.rows[0]));

  // Adding a NOT NULL column WITH a default is metadata-only on PG 11+, so this
  // does not rewrite the table and does not lock it against reads.
  await db.execute(sql`alter table memberships add column if not exists intake varchar(8) not null default 'autumn'`);
  console.log("[migration 0027] added memberships.intake (or it already existed)");

  await db.execute(sql`alter table memberships add column if not exists intake_set_at timestamp`);
  console.log("[migration 0027] added memberships.intake_set_at (or it already existed)");

  const post = await db.execute(sql`
    select
      (select data_type from information_schema.columns
        where table_name = 'memberships' and column_name = 'intake') as intake_type,
      (select column_default from information_schema.columns
        where table_name = 'memberships' and column_name = 'intake') as intake_default,
      (select is_nullable from information_schema.columns
        where table_name = 'memberships' and column_name = 'intake') as intake_nullable,
      (select data_type from information_schema.columns
        where table_name = 'memberships' and column_name = 'intake_set_at') as set_at_type,
      (select count(*)::int from memberships where intake = 'autumn') as autumn_rows,
      (select count(*)::int from memberships where intake = 'spring') as spring_rows,
      (select count(*)::int from memberships where intake_set_at is not null) as answered_rows
  `);
  console.log("[migration 0027] post-migration validation query result:");
  console.log(JSON.stringify(post.rows, null, 2));

  const row = post.rows[0] || {};
  if (row.intake_type !== "character varying" || row.set_at_type == null) {
    throw new Error("[migration 0027] columns did not land as expected — see the validation output above");
  }
  if (row.spring_rows !== 0 || row.answered_rows !== 0) {
    throw new Error(
      "[migration 0027] fresh columns should have zero spring rows and zero answered rows; " +
        "this migration appears to have already been run and used. Nothing was changed, but do not " +
        "run --down without checking what would be lost."
    );
  }
}

async function down() {
  // Genuinely reverses the up-step: drops both columns, leaving `memberships`
  // exactly as it was.
  //
  // LOSSY ONCE STUDENTS HAVE ANSWERED. At the moment this migration ships every
  // row is the 'autumn' default with a null intake_set_at, so there is nothing
  // to lose. After the first-run picker is live, a down-run discards every
  // student's declared intake and they will all be asked again. Check
  // `select count(*) from memberships where intake_set_at is not null` first.
  //
  // Does NOT revert db/schema.js. A down-run must be paired with removing the
  // `intake` / `intakeSetAt` lines from db/schema.js, or the next `db:push`
  // recreates the columns from the still-present declaration.
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0027 down] current_database():", dbNameRows.rows[0]);

  const atRisk = await db.execute(
    sql`select count(*)::int as answered from memberships where intake_set_at is not null`
  );
  const answered = atRisk.rows[0]?.answered ?? 0;
  console.log("[migration 0027 down] rows whose declared intake is about to be discarded:", answered);

  // REFUSE rather than warn. Before the picker ships this count is 0 and the
  // down-step is lossless, so a rollback during the release window is
  // unimpeded. Once students have answered, a --down run in the middle of an
  // incident would silently discard every declared intake, and a line in a
  // scrollback log is not protection. Overriding is deliberate and explicit.
  if (answered > 0 && !process.argv.includes("--force")) {
    throw new Error(
      `[migration 0027 down] refusing: ${answered} student(s) have declared an intake, and dropping ` +
        `these columns discards every one of them. They will all be asked again, and any spring ` +
        `student's plan silently re-reads as an autumn plan until they re-answer. ` +
        `Back up first:  select user_id, tenant_id, intake, intake_set_at from memberships where intake_set_at is not null;  ` +
        `then re-run with --force.`
    );
  }

  await db.execute(sql`alter table memberships drop column if exists intake_set_at`);
  console.log("[migration 0027 down] dropped memberships.intake_set_at (if it existed)");

  await db.execute(sql`alter table memberships drop column if exists intake`);
  console.log("[migration 0027 down] dropped memberships.intake (if it existed)");

  const post = await db.execute(sql`
    select count(*)::int as remaining_columns from information_schema.columns
      where table_name = 'memberships' and column_name in ('intake', 'intake_set_at')
  `);
  console.log("[migration 0027 down] post-migration validation query result (remaining_columns should be 0):");
  console.log(JSON.stringify(post.rows, null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0027] failed:", err);
    process.exit(1);
  });
