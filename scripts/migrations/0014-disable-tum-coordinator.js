#!/usr/bin/env node
// Security remediation — disables the public, token-gated coordinator
// dashboard for slug='tum' and expires its token.
//
// Why tum specifically: GET /api/coordinator?view=cohort returns per-student
// name, email, track, profile, EC total, submission status and at-risk flags
// behind a single per-tenant URL token that identifies no individual and
// cannot be revoked per holder. tum has coordinator_enabled=true and a token
// valid into 2027, but zero submissions and hideSubmit on — so the roster it
// would serve is empty today. That makes tum the one tenant where this
// capability can be withdrawn with no live user flow to break. tudelft is
// deliberately NOT touched: its coordinator dashboard is in real use (7
// submissions / 6 students), and disabling it here would be an outage.
//
// Reversible: up() dumps the three columns it changes to
// scripts/migrations/backups/<ISO-timestamp>-tum-coordinator.json BEFORE
// mutating, and --down restores from the newest such dump. With no dump,
// --down refuses rather than inventing an expiry — the operator's fallback is
// to rotate a fresh token from Admin -> Coordinator Workspace, which sets
// coordinator_enabled=true as a side effect (api/_lib/admin/coordinator.js).
//
// Usage (up):   node scripts/migrations/0014-disable-tum-coordinator.js
// Usage (down): node scripts/migrations/0014-disable-tum-coordinator.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, and a post-migration validation query after.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { eq, sql } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";

const SLUG = "tum";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-tum-coordinator.json";

// The exact set this migration reads, dumps, mutates, and restores — one
// definition so the backup can never drift from what gets written.
const COLUMNS = {
  slug: schema.tenants.slug,
  coordinatorEnabled: schema.tenants.coordinatorEnabled,
  coordinatorTokenExpiresAt: schema.tenants.coordinatorTokenExpiresAt,
  coordinatorTokenPrevExpiresAt: schema.tenants.coordinatorTokenPrevExpiresAt,
};

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0014] current_database():", dbNameRows.rows[0]);

  const [before] = await db.select(COLUMNS).from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  if (!before) {
    console.warn(`[migration 0014] no tenant row found for slug="${SLUG}" — nothing to do`);
    return;
  }
  console.log("[migration 0014] pre-change state:", JSON.stringify(before));

  if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = resolve(BACKUP_DIR, `${stamp}${BACKUP_SUFFIX}`);
  writeFileSync(outPath, `${JSON.stringify(before, null, 2)}\n`);
  console.log(`[migration 0014] dumped pre-change coordinator state to ${outPath}`);

  // Two independent locks on purpose. coordinator_enabled is checked BEFORE
  // the token in api/coordinator.js, so it alone closes the route; expiring
  // both token slots means even an accidental future re-enable cannot
  // resurrect the link that is already out there. The hashes are left in
  // place — they are one-way, and the next rotation overwrites them anyway.
  const past = new Date(Date.now() - 1000);
  await db
    .update(schema.tenants)
    .set({
      coordinatorEnabled: false,
      coordinatorTokenExpiresAt: past,
      coordinatorTokenPrevExpiresAt: past,
    })
    .where(eq(schema.tenants.slug, SLUG));

  const post = await db.select(COLUMNS).from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  console.log("[migration 0014] post-migration validation query result:");
  console.log(JSON.stringify(post, null, 2));
}

async function down() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0014 down] current_database():", dbNameRows.rows[0]);

  // ISO timestamps with ':'/'.' replaced by '-' still sort lexicographically
  // in chronological order, so the last entry is the most recent dump.
  const dumps = existsSync(BACKUP_DIR)
    ? readdirSync(BACKUP_DIR)
        .filter((f) => f.endsWith(BACKUP_SUFFIX))
        .sort()
    : [];
  if (dumps.length === 0) {
    console.error(
      "[migration 0014 down] no *-tum-coordinator.json dump under scripts/migrations/backups — refusing to " +
        "guess an expiry. To restore access, rotate a fresh token from Admin -> Coordinator Workspace; that " +
        "sets coordinator_enabled=true and issues a new link (the old plaintext token is unrecoverable by design)."
    );
    process.exit(1);
  }

  const restorePath = resolve(BACKUP_DIR, dumps[dumps.length - 1]);
  const saved = JSON.parse(readFileSync(restorePath, "utf-8"));
  await db
    .update(schema.tenants)
    .set({
      coordinatorEnabled: saved.coordinatorEnabled,
      coordinatorTokenExpiresAt: saved.coordinatorTokenExpiresAt ? new Date(saved.coordinatorTokenExpiresAt) : null,
      coordinatorTokenPrevExpiresAt: saved.coordinatorTokenPrevExpiresAt
        ? new Date(saved.coordinatorTokenPrevExpiresAt)
        : null,
    })
    .where(eq(schema.tenants.slug, SLUG));
  console.log(`[migration 0014 down] restored coordinator state from ${restorePath}`);

  const post = await db.select(COLUMNS).from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  console.log("[migration 0014 down] post-migration validation query result:");
  console.log(JSON.stringify(post, null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0014] failed:", err);
    process.exit(1);
  });
