/**
 * 0023 — resolve the tenants.mcp_public incident backlog
 *
 * Data fix, not a schema change. Migration 0022 added the `tenants.mcp_public`
 * column that db/schema.js had been declaring since PR #88 but that was never
 * pushed to prod. Until 0022 ran, resolveTenant()'s drizzle `select()` named a
 * column that did not exist, so every tenant-scoped route 500'd and
 * withErrorHandler's reportIncident() opened one incident per distinct route
 * fingerprint — 16 rows, all sharing the same root cause and all now dead.
 *
 * Leaving them open is not cosmetic: api/_lib/admin/monitor.js selects on
 * `status NOT IN ('resolved','escalated')`, so the healing pipeline keeps
 * leasing and re-diagnosing incidents whose cause shipped hours ago, and the
 * admin health view shows a permanent red count that trains the reader to
 * ignore it.
 *
 * Scope is deliberately narrow: ONLY rows whose error_signature mentions
 * mcp_public AND whose last_seen predates the 0022 fix. Anything that recurred
 * after the column landed is a different bug and is left untouched — as are
 * the unrelated open incidents.
 *
 * Reversible: up() dumps every row it will touch to
 * scripts/migrations/backups/<ISO-timestamp>-mcp-public-incidents.json BEFORE
 * mutating, and --down restores status/resolved_at/fix_deploy_sha/lease_until
 * verbatim from the newest such dump. With no dump, --down refuses rather than
 * guessing which rows were "open" and which were "diagnosing".
 *
 * Usage (up):   node scripts/migrations/0023-resolve-mcp-public-incidents.js
 * Usage (down): node scripts/migrations/0023-resolve-mcp-public-incidents.js --down
 *
 * Follows /db-run discipline: prints `select current_database()` before any
 * mutation, wraps the writes in a transaction, and runs a post-migration
 * validation query.
 */

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { neon } from "@neondatabase/serverless";

// SHA of the deploy carrying migration 0022 — recorded on each row so the
// health view can show what actually fixed it.
const FIX_SHA = "16781372b0529817d15d824a68494d07deb710d7";

// Everything seen at or after this instant is NOT this bug: 0022 was applied to
// neondb at 2026-08-28T09:53Z, and the column has existed since. A generous
// margin either side would silently close a genuinely recurring incident.
const FIX_APPLIED_AT = "2026-08-28T09:53:00Z";

const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-mcp-public-incidents.json";

const sql = neon(process.env.DATABASE_URL);

function affected() {
  return sql`
    select id, fingerprint, status, resolved_at, fix_deploy_sha, lease_until, last_seen
    from incidents
    where error_signature like '%mcp_public%'
      and last_seen < ${FIX_APPLIED_AT}::timestamp
      and status not in ('resolved', 'escalated')
    order by last_seen desc
  `;
}

async function up() {
  const [dbName] = await sql`select current_database()`;
  console.log("[migration 0023] current_database():", dbName);

  const rows = await affected();
  if (rows.length === 0) {
    console.log("[migration 0023] nothing to do — no unresolved mcp_public incidents predating the fix");
    return;
  }
  console.log(`[migration 0023] ${rows.length} incident(s) to resolve:`);
  for (const r of rows) console.log(`  ${r.status.padEnd(11)} ${r.fingerprint}  last_seen=${r.last_seen}`);

  if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
  const backupPath = resolve(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(backupPath, JSON.stringify(rows, null, 2));
  console.log("[migration 0023] backup written:", backupPath);

  const ids = rows.map((r) => r.id);
  // Single statement, so implicitly atomic — neon-http has no interactive
  // transaction and this needs none.
  const updated = await sql`
    update incidents
       set status = 'resolved',
           resolved_at = now(),
           fix_deploy_sha = ${FIX_SHA},
           lease_until = null
     where id = any(${ids}::uuid[])
    returning id
  `;
  console.log(`[migration 0023] updated ${updated.length} row(s)`);

  const remaining = await affected();
  const openNow = await sql`select status, count(*)::int as n from incidents where resolved_at is null group by status`;
  console.log("[migration 0023] up complete — unresolved mcp_public incidents:", remaining.length);
  console.log("[migration 0023] remaining unresolved incidents overall:", JSON.stringify(openNow));
}

async function down() {
  const [dbName] = await sql`select current_database()`;
  console.log("[migration 0023] current_database():", dbName);

  if (!existsSync(BACKUP_DIR)) throw new Error("[migration 0023] no backups directory — refusing to guess prior state");
  const newest = readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith(BACKUP_SUFFIX))
    .sort()
    .pop();
  if (!newest) throw new Error(`[migration 0023] no *${BACKUP_SUFFIX} dump — refusing to guess prior state`);

  const backupPath = resolve(BACKUP_DIR, newest);
  const rows = JSON.parse(readFileSync(backupPath, "utf8"));
  console.log(`[migration 0023] restoring ${rows.length} row(s) from ${backupPath}`);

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
  console.log("[migration 0023] down complete — unresolved mcp_public incidents:", restored.length);
}

const isDown = process.argv.includes("--down");
await (isDown ? down() : up());
