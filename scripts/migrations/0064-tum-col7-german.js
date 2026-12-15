#!/usr/bin/env node
// 0064-tum-col7-german.js
//
// Fills the German texts of the 87 column-7 "Interdisciplinary Master Modules"
// added by migration 0063. 0063 inserted them with an i18n block carrying only
// the German name (`{"de":{"name":…}}`), so at locale "de" a student saw the
// German title over an English description/assessment. This writes the full
// `i18n.de` block from scripts/catalogues/{tum,tum-sandbox}.json — name (from
// the Modulhandbuch title, unchanged), desc, assessment and, where the English
// row has one, expectedKnowledge — into `courses.i18n`, the column
// /api/courses serves and src/App.jsx overlays via localizeEntity().
//
// Fill-only: a row is updated only while its i18n is EXACTLY the name-only
// block 0063 wrote. A row already holding the full block is left alone (re-run
// or 0063 run after this catalogue change — it reads the same JSON). Any other
// i18n value is foreign: the run REFUSES and writes nothing. A code with no row
// yet (0063 not run) is reported and skipped — 0063 will insert it with the full
// block already.
//
// Reversibility: because `up` only ever replaces the exact name-only block,
// `down` restoring `{"de":{"name":…}}` on rows that still hold this migration's
// block is the exact inverse for rows `up` filled (run it from the same
// catalogue state; rows 0063 inserted already-German become name-only). `up` also dumps the before-rows to
// scripts/migrations/backups/<ISO>-tum-col7-german.json before writing.
// Each direction is ONE statement (neon-http has no transactions); the
// statement re-checks the expected current value in its WHERE clause, so a
// concurrent edit is never overwritten.
//
// Usage (up):      node scripts/migrations/0064-tum-col7-german.js
// Usage (dry run): node scripts/migrations/0064-tum-col7-german.js --dry-run
// Usage (down):    node scripts/migrations/0064-tum-col7-german.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation and runs a post-migration validation query.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";
import { CODES, SLUGS } from "./0063-tum-col7-interdisciplinary.js";

const TAG = "[migration 0064]";

/** Order-insensitive JSON equality for i18n blocks (jsonb drops key order). */
export function sameJson(a, b) {
  const norm = (v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, norm(v[k])])
        )
      : v;
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/** Per code: the full German block from the catalogue and the name-only block 0063 wrote. Throws on a gap. */
export function wantedRows(slug, catalogue) {
  const byCode = new Map(catalogue.courses.map((c) => [c.code, c]));
  return CODES.map((code) => {
    const de = byCode.get(code)?.i18n?.de;
    if (!de?.name || !de.desc || !de.assessment)
      throw new Error(`${TAG} ${slug}.json: ${code} lacks German desc/assessment`);
    return { slug, code, i18n: { de }, prev: { de: { name: de.name } } };
  });
}

/** Sorts live rows ({slug, code, i18n}) into done / toUpdate / foreign, plus wanted codes with no row. */
export function classifyLive(wanted, live) {
  const key = (r) => `${r.slug}:${r.code}`;
  const liveBy = new Map(live.map((r) => [key(r), r]));
  const done = [];
  const toUpdate = [];
  const foreign = [];
  const missing = [];
  for (const w of wanted) {
    const r = liveBy.get(key(w));
    if (!r) missing.push(w);
    else if (sameJson(r.i18n, w.i18n)) done.push(w);
    else if (sameJson(r.i18n, w.prev)) toUpdate.push(w);
    else foreign.push({ ...w, live: r.i18n });
  }
  return { done, toUpdate, foreign, missing };
}

const codeList = () =>
  sql.join(
    CODES.map((c) => sql`${c}`),
    sql`, `
  );
const slugList = (slugs) =>
  sql.join(
    slugs.map((s) => sql`${s}`),
    sql`, `
  );

async function presentTenants(db) {
  const res = await db.execute(sql`select slug from tenants where slug in (${slugList(SLUGS)}) order by slug`);
  return res.rows.map((r) => r.slug);
}

async function liveRows(db, slugs) {
  const res = await db.execute(sql`
    select t.slug, c.code, c.i18n
    from courses c join tenants t on t.id = c.tenant_id
    where t.slug in (${slugList(slugs)}) and c.code in (${codeList()})
    order by t.slug, c.code
  `);
  return res.rows;
}

