/**
 * 0024 — resolve the 2026-08-19 incident backlog
 *
 * Data fix, not a schema change. Seven incidents have sat unresolved since
 * 2026-08-19. Both causes shipped a fix that same day; nothing has recurred in
 * the nine days since, and each was re-verified against prod on 2026-08-28
 * before this migration was written.
 *
 * Cluster A — 6 rows, deploy b59a347, 07:44–07:46Z, "deploy"/high.
 *   Schema drift: db/schema.js declared memberships.track_code and
 *   professions.{esco_uri,skills_meta,postings_count,postings_checked_at} that
 *   had never been pushed, so drizzle's select() named columns the database did
 *   not have and /api/submissions/*, /api/admin/dashboard and
 *   /api/professions-lookup all 500'd. Fixed by 70f6859
 *   (scripts/migrations/0019-schema-drift-backfill.js).
 *   Verified 2026-08-28: every one of those columns is PRESENT in neondb, and
 *   `node scripts/schema-drift.mjs` reports no drift.
 *
 * Cluster B — 1 row, deploy c5a28b1, 17:21Z, "backend"/low, /api/admin/institution.
 *   Postgres 42703: getPpdAdherenceByTrackProfile's ORDER BY referenced the
 *   output aliases `within_band` and `plans` inside an expression, which is
 *   only legal as bare names. Fixed by 45406d9, which wraps the aggregate in a
 *   `SELECT * FROM (...) banded` subquery.
 *   Verified 2026-08-28: the current query shape, run against prod with the
 *   incident's own params (tenant 1, min 4, max 12, k 5), returns
 *   {ASM, DSS, plans: 93, within_band: 29, avg_ppd_ec: 2.3} — no error.
 *
 * Same rationale as 0023: api/_lib/admin/monitor.js selects on
 * `status NOT IN ('resolved','escalated')`, so a stale open incident is not
 * inert — the healing pipeline keeps leasing and re-diagnosing it, and the
 * admin health view carries a permanent red count that trains the reader to
 * ignore genuine ones.
 *
 * Targets an explicit fingerprint list rather than a LIKE pattern or a date
 * range: these seven were each read and confirmed dead by hand, and a pattern
 * would quietly sweep up an eighth that nobody looked at.
 *
 * Usage (up):   node scripts/migrations/0024-resolve-2026-08-19-incident-backlog.js
 * Usage (down): node scripts/migrations/0024-resolve-2026-08-19-incident-backlog.js --down
 *
 * Reversible: up() dumps every row it will touch to
 * scripts/migrations/backups/<ISO-timestamp>-2026-08-19-incidents.json BEFORE
 * mutating, and --down restores status/resolved_at/fix_deploy_sha/lease_until
 * verbatim. With no dump, --down refuses rather than guessing prior state.
 *
 * Follows /db-run discipline: prints `select current_database()` before any
 * mutation and runs a post-migration validation query.
 */

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { neon } from "@neondatabase/serverless";

const CLUSTERS = [
  {
    name: "A — schema drift (memberships.track_code, professions.*)",
    fixSha: "70f685928058fd54164199df9551cf1e3939033b",
    fingerprints: [
      "6fc395a9a9a71ad1",
      "7339ff78e6667112",
      "6db7c52ef8f2d833",
      "5afd5dc28211eece",
      "26e4785bef42ea71",
      "6756dedb4a8c4206",
    ],
  },
  {
    name: "B — 42703 ORDER BY output alias in getPpdAdherenceByTrackProfile",
    fixSha: "45406d903b47f9bbfb93c1c32a4525841bb6ed2e",
    fingerprints: ["adf46ef52ce66788"],
  },
];

const ALL_FINGERPRINTS = CLUSTERS.flatMap((c) => c.fingerprints);
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-2026-08-19-incidents.json";

const sql = neon(process.env.DATABASE_URL);

function affected() {
  return sql`
    select id, fingerprint, status, resolved_at, fix_deploy_sha, lease_until, last_seen
    from incidents
    where fingerprint = any(${ALL_FINGERPRINTS})
      and status not in ('resolved', 'escalated')
    order by last_seen desc
  `;
}

async function up() {
  const [dbName] = await sql`select current_database()`;
  console.log("[migration 0024] current_database():", dbName);

  const rows = await affected();
  if (rows.length === 0) {
    console.log("[migration 0024] nothing to do — all seven already resolved");
    return;
  }
  console.log(`[migration 0024] ${rows.length} incident(s) to resolve:`);
  for (const r of rows) console.log(`  ${r.status.padEnd(11)} ${r.fingerprint}  last_seen=${r.last_seen}`);

  if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
  const backupPath = resolve(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(backupPath, JSON.stringify(rows, null, 2));
  console.log("[migration 0024] backup written:", backupPath);

  // Per-cluster so fix_deploy_sha points at the commit that actually fixed
  // that cause — a single blanket SHA would misattribute six of the seven.
  for (const cluster of CLUSTERS) {
    const updated = await sql`
      update incidents
         set status = 'resolved',
             resolved_at = now(),
             fix_deploy_sha = ${cluster.fixSha},
             lease_until = null
       where fingerprint = any(${cluster.fingerprints})
         and status not in ('resolved', 'escalated')
      returning fingerprint
    `;
    console.log(`[migration 0024] cluster ${cluster.name}: ${updated.length} row(s)`);
  }

  const remaining = await affected();
  const openNow = await sql`select status, count(*)::int as n from incidents where resolved_at is null group by status`;
  console.log("[migration 0024] up complete — targeted incidents still unresolved:", remaining.length);
  console.log("[migration 0024] remaining unresolved incidents overall:", JSON.stringify(openNow));
}

async function down() {
  const [dbName] = await sql`select current_database()`;
  console.log("[migration 0024] current_database():", dbName);

  if (!existsSync(BACKUP_DIR)) throw new Error("[migration 0024] no backups directory — refusing to guess prior state");
  const newest = readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith(BACKUP_SUFFIX))
    .sort()
    .pop();
  if (!newest) throw new Error(`[migration 0024] no *${BACKUP_SUFFIX} dump — refusing to guess prior state`);

  const backupPath = resolve(BACKUP_DIR, newest);
  const rows = JSON.parse(readFileSync(backupPath, "utf8"));
  console.log(`[migration 0024] restoring ${rows.length} row(s) from ${backupPath}`);

  for (const r of rows) {
    await sql`
      update incidents
         set status = ${r.status},
             resolved_at = ${r.resolved_at},
             fix_deploy_sha = ${r.fix_deploy_sha},
             lease_until = ${r.lease_until}
       where id = ${r.id}::uuid
    `;
  }

  const restored = await affected();
  console.log("[migration 0024] down complete — targeted incidents unresolved again:", restored.length);
}

const isDown = process.argv.includes("--down");
await (isDown ? down() : up());
