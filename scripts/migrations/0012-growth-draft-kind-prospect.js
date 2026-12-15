#!/usr/bin/env node
// Adds 'prospect' to growth_draft_kind — the growth agent's new
// research_prospects/propose_prospect tools (api/_lib/growthTools.js)
// propose candidate universities the same way it proposes email/linkedin
// drafts: a growth_drafts row, status='proposed', human-approval-gated.
// Reuses the existing table + meta jsonb rather than a new one (see
// docs/archive/growth-engine-plan.md's Phase E notes).
//
// Postgres can't DROP a single enum value, so --down does the standard
// rename dance: reclassify any 'prospect' rows to 'experiment' (LOSSY —
// those drafts lose their distinct kind, though their `meta.type` field
// still says "prospect" if anyone needs to recover the intent), rebuild
// the type without 'prospect', restore the column.
//
// Usage (up):   node scripts/migrations/0012-growth-draft-kind-prospect.js
// Usage (down): node scripts/migrations/0012-growth-draft-kind-prospect.js --down

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0012] current_database():", dbNameRows.rows[0]);

  // ALTER TYPE ... ADD VALUE cannot run inside a transaction block together
  // with a statement that uses the new value — this script's runner issues
  // bare (non-transactional) statements, so this is safe as its own call.
  await db.execute(sql`alter type growth_draft_kind add value if not exists 'prospect'`);

  console.log("[migration 0012] added 'prospect' to growth_draft_kind");

  const post = await db.execute(sql`
    select enumlabel from pg_enum
    where enumtypid = 'growth_draft_kind'::regtype
    order by enumsortorder
  `);
  console.log("[migration 0012] post-migration validation query result:");
  console.log(JSON.stringify(post.rows, null, 2));
}

async function down() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0012 down] current_database():", dbNameRows.rows[0]);

  console.log("[migration 0012 down] WARNING: reclassifying any 'prospect' drafts to 'experiment' (lossy)");
  await db.execute(sql`update growth_drafts set kind = 'experiment' where kind = 'prospect'`);
  await db.execute(sql`alter type growth_draft_kind rename to growth_draft_kind_old`);
  await db.execute(sql`create type growth_draft_kind as enum ('email', 'linkedin', 'experiment')`);
  await db.execute(sql`
    alter table growth_drafts
    alter column kind type growth_draft_kind
    using kind::text::growth_draft_kind
  `);
  await db.execute(sql`drop type growth_draft_kind_old`);

  console.log("[migration 0012 down] removed 'prospect' from growth_draft_kind (rebuilt the type)");

  const post = await db.execute(sql`
    select enumlabel from pg_enum
    where enumtypid = 'growth_draft_kind'::regtype
    order by enumsortorder
  `);
  console.log("[migration 0012 down] post-migration validation query result:");
  console.log(JSON.stringify(post.rows, null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0012] failed:", err);
    process.exit(1);
  });
