#!/usr/bin/env node
// 0046-tum-wise-quarters.js
//
// Phase 0 of docs/plans/2026-10-04-phase1-modules-plan.md §3: TUM modules that
// TUMonline teaches in WiSe 2026/27 (public course REST, MSc Aerospace cv 5344,
// term 207 — docs/journal/2026-10-03-am-tum-timetable-live.md) but that our
// catalogue marks SoSe-only. Must run on prod BEFORE the 15 Oct timetable
// re-import: scripts/tum-timetable-fetch.mjs only collects times for modules
// whose quarters include 1, so until this runs their WiSe times are dropped.
//
// TUM `quarters` are plan semesters, season-symmetric:
//   [1,3] = WiSe, [2,4] = SoSe, [1,2,3,4] = both
//   (scripts/extract-tum-modulhandbuch.js FREQUENCY_TO_QUARTERS).
// Every change below is SoSe-only -> both: WiSe is added, the SoSe slots stay
// (no evidence they are dropped from SoSe, and removing a slot could
// invalidate a saved plan; adding one only adds legal placements).
//
// Applies to tenant `tum` and its sandbox clone `tum-sandbox`
// (scripts/catalogues/tum-sandbox.json: "Any /curriculum-data-fix on tum.json
// must be mirrored here"). scripts/catalogues/{tum,tum-sandbox}.json carry the
// same values (patched via scripts/catalogue-patch.mjs); this migration is what
// makes it live, since students are served from the `courses` table.
//
// Reversibility: `up` only rewrites a row whose quarters equal the exact old
// value and refuses (writes nothing) when any row holds a third value, so
// `down` — the same table swapped — restores the old values exactly. One
// UPDATE statement covers every row: neon-http has no transactions.
//
// Usage (up):      node scripts/migrations/0046-tum-wise-quarters.js
// Usage (dry run): node scripts/migrations/0046-tum-wise-quarters.js --dry-run
// Usage (down):    node scripts/migrations/0046-tum-wise-quarters.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation and runs a post-migration validation query.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TAG = "[migration 0046]";

export const SLUGS = ["tum", "tum-sandbox"];

// code -> old (SoSe-only) and new (WiSe + SoSe) quarters. Evidence per code:
// TUMonline WiSe 2026/27 class dates seen in the 2026-10-03 fetch. The first
// three are named in the journal above; the rest come from the founder's
// offline `scripts/tum-timetable-fetch.mjs --season-audit` run on 2026-10-06,
// which listed 13. MW1628 (Applied CFD) is deliberately NOT here: only its
// exercise (Übung) has WiSe dates, not the lecture. See the decision table in
// the PR description.
export const CHANGES = [
  { code: "ED110112", from: [2, 4], to: [1, 2, 3, 4] }, // Characterization of Composite Materials
  { code: "MW0305", from: [2, 4], to: [1, 2, 3, 4] }, // Experimental Fluid Mechanics
  { code: "MW1381", from: [2, 4], to: [1, 2, 3, 4] }, // Manufacturing Technologies for Composite Parts
  // --season-audit 2026-10-06
  { code: "CLA20221", from: [2, 4], to: [1, 2, 3, 4] }, // Acting under Ignorance (TUM course: Theorie und Praxis der Zukunftsforschung)
  { code: "ED110180", from: [2, 4], to: [1, 2, 3, 4] }, // Seminar on Hyperloop Technology
  { code: "ED130009", from: [2, 4], to: [1, 2, 3, 4] }, // System and Functional Safety
  { code: "ED150013", from: [2, 4], to: [1, 2, 3, 4] }, // Sustainable Mobile Powertrains
  { code: "ED150044", from: [2, 4], to: [1, 2, 3, 4] }, // Design of Electric Vehicles
  { code: "ED150046", from: [2, 4], to: [1, 2, 3, 4] }, // AV Dynamics
  { code: "MW0207", from: [2, 4], to: [1, 2, 3, 4] }, // Technology of Motorcycles
  { code: "MW1814", from: [2, 4], to: [1, 2, 3, 4] }, // Solarthermal Power Plants
  { code: "MW1869", from: [2, 4], to: [1, 2, 3, 4] }, // Lab Course Energy Systems for MSPE
  { code: "MW2323", from: [2, 4], to: [1, 2, 3, 4] }, // Computational Acoustics
  { code: "MW2349", from: [2, 4], to: [1, 2, 3, 4] }, // Business Excellence through Strategy, Leadership and Processes
  { code: "MW2414", from: [2, 4], to: [1, 2, 3, 4] }, // Computational Acoustics in Python
];

