#!/usr/bin/env node
// Custom Course re-enable — gives `plan_courses` somewhere to keep the details
// of a course that is NOT in the tenant catalogue.
//
// WHY THIS EXISTS. `plan_courses` stores only `course_code`; enrichPlanCourses.js
// re-looks-up name/ec/type/category from the `courses` table on every read. A
// custom course (a module from another Master's programme) is not in that table,
// so the old Custom Course feature — removed in 0b2c8c7, 2026-07-11 — could only
// ever live in client state: on reload the entry came back as "Unknown course,
// 0 EC, category null", silently corrupting the EC total the submission gate
// reads. These four columns are what make the feature survive a page refresh.
//
// COLUMN SHAPES — custom_name varchar(128) matches the bound api/plans.js already
// applies to plan names; custom_ec real matches courses.ec and student_records.ec;
// custom_link text matches courses.desc-style free text (it holds a study-guide
// URL, length-bounded in the handler, not here); custom_span integer matches
// courses.span. All four nullable with no default: they are meaningless on a
// catalogue row, and a nullable column with no default is a metadata-only change
// on PG 11+, so this does not rewrite the table.
//
// NOT DECLARED IN db/schema.js YET, ON PURPOSE. drizzle's select() enumerates
// every declared column, so a column declared before it exists in the database
// 500s EVERY query against `plan_courses` — which is every plan read, for every
// student, on both tenants — not just the new feature. That has shipped three
// times already (2026-07-27, 2026-08-19, 2026-08-28). Adoption order is:
// run this migration against production -> declare the four columns in
// db/schema.js -> ship the api/plans.js + enrichPlanCourses.js code that reads
// them. Do not collapse those steps into one deploy.
//
// NO INDEX. Every read of these columns arrives via an existing plan_courses
// lookup (plan_courses_plan_variant_idx on (plan_id, variant)); nothing filters
// or joins on the custom fields themselves, so an index here would be write cost
// for no read.
//
// NO TRANSACTION, DELIBERATELY. db/client.js uses drizzle-orm/neon-http, which
// has no interactive transactions. Migrations 0003, 0013 and 0025 set the
// precedent of issuing statements one at a time; every statement below is
// independently idempotent (`if not exists` / `if exists`), so a run that dies
// halfway is safe to simply re-run.
//
// Usage (up):   node scripts/migrations/0037-plan-courses-custom-metadata.js
// Usage (down): node scripts/migrations/0037-plan-courses-custom-metadata.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, and a post-migration validation query after.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const COLUMNS = [
  ["custom_name", "varchar(128)"],
  ["custom_ec", "real"],
  ["custom_link", "text"],
  ["custom_span", "integer"],
];

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0037] current_database():", dbNameRows.rows[0]);

  for (const [name, type] of COLUMNS) {
    await db.execute(sql.raw(`alter table plan_courses add column if not exists ${name} ${type}`));
    console.log(`[migration 0037] added plan_courses.${name} (or it already existed)`);
  }

  const post = await db.execute(sql`
    select column_name, data_type, is_nullable, character_maximum_length
    from information_schema.columns
    where table_name = 'plan_courses' and column_name like 'custom\\_%'
    order by column_name
  `);
  console.log("[migration 0037] post-migration validation query result (expect 4 rows, all nullable):");
  console.log(JSON.stringify(post.rows, null, 2));

  if (post.rows.length !== COLUMNS.length) {
    throw new Error(
      `expected ${COLUMNS.length} custom_* columns on plan_courses, found ${post.rows.length}. ` +
        `Do NOT declare these columns in db/schema.js until this reports all four.`
    );
  }
}

async function down() {
  // Genuinely reverses the up-step: drops all four columns, leaving
  // `plan_courses` exactly as it was.
  //
  // LOSSY ONCE THE FEATURE IS LIVE. At the moment this migration ships the
  // columns are empty (the reading code has not been adopted yet), so a down-run
  // loses nothing. After adoption, a down-run permanently deletes every custom
  // course every student has added — there is no second copy anywhere, since
  // that is the entire point of the columns. Back up first:
  //   select id, plan_id, course_code, custom_name, custom_ec, custom_link,
  //          custom_span
  //     from plan_courses where custom_name is not null;
  // Vercel rollback reverts code but NOT schema, so rolling the feature back
  // does not require this down-step — leaving the columns in place is the safe
  // rollback; running this is the destructive one.
  //
  // Does NOT revert db/schema.js. Nothing to revert at ship time (the columns
  // are deliberately undeclared); after adoption, a down-run must be paired with
  // reverting the four declarations in db/schema.js or the next `db:push` will
  // recreate the columns from the still-present declaration.
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0037 down] current_database():", dbNameRows.rows[0]);

  const pre = await db.execute(sql`select count(*) as rows_with_data from plan_courses where custom_name is not null`);
  console.log("[migration 0037 down] rows about to lose custom-course data:", pre.rows[0]);

  for (const [name] of COLUMNS) {
    await db.execute(sql.raw(`alter table plan_courses drop column if exists ${name}`));
    console.log(`[migration 0037 down] dropped plan_courses.${name} (if it existed)`);
  }

  const post = await db.execute(sql`
    select count(*) as remaining_custom_columns
    from information_schema.columns
    where table_name = 'plan_courses' and column_name like 'custom\\_%'
  `);
  console.log("[migration 0037 down] post-migration validation query result (count should be 0):");
  console.log(JSON.stringify(post.rows, null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0037] failed:", err);
    process.exit(1);
  });
