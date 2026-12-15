#!/usr/bin/env node
// LinkedIn scheduling columns on growth_drafts — four nullable columns that
// only ever carry a value for kind='linkedin' rows.
//
// Why not a new social_posts table: growth_drafts already has kind='linkedin',
// subject, body, status (proposed|approved|dismissed), meta and decided_at, and
// /owner already renders and approves those rows (api/owner/growth.js's
// handleDraftDecide, src/components/ownerGrowth.jsx's ApprovalInbox). A parallel
// table would fork the approval surface for nothing.
//
// Who writes what — this split is the whole security argument:
//   scheduled_for                    ← a HUMAN, in /owner, after approving
//   published_at/external_id/publish_error ← scripts/social.mjs, LOCALLY
// Nothing in the deployed app writes any of them. The LinkedIn credential lives
// only in .env.local, exactly like the Gmail refresh token in
// scripts/outreach.mjs, so the deployed multi-tenant app still has no outbound
// capability and docs/growth-remaining-work.md's non-goal survives intact.
//
// Usage (up):      node scripts/migrations/0018-growth-drafts-scheduling.js
// Usage (down):    node scripts/migrations/0018-growth-drafts-scheduling.js --down
// Usage (restore): node scripts/migrations/0018-growth-drafts-scheduling.js --restore
//                  (re-applies up(), then restores the newest backup)
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, and a post-migration validation query after.
//
// DOWN-STEP DATA LOSS: dropping these columns discards the record of what was
// posted and when (published_at/external_id). That history is not reconstructable
// from LinkedIn, so down() dumps every row carrying publish state to a JSON
// backup immediately before dropping — same backup-then-restore discipline as
// migration 0016, except the snapshot is taken at drop time rather than at
// up() time, so it can never be stale. A down on a table where nothing has been
// published yet is lossless, and a second down() is a no-op.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const BACKUP_DIR = join(dirname(fileURLToPath(import.meta.url)), "backups");
const BACKUP_PREFIX = "growth-drafts-scheduling";
const COLUMNS = ["scheduled_for", "published_at", "external_id", "publish_error"];

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0018] current_database():", dbNameRows.rows[0]);

  await db.execute(sql`alter table growth_drafts add column if not exists scheduled_for timestamp`);
  await db.execute(sql`alter table growth_drafts add column if not exists published_at timestamp`);
  await db.execute(sql`alter table growth_drafts add column if not exists external_id text`);
  await db.execute(sql`alter table growth_drafts add column if not exists publish_error text`);

  // The publisher's work queue: approved, unpublished, due. Partial so the index
  // stays tiny no matter how many email/experiment drafts accumulate.
  await db.execute(sql`
    create index if not exists growth_drafts_publish_queue_idx
    on growth_drafts (scheduled_for)
    where kind = 'linkedin' and status = 'approved' and published_at is null
  `);

  console.log("[migration 0018] added scheduling columns to growth_drafts (or already existed)");

  const post = await db.execute(sql`
    select column_name, data_type, is_nullable
    from information_schema.columns
    where table_name = 'growth_drafts'
      and column_name in ('scheduled_for', 'published_at', 'external_id', 'publish_error')
    order by column_name
  `);
  console.log("[migration 0018] post-migration validation query result:");
  console.log(JSON.stringify(post.rows, null, 2));
}

async function down() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0018 down] current_database():", dbNameRows.rows[0]);

  // Which of the four are still there? A second `--down` after a completed one
  // must be a no-op, so the backup SELECT can only name columns that currently
  // exist — otherwise it throws "column does not exist" instead of doing
  // nothing, and the drops below (which are already `if exists`) never run.
  const columnRows = await db.execute(sql`
    select column_name from information_schema.columns where table_name = 'growth_drafts'
  `);
  const present = new Set(columnRows.rows.map((r) => r.column_name));
  const doomedColumns = COLUMNS.filter((c) => present.has(c));

  if (doomedColumns.length === 0) {
    console.log("[migration 0018 down] scheduling columns already absent — nothing to back up");
  } else {
    // Back up anything that would be destroyed. A row with every column null
    // loses nothing, so only rows that actually carry publish state are dumped.
    // sql.raw is safe here: the names come from the COLUMNS constant, filtered
    // against information_schema — never from input.
    const selectList = sql.raw(doomedColumns.join(", "));
    const nonNullClause = sql.raw(doomedColumns.map((c) => `${c} is not null`).join(" or "));
    const doomed = await db.execute(sql`
      select id, kind, status, ${selectList}
      from growth_drafts
      where ${nonNullClause}
      order by id
    `);

    if (doomed.rows.length > 0) {
      if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const file = join(BACKUP_DIR, `${stamp}-${BACKUP_PREFIX}.json`);
      writeFileSync(file, JSON.stringify(doomed.rows, null, 2), "utf8");
      console.log(`[migration 0018 down] backed up ${doomed.rows.length} row(s) to ${file}`);
    } else {
      console.log("[migration 0018 down] no publish state to back up — lossless drop");
    }
  }

  await db.execute(sql`drop index if exists growth_drafts_publish_queue_idx`);
  await db.execute(sql`alter table growth_drafts drop column if exists scheduled_for`);
  await db.execute(sql`alter table growth_drafts drop column if exists published_at`);
  await db.execute(sql`alter table growth_drafts drop column if exists external_id`);
  await db.execute(sql`alter table growth_drafts drop column if exists publish_error`);

  console.log("[migration 0018 down] dropped scheduling columns from growth_drafts");

  const post = await db.execute(sql`
    select column_name from information_schema.columns
    where table_name = 'growth_drafts'
      and column_name in ('scheduled_for', 'published_at', 'external_id', 'publish_error')
  `);
  console.log("[migration 0018 down] post-migration validation query result (should be empty):");
  console.log(JSON.stringify(post.rows, null, 2));
}

// Re-apply up() and then restore the newest backup. Reachable as `--restore`
// so the recovery path is exercisable rather than depending on the operator
// knowing the export name and module path — an unreachable restore is not a
// restore. It deliberately re-runs up() first: restoring into dropped columns
// would throw.
export async function restoreFromNewestBackup() {
  const db = getDb();
  if (!existsSync(BACKUP_DIR)) throw new Error("no backups directory — nothing to restore");
  const candidates = readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith(`-${BACKUP_PREFIX}.json`))
    .sort();
  const newest = candidates[candidates.length - 1];
  if (!newest) throw new Error(`no ${BACKUP_PREFIX} backup found — refusing to guess`);

  const rows = JSON.parse(readFileSync(join(BACKUP_DIR, newest), "utf8"));
  for (const row of rows) {
    await db.execute(sql`
      update growth_drafts set
        scheduled_for = ${row.scheduled_for},
        published_at = ${row.published_at},
        external_id = ${row.external_id},
        publish_error = ${row.publish_error}
      where id = ${row.id}
    `);
  }
  console.log(`[migration 0018 restore] restored ${rows.length} row(s) from ${newest}`);
}

const isDown = process.argv.includes("--down");
const isRestore = process.argv.includes("--restore");

(isRestore ? up().then(restoreFromNewestBackup) : isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0018] failed:", err);
    process.exit(1);
  });
