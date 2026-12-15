#!/usr/bin/env node
// Prospect-scout stage-1 split, curriculum columns — adds faculty /
// credit_system / total_credits / elective_credits / elective_share /
// constraint_complexity / buyer_hint to `prospect_scouts`. Supports the split
// of the single stage-1 scout into an Institution Scout (breadth) and a Track
// Miner (depth), .claude/agents/prospect-institution-scout.md and
// prospect-track-miner.md. See db/migrations/0023_prospect_scouts_curriculum.sql
// for the SQL and the per-column rationale.
//
// Additive only (no existing column altered/dropped) — safe without a
// maintenance window. Down-step drops the seven columns + index; nothing else
// reads them, and production spot_track never writes them, so the down-step is
// genuinely safe.
//
// Usage (up):   node scripts/migrations/0020-prospect-scouts-curriculum.js
// Usage (down): node scripts/migrations/0020-prospect-scouts-curriculum.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, and a post-migration validation query after.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const COLUMNS = [
  ["faculty", "varchar(255)"],
  ["credit_system", "varchar(32)"],
  ["total_credits", "real"],
  ["elective_credits", "real"],
  ["elective_share", "real"],
  ["constraint_complexity", "varchar(16)"],
  ["buyer_hint", "varchar(32)"],
];

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0020] current_database():", dbNameRows.rows[0]);

  // One guarded statement per column rather than a single DO block, so a
  // partially-applied migration (someone ran the .sql by hand first) still
  // converges instead of failing on the first already-present column.
  for (const [name, type] of COLUMNS) {
    await db.execute(
      sql`
        do $$
        begin
          if not exists (
            select 1 from information_schema.columns
            where table_name = 'prospect_scouts' and column_name = ${sql.raw(`'${name}'`)}
          ) then
            alter table prospect_scouts add column ${sql.raw(name)} ${sql.raw(type)};
          end if;
        end $$;
      `
    );
  }

  await db.execute(sql`
    create index if not exists prospect_scouts_mined_idx
      on prospect_scouts (elective_share)
      where elective_share is not null
  `);

  console.log("[migration 0020] added the seven curriculum columns + mined index (or already existed)");

  const post = await db.execute(sql`
    select column_name, data_type, is_nullable from information_schema.columns
    where table_name = 'prospect_scouts'
      and column_name in ('faculty', 'credit_system', 'total_credits', 'elective_credits',
                          'elective_share', 'constraint_complexity', 'buyer_hint')
    order by column_name
  `);
  console.log("[migration 0020] post-migration validation query result:");
  console.log(JSON.stringify(post.rows, null, 2));
}

async function down() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0020 down] current_database():", dbNameRows.rows[0]);

  await db.execute(sql`drop index if exists prospect_scouts_mined_idx`);
  await db.execute(sql`
    alter table prospect_scouts
      drop column if exists faculty,
      drop column if exists credit_system,
      drop column if exists total_credits,
      drop column if exists elective_credits,
      drop column if exists elective_share,
      drop column if exists constraint_complexity,
      drop column if exists buyer_hint
  `);
  console.log("[migration 0020 down] dropped the seven columns + index (if they existed)");

  const post = await db.execute(sql`
    select column_name from information_schema.columns
    where table_name = 'prospect_scouts'
      and column_name in ('faculty', 'credit_system', 'total_credits', 'elective_credits',
                          'elective_share', 'constraint_complexity', 'buyer_hint')
  `);
  console.log("[migration 0020 down] post-migration validation query result (should be empty):");
  console.log(JSON.stringify(post.rows, null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0020] failed:", err);
    process.exit(1);
  });