function loadCatalogue(slug) {
  return JSON.parse(readFileSync(resolve(`scripts/catalogues/${slug}.json`), "utf8"));
}

// One tenant-scoped UPDATE for every row; `from_i18n` must still match, so a
// re-run or a concurrent edit is a no-op for that row.
async function applyI18n(db, pairs) {
  const res = await db.execute(sql`
    update courses c set i18n = r.to_i18n
    from jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) as r(slug text, code text, from_i18n jsonb, to_i18n jsonb),
         tenants t
    where t.slug = r.slug and c.tenant_id = t.id and c.code = r.code and c.i18n = r.from_i18n
    returning c.code
  `);
  return res.rows.length;
}

function dumpBefore(rows) {
  const dir = resolve("scripts/migrations/backups");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const out = resolve(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-tum-col7-german.json`);
  writeFileSync(out, `${JSON.stringify(rows, null, 2)}\n`);
  console.log(`${TAG} dumped ${rows.length} before-row(s) to ${out}`);
}

async function up(db, wanted, dryRun) {
  const live = await liveRows(db, [...new Set(wanted.map((w) => w.slug))]);
  const { done, toUpdate, foreign, missing } = classifyLive(wanted, live);
  console.log(
    `${TAG} live rows: ${live.length}; already German: ${done.length}; to fill: ${toUpdate.length}; ` +
      `not inserted yet (run 0063): ${missing.length}`
  );
  if (foreign.length) {
    for (const f of foreign) console.log(`  FOREIGN ${f.slug} ${f.code} i18n=${JSON.stringify(f.live)}`);
    throw new Error(`${TAG} refusing — ${foreign.length} row(s) hold an unexpected i18n value; nothing written`);
  }
  if (dryRun || toUpdate.length === 0) return;
  dumpBefore(live.filter((r) => toUpdate.some((w) => w.slug === r.slug && w.code === r.code)));
  const n = await applyI18n(
    db,
    toUpdate.map((w) => ({ slug: w.slug, code: w.code, from_i18n: w.prev, to_i18n: w.i18n }))
  );
  console.log(`${TAG} updated: ${n}`);
}

async function down(db, wanted, dryRun) {
  const live = await liveRows(db, [...new Set(wanted.map((w) => w.slug))]);
  const { done } = classifyLive(wanted, live);
  console.log(`${TAG} rows holding this migration's German block: ${done.length} (to revert to name-only)`);
  if (dryRun || done.length === 0) return;
  const n = await applyI18n(
    db,
    done.map((w) => ({ slug: w.slug, code: w.code, from_i18n: w.i18n, to_i18n: w.prev }))
  );
  console.log(`${TAG} reverted: ${n}`);
}

async function run(direction, { dryRun = false } = {}) {
  const db = getDb();
  const dbName = await db.execute(sql`select current_database()`);
  console.log(`${TAG} current_database():`, dbName.rows[0]);
  console.log(`${TAG} direction: ${direction}${dryRun ? " (dry run)" : ""}`);

  const present = await presentTenants(db);
  if (!present.includes("tum")) throw new Error(`${TAG} no tenant row for slug "tum" — refusing`);
  for (const s of SLUGS) if (!present.includes(s)) console.warn(`${TAG} no tenant row for "${s}" — skipped`);
  const wanted = present.flatMap((slug) => wantedRows(slug, loadCatalogue(slug)));

  if (direction === "down") await down(db, wanted, dryRun);
  else await up(db, wanted, dryRun);
  if (dryRun) {
    console.log(`${TAG} --dry-run: nothing written`);
    return;
  }

  // Post-check: up → every live row holds the full German block; down → none does.
  const after = classifyLive(wanted, await liveRows(db, present));
  const liveCount = after.done.length + after.toUpdate.length + after.foreign.length;
  console.log(
    `${TAG} after: live=${liveCount} german=${after.done.length} name-only=${after.toUpdate.length} ` +
      `foreign=${after.foreign.length} missing=${after.missing.length}`
  );
  const ok = direction === "down" ? after.done.length === 0 : after.done.length === liveCount;
  if (!ok) throw new Error(`${TAG} validation FAILED`);
  console.log(`${TAG} validation OK`);
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const direction = process.argv.includes("--down") ? "down" : "up";
  run(direction, { dryRun: process.argv.includes("--dry-run") }).catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