/** The value table for one direction: up = old -> new, down = new -> old. */
export function planFor(direction) {
  return CHANGES.map(({ code, from, to }) =>
    direction === "down" ? { code, from: to, to: from } : { code, from, to }
  );
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Sorts live rows ({slug, code, quarters}) against a plan. A row at the plan's
 * `from` is updated, one at `to` is already done, anything else is unexpected
 * (someone edited it — never overwritten). `missing` names `slug:code` pairs
 * with no row for a tenant in `presentSlugs`.
 */
export function classifyRows(plan, rows, presentSlugs = []) {
  const byCode = new Map(plan.map((p) => [p.code, p]));
  const toUpdate = [];
  const alreadyDone = [];
  const unexpected = [];
  for (const r of rows) {
    const p = byCode.get(r.code);
    if (!p) continue;
    if (same(r.quarters, p.from)) toUpdate.push(r);
    else if (same(r.quarters, p.to)) alreadyDone.push(r);
    else unexpected.push(r);
  }
  const seen = new Set(rows.map((r) => `${r.slug}:${r.code}`));
  const missing = presentSlugs.flatMap((s) => plan.map((p) => `${s}:${p.code}`).filter((k) => !seen.has(k)));
  return { toUpdate, alreadyDone, unexpected, missing };
}

async function presentTenants(db) {
  const res = await db.execute(
    sql`select slug from tenants where slug in (${sql.join(
      SLUGS.map((s) => sql`${s}`),
      sql`, `
    )}) order by slug`
  );
  return res.rows.map((r) => r.slug);
}

async function liveRows(db) {
  const res = await db.execute(sql`
    select t.slug, c.code, c.quarters
    from courses c
    join tenants t on t.id = c.tenant_id
    where t.slug in (${sql.join(
      SLUGS.map((s) => sql`${s}`),
      sql`, `
    )})
      and c.code in (${sql.join(
        CHANGES.map((c) => sql`${c.code}`),
        sql`, `
      )})
    order by t.slug, c.code
  `);
  return res.rows;
}

function printRows(label, rows) {
  console.log(`${TAG} ${label}:`);
  for (const r of rows)
    console.log(`  ${r.slug.padEnd(12)} ${r.code.padEnd(9)} quarters=${JSON.stringify(r.quarters)}`);
}

async function run(direction, { dryRun = false } = {}) {
  const db = getDb();
  const dbName = await db.execute(sql`select current_database()`);
  console.log(`${TAG} current_database():`, dbName.rows[0]);
  console.log(`${TAG} direction: ${direction}${dryRun ? " (dry run)" : ""}`);

  const present = await presentTenants(db);
  if (!present.includes("tum")) throw new Error(`${TAG} no tenant row for slug "tum" — refusing`);
  for (const s of SLUGS) if (!present.includes(s)) console.warn(`${TAG} no tenant row for "${s}" — skipped`);

  const plan = planFor(direction);
  const before = await liveRows(db);
  printRows("before", before);

  const { toUpdate, alreadyDone, unexpected, missing } = classifyRows(plan, before, present);
  if (missing.length) throw new Error(`${TAG} course rows missing, nothing written: ${missing.join(", ")}`);
  if (unexpected.length) {
    printRows("UNEXPECTED (neither old nor new value)", unexpected);
    throw new Error(`${TAG} refusing — ${unexpected.length} row(s) hold a third value; nothing written`);
  }
  console.log(`${TAG} to update: ${toUpdate.length}, already done: ${alreadyDone.length}`);
  if (dryRun) {
    console.log(`${TAG} --dry-run: nothing written`);
    return;
  }

  if (toUpdate.length) {
    const want = new Map(plan.map((p) => [p.code, p]));
    // One statement for every row (neon-http has no transactions). Tenant-scoped
    // through the slug join; `c.quarters = v.old_q` makes a re-run a no-op and
    // never touches a row someone edited in between.
    await db.execute(sql`
      update courses c
      set quarters = v.new_q
      from (values ${sql.join(
        toUpdate.map(
          (r) =>
            sql`(${r.slug}, ${r.code}, ${JSON.stringify(want.get(r.code).from)}::jsonb, ${JSON.stringify(
              want.get(r.code).to
            )}::jsonb)`
        ),
        sql`, `
      )}) as v(slug, code, old_q, new_q), tenants t
      where t.slug = v.slug
        and c.tenant_id = t.id
        and c.code = v.code
        and c.quarters = v.old_q
    `);
  }

  // Post-check: every (tenant, code) pair now holds the target value.
  const after = await liveRows(db);
  printRows("after", after);
  const check = classifyRows(plan, after, present);
  const expected = present.length * plan.length;
  if (check.alreadyDone.length !== expected || check.toUpdate.length || check.unexpected.length || check.missing.length)
    throw new Error(
      `${TAG} validation FAILED — ${check.alreadyDone.length}/${expected} rows at the target value; ` +
        `not taken: ${[...check.toUpdate, ...check.unexpected].map((r) => `${r.slug}:${r.code}`).join(", ") || "-"}`
    );
  console.log(`${TAG} validation OK — ${check.alreadyDone.length}/${expected} rows at the ${direction} value`);
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const direction = process.argv.includes("--down") ? "down" : "up";
  run(direction, { dryRun: process.argv.includes("--dry-run") }).catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
