#!/usr/bin/env node
// Clears the suggestion engine's learned keyword→course weights on tudelft-ide.
// All 20 rows were written by test plans during the 2026-09-27 IDE acceptance
// run; those plans are gone (0 plans on the tenant), but the counters stay
// because nothing ever decrements plan_count. Left in place they tilt real IDE
// students' AI suggestions toward "service"/"designer" and show on the admin.
//
// Data-only, one tenant. The up-step writes the rows to a JSON backup before
// deleting them; the down-step re-inserts that backup.
//
// Usage (up):   node scripts/migrations/0043-tudelft-ide-clear-test-affinity.js
// Usage (down): node scripts/migrations/0043-tudelft-ide-clear-test-affinity.js --down

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { neon } from "@neondatabase/serverless";

const SLUG = "tudelft-ide";
const BACKUP = "scripts/migrations/backups/0043-tudelft-ide-affinity.json";

const sql = neon(process.env.DATABASE_URL);

async function tenantId() {
  const [t] = await sql`select id from tenants where slug = ${SLUG}`;
  if (!t) throw new Error(`tenant ${SLUG} not found`);
  return t.id;
}

async function count(tid) {
  const [r] = await sql`select count(*)::int n from course_keyword_affinity where tenant_id = ${tid}`;
  return r.n;
}

async function up() {
  console.log("[migration 0043] current_database():", (await sql`select current_database()`)[0]);
  const tid = await tenantId();
  const [{ n: plans }] = await sql`select count(*)::int n from plans where tenant_id = ${tid}`;
  // The whole premise is "no real plan trained these rows". Refuse once students exist.
  if (plans > 0) throw new Error(`${SLUG} now has ${plans} plan(s); refusing to clear learned weights`);

  const rows = await sql`select * from course_keyword_affinity where tenant_id = ${tid} order by id`;
  if (rows.length === 0) {
    console.log("[migration 0043] nothing to clear (already applied)");
    return;
  }
  const ids = rows.map((r) => r.id);
  if (existsSync(BACKUP)) {
    // A stale backup must cover every row we delete, or down() could not restore them.
    const saved = new Set(JSON.parse(readFileSync(BACKUP, "utf8")).map((r) => r.id));
    if (!ids.every((id) => saved.has(id))) throw new Error(`${BACKUP} does not cover the rows to delete`);
  } else {
    mkdirSync("scripts/migrations/backups", { recursive: true });
    writeFileSync(BACKUP, JSON.stringify(rows, null, 2));
    console.log(`[migration 0043] backed up ${rows.length} rows to ${BACKUP}`);
  }
  // Delete exactly the backed-up ids in one statement (atomic).
  await sql`delete from course_keyword_affinity where tenant_id = ${tid} and id = any(${ids})`;
  const after = await count(tid);
  console.log(`[migration 0043] after: ${after} rows on ${SLUG} (was ${rows.length})`);
  if (after !== 0) throw new Error(`expected 0 rows left on ${SLUG}, found ${after}`);
}

async function down() {
  console.log("[migration 0043] current_database():", (await sql`select current_database()`)[0]);
  const tid = await tenantId();
  const rows = JSON.parse(readFileSync(BACKUP, "utf8"));
  const queries = rows.map(
    (r) => sql`insert into course_keyword_affinity
      (id, tenant_id, course_code, keyword, plan_count, suggested_count, accepted_count, updated_at)
      values (${r.id}, ${tid}, ${r.course_code}, ${r.keyword}, ${r.plan_count}, ${r.suggested_count},
              ${r.accepted_count}, ${r.updated_at})
      on conflict do nothing`
  );
  await sql.transaction(queries);
  console.log(`[migration 0043] restored; now ${await count(tid)} rows on ${SLUG}`);
}

(process.argv.includes("--down") ? down() : up()).catch((e) => {
  console.error(e);
  process.exit(1);
});
