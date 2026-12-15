#!/usr/bin/env node
// submissions.reviewer_id was the only FK to users.id ever created without an
// ON DELETE clause, so Postgres defaulted it to NO ACTION
// (pg_constraint.confdeltype = 'a'). api/delete-account.js deletes the user's
// events and then the users row; for anyone who had decided at least one
// submission the users DELETE raised 23503, the route 500'd, and the account
// survived with its analytics history already destroyed. This makes erasure
// possible at all.
//
// SET NULL, not CASCADE: cascading would delete OTHER students' submissions —
// their entire review record — merely because the reviewer left. The decision
// must outlive the reviewer's account. Nothing readable is lost: status,
// decided_at, decision_note and comments[].author are denormalised on the row
// itself, not FKs.
//
// The constraint is looked up by column rather than by name: db/migrations/
// 0005_submissions_and_messages.sql created it inline and unnamed (Postgres
// would auto-name it submissions_reviewer_id_fkey), while a later drizzle-kit
// push would have named it submissions_reviewer_id_users_id_fk. Discovering it
// means this migration is correct either way, and it re-adds it under drizzle's
// canonical name so future `drizzle-kit generate` diffs are stable.
//
// --down restores NO ACTION. It does NOT restore reviewer_id values that were
// set to NULL by account deletions while SET NULL was live — those are gone
// (same one-way-data-change caveat as 0011's email lowercasing), and the
// constraint keeps drizzle's canonical name afterwards.
//
// Usage (up):   node scripts/migrations/0015-submissions-reviewer-fk-set-null.js
// Usage (down): node scripts/migrations/0015-submissions-reviewer-fk-set-null.js --down

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

// confdeltype codes that matter here: 'a' = NO ACTION (the broken state),
// 'n' = SET NULL (the fixed state), 'c' = CASCADE (never wanted, see header).
async function readReviewerFk(db) {
  const res = await db.execute(sql`
    select con.conname, con.confdeltype
    from pg_constraint con
    join pg_attribute att on att.attrelid = con.conrelid and att.attnum = con.conkey[1]
    where con.conrelid = 'submissions'::regclass
      and con.contype = 'f'
      and con.confrelid = 'users'::regclass
      and array_length(con.conkey, 1) = 1
      and att.attname = 'reviewer_id'
  `);
  return res.rows;
}

// DROP + ADD inside ONE statement. neon-http sends every db.execute() as its
// own HTTP round-trip with no session continuity, so a bare BEGIN/COMMIT pair
// would be a silent no-op and two separate execute() calls would leave a window
// with no FK at all — a user deleted in that window would leave a dangling
// reviewer_id and the ADD would then fail its validation scan. A DO block is a
// single statement, hence a single implicit transaction, and removes the window.
// `conname` is interpolated via sql.raw (mirrors 0009's table names) — it comes
// from pg_constraint, never from user input, so there is no injection surface.
function rebuildFkSql(existingName, onDeleteClause) {
  return sql.raw(`
    do $$
    begin
      alter table submissions drop constraint "${existingName}";
      alter table submissions
        add constraint submissions_reviewer_id_users_id_fk
        foreign key (reviewer_id) references users(id)${onDeleteClause};
    end
    $$
  `);
}

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0015] current_database():", dbNameRows.rows[0]);

  // Pre-check: exactly one single-column reviewer_id → users FK must exist. If
  // it is missing or duplicated, blindly adding one would invent a constraint
  // db/schema.js does not describe — abort loudly instead.
  const before = await readReviewerFk(db);
  console.log("[migration 0015] pre-check pg_constraint rows:", JSON.stringify(before));
  if (before.length !== 1) {
    console.error(
      `[migration 0015] ABORTING — expected exactly 1 reviewer_id → users FK on submissions, found ${before.length}. Inspect pg_constraint manually before re-running.`
    );
    process.exit(1);
  }
  if (before[0].confdeltype === "n") {
    console.log("[migration 0015] already ON DELETE SET NULL — nothing to do");
    return;
  }

  // How many decisions this actually touches: the rows whose reviewer_id blocks
  // an account deletion today, and will be nulled by one after this migration.
  const affected = await db.execute(sql`
    select count(*)::int as with_reviewer, count(distinct reviewer_id)::int as distinct_reviewers
    from submissions where reviewer_id is not null
  `);
  console.log("[migration 0015] submissions carrying a reviewer_id:", JSON.stringify(affected.rows[0]));

  await db.execute(rebuildFkSql(before[0].conname, " on delete set null"));
  console.log("[migration 0015] submissions_reviewer_id_users_id_fk recreated with ON DELETE SET NULL");

  const post = await readReviewerFk(db);
  console.log("[migration 0015] post-migration validation query result (confdeltype should be 'n'):");
  console.log(JSON.stringify(post, null, 2));
}

async function down() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0015 down] current_database():", dbNameRows.rows[0]);

  const before = await readReviewerFk(db);
  console.log("[migration 0015 down] pre-check pg_constraint rows:", JSON.stringify(before));
  if (before.length !== 1) {
    console.error(
      `[migration 0015 down] ABORTING — expected exactly 1 reviewer_id → users FK on submissions, found ${before.length}. Inspect pg_constraint manually before re-running.`
    );
    process.exit(1);
  }

  const nulled = await db.execute(sql`
    select count(*)::int as decided_without_reviewer from submissions
    where reviewer_id is null and status <> 'pending'
  `);
  console.log(
    "[migration 0015 down] WARNING: decided submissions already carrying a NULL reviewer_id (NOT restorable by this down-step):",
    JSON.stringify(nulled.rows[0])
  );

  await db.execute(rebuildFkSql(before[0].conname, ""));
  console.log("[migration 0015 down] restored NO ACTION on submissions_reviewer_id_users_id_fk");

  const post = await readReviewerFk(db);
  console.log("[migration 0015 down] post-migration validation query result (confdeltype should be 'a'):");
  console.log(JSON.stringify(post, null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0015] failed:", err);
    process.exit(1);
  });
