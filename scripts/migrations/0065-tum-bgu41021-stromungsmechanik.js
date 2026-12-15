#!/usr/bin/env node
// 0065-tum-bgu41021-stromungsmechanik.js
//
// Puts "Strömungsmechanik" back into the German description of BGU41021
// (Advanced Fluid Mechanics). #245 wrote it as "Fluidmechanik" three times only
// because more mentions of the compound stopped the search decompounder
// splitting it; the decompounder no longer depends on that count
// (src/lib/search/decompound.js), so the catalogue says the usual German term
// again. This carries the same edit into `courses.i18n`, the column
// /api/courses serves.
//
// Scope: `i18n.de.desc` of BGU41021 on tenants tum and tum-sandbox, nothing
// else. The new text is read from scripts/catalogues/<slug>.json; the old text
// is that with "Strömungsmechanik" -> "Fluidmechanik", and the script refuses
// unless the round trip is exact.
//
// Per row:
//   - desc is the old wording -> updated (up) / left alone (down)
//   - desc is the new wording -> left alone (up) / restored (down)
//   - no German desc yet      -> skipped: migration 0064 has not filled this
//                                row, and reads the same catalogue, so it will
//                                write the new wording itself
//   - anything else           -> REFUSES, nothing written
// Run order with 0064: if 0064 already ran, run this before re-running 0064 —
// 0064 compares the whole i18n block and treats an un-migrated BGU41021 row
// as foreign.
//
// Each direction is ONE statement (neon-http has no transactions); its WHERE
// clause re-checks the expected current desc, so a concurrent edit is never
// overwritten and a re-run is a no-op. `up` dumps the before-rows to
// scripts/migrations/backups/<ISO>-tum-bgu41021-stromungsmechanik.json first.
//
// Usage (up):      node scripts/migrations/0065-tum-bgu41021-stromungsmechanik.js
// Usage (dry run): node scripts/migrations/0065-tum-bgu41021-stromungsmechanik.js --dry-run
// Usage (down):    node scripts/migrations/0065-tum-bgu41021-stromungsmechanik.js --down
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

const TAG = "[migration 0065]";
export const CODE = "BGU41021";
export const SLUGS = ["tum", "tum-sandbox"];
const NEW_TERM = "Strömungsmechanik";
const OLD_TERM = "Fluidmechanik";

/** The old and new German desc for one catalogue. Throws unless the swap round-trips exactly. */
export function wording(slug, catalogue) {
  const next = catalogue.courses.find((c) => c.code === CODE)?.i18n?.de?.desc;
  if (!next) throw new Error(`${TAG} ${slug}.json: ${CODE} has no German desc`);
  const prev = next.replaceAll(NEW_TERM, OLD_TERM);
  if (prev === next || prev.replaceAll(OLD_TERM, NEW_TERM) !== next || next.includes(OLD_TERM)) {
    throw new Error(`${TAG} ${slug}.json: ${CODE} desc does not round-trip ${OLD_TERM} <-> ${NEW_TERM}`);
  }
  return { slug, prev, next };
}

/** Sorts live rows ({slug, desc}) against the wanted wording: done / toUpdate / unfilled / foreign. */
export function classify(wanted, live) {
  const out = { done: [], toUpdate: [], unfilled: [], foreign: [] };
  for (const w of wanted) {
    const row = live.find((r) => r.slug === w.slug);
    if (!row) continue;
    if (row.desc === w.next) out.done.push(w);
    else if (row.desc === w.prev) out.toUpdate.push(w);
    else if (row.desc == null) out.unfilled.push(w);
    else out.foreign.push({ ...w, live: row.desc });
  }
  return out;
}

const slugList = (slugs) =>
  sql.join(
    slugs.map((s) => sql`${s}`),
    sql`, `
  );

async function liveRows(db) {
  const res = await db.execute(sql`
    select t.slug, c.i18n->'de'->>'desc' as desc, c.i18n
    from courses c join tenants t on t.id = c.tenant_id
    where t.slug in (${slugList(SLUGS)}) and c.code = ${CODE}
    order by t.slug
  `);
  return res.rows;
}

// One tenant-scoped UPDATE; `from_desc` must still match.
async function applyDesc(db, pairs) {
  const res = await db.execute(sql`
    update courses c set i18n = jsonb_set(c.i18n, '{de,desc}', to_jsonb(r.to_desc))
    from jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) as r(slug text, from_desc text, to_desc text),
         tenants t
    where t.slug = r.slug and c.tenant_id = t.id and c.code = ${CODE}
      and c.i18n->'de'->>'desc' = r.from_desc
    returning t.slug
  `);
  return res.rows.length;
}

function dumpBefore(rows) {
  const dir = resolve("scripts/migrations/backups");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const out = resolve(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-tum-bgu41021-stromungsmechanik.json`);
  writeFileSync(out, `${JSON.stringify(rows, null, 2)}\n`);
  console.log(`${TAG} dumped ${rows.length} before-row(s) to ${out}`);
}

async function run(direction, { dryRun = false } = {}) {
  const db = getDb();
  const dbName = await db.execute(sql`select current_database()`);
  console.log(`${TAG} current_database():`, dbName.rows[0]);
  console.log(`${TAG} direction: ${direction}${dryRun ? " (dry run)" : ""}`);

  const live = await liveRows(db);
  if (!live.some((r) => r.slug === "tum")) throw new Error(`${TAG} no ${CODE} row on tenant "tum" — refusing`);
  const wanted = SLUGS.filter((slug) => live.some((r) => r.slug === slug)).map((slug) =>
    wording(slug, JSON.parse(readFileSync(resolve(`scripts/catalogues/${slug}.json`), "utf8")))
  );
  const before = classify(wanted, live);
  console.log(
    `${TAG} rows: ${live.length}; new wording: ${before.done.length}; old wording: ${before.toUpdate.length}; ` +
      `no German desc (0064 not run): ${before.unfilled.length}`
  );
  if (before.foreign.length) {
    for (const f of before.foreign) console.log(`  FOREIGN ${f.slug} desc=${JSON.stringify(f.live).slice(0, 120)}…`);
    throw new Error(`${TAG} refusing — ${before.foreign.length} row(s) hold an unexpected desc; nothing written`);
  }

  const todo = direction === "down" ? before.done : before.toUpdate;
  if (dryRun) {
    console.log(
      `${TAG} --dry-run: would ${direction === "down" ? "restore" : "update"} ${todo.length}; nothing written`
    );
    return;
  }
  if (todo.length) {
    if (direction === "up") dumpBefore(live.filter((r) => todo.some((w) => w.slug === r.slug)));
    const pairs = todo.map((w) =>
      direction === "down"
        ? { slug: w.slug, from_desc: w.next, to_desc: w.prev }
        : { slug: w.slug, from_desc: w.prev, to_desc: w.next }
    );
    console.log(`${TAG} ${direction === "down" ? "restored" : "updated"}: ${await applyDesc(db, pairs)}`);
  }

  // Post-check: up → no row left on the old wording; down → none on the new.
  const after = classify(wanted, await liveRows(db));
  console.log(
    `${TAG} after: new=${after.done.length} old=${after.toUpdate.length} ` +
      `unfilled=${after.unfilled.length} foreign=${after.foreign.length}`
  );
  const ok = after.foreign.length === 0 && (direction === "down" ? after.done.length : after.toUpdate.length) === 0;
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
