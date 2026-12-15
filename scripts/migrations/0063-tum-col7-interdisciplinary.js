#!/usr/bin/env node
// 0063-tum-col7-interdisciplinary.js
// (Renumbered from 0047 on 2026-10-09: 0047-0062 are taken by stacked unmerged branches.
// Already applied to prod as 0047; re-running is idempotent.)
//
// Adds the "Interdisciplinary Master Modules | Interdisziplinäre Mastermodule"
// of column 7 (Säule 7 "Ingenieurwissenschaftliche Flexibilisierung", FPSO
// MSc Aerospace 22.02.2024) to the `courses` table. Source: Modulhandbuch
// MSc Aerospace SPO-2024/01, generated 2026-01-26, pp. 542-764 (index pp. 10-14,
// 89 modules). 87 are added here; skipped:
//   - ME522: already in the catalogue (category ergaenzungen) — left untouched.
//   - CH0215: its Modulhandbuch page (556) is empty — no ECTS, no frequency.
//
// Shape mirrors the existing column-7 rows (e.g. MW2463): category
// "mastermodule", no tracks (courseModuleColumn maps a track-less
// mastermodule to the FLEX column), type "elective", tags
// ["core-module","free-elective"]. The row data is read from
// scripts/catalogues/{tum,tum-sandbox}.json, where the same 87 entries were
// appended with `node scripts/catalogue-patch.mjs <slug> --add`.
//
// Applies to tenant `tum` and its sandbox clone `tum-sandbox` (the sandbox
// catalogue says every /curriculum-data-fix on tum.json is mirrored there).
//
// Reversibility: `up` inserts only codes that have no row yet and REFUSES
// (writes nothing) if any of the 87 codes already has a row that is not this
// migration's own (different name/ec/category) — so after a successful `up`
// every row for these codes in these tenants was created by it, and `down`
// deleting them is the exact inverse. `down` refuses while any saved plan or
// course_details row references one of the codes, rather than orphaning it.
// Each direction is ONE statement (neon-http has no transactions).
//
// Usage (up):      node scripts/migrations/0063-tum-col7-interdisciplinary.js
// Usage (dry run): node scripts/migrations/0063-tum-col7-interdisciplinary.js --dry-run
// Usage (down):    node scripts/migrations/0063-tum-col7-interdisciplinary.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation and runs a post-migration validation query.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TAG = "[migration 0063]";

export const SLUGS = ["tum", "tum-sandbox"];

// Modulhandbuch order. IN2246, IN2345, IN3150 ("irregularly") and WI001180
// (no frequency stated) carry quarters [1,2,3,4] — the catalogue's existing
// convention for a module with no usable frequency.
export const CODES = [
  "AR30453",
  "BGU41021",
  "BV010010",
  "BV010023",
  "ED130006",
  "ED130013",
  "CH3094",
  "CH3095",
  "CIT4310006",
  "CIT4430010",
  "EI04004",
  "EI04016",
  "EI0472",
  "EI0611",
  "EI0620",
  "EI0709",
  "EI70120",
  "EI70140",
  "EI71026",
  "EI71107",
  "EI7210",
  "EI7310",
  "EI7384",
  "EI74371",
  "BGU31006",
  "BGU48036",
  "ED110014",
  "ED110040",
  "ED110156",
  "ED110167",
  "ED110170",
  "ED110172",
  "ED110183",
  "EI7342",
  "SOT86081",
  "CIT433037",
  "IN0008",
  "IN1503",
  "IN2005",
  "IN2031",
  "IN2067",
  "IN2080",
  "IN2133",
  "IN2138",
  "IN2141",
  "IN2147",
  "IN2222",
  "IN2246",
  "IN2247",
  "IN2259",
  "IN2293",
  "IN2298",
  "IN2305",
  "IN2309",
  "IN2345",
  "IN2346",
  "IN2383",
  "IN2406",
  "IN3150",
  "MA8113",
  "ME0012",
  "ME312",
  "ME562",
  "PH0003",
  "PH0020",
  "PH2035",
  "PH2046",
  "PH2047",
  "PH2050",
  "PH2051",
  "PH2058",
  "PH2073",
  "PH2074",
  "PH2080",
  "WI000231",
  "MGT001348",
  "MGT001410",
  "WIB04004",
  "WI000091",
  "WI000219_E",
  "WI001083",
  "WI001121",
  "WI001129",
  "WI001131",
  "WI001137",
  "WI001180",
  "WI001284",
];

/** Catalogue entries for CODES, as `courses` rows for one tenant slug. Throws if any code is missing. */
export function rowsFor(slug, catalogue) {
  const byCode = new Map(catalogue.courses.map((c) => [c.code, c]));
  const missing = CODES.filter((code) => !byCode.has(code));
  if (missing.length) throw new Error(`${TAG} ${slug}.json lacks ${missing.join(", ")}`);
  return CODES.map((code) => {
    const c = byCode.get(code);
    return {
      slug,
      code,
      name: c.name,
      ec: c.ec,
      quarters: c.quarters,
      span: c.span,
      type: c.type,
      category: c.category,
      tracks: c.tracks,
      tags: c.tags || [],
      prereqs: c.prereqs || [],
      desc: c.desc ?? null,
      assessment: c.assessment ?? null,
      expected_knowledge: c.expectedKnowledge ?? null,
      i18n: c.i18n ?? null,
    };
  });
}

/**
 * Sorts live rows ({slug, code, name, ec, category}) against the wanted rows.
 * A live row matching name/ec/category is this migration's own (re-run);
 * anything else is foreign and must never be overwritten or later deleted.
 */
export function classifyLive(wanted, live) {
  const key = (r) => `${r.slug}:${r.code}`;
  const want = new Map(wanted.map((w) => [key(w), w]));
  const own = [];
  const foreign = [];
  for (const r of live) {
    const w = want.get(key(r));
    if (!w) continue;
    if (r.name === w.name && Number(r.ec) === w.ec && r.category === w.category) own.push(r);
    else foreign.push(r);
  }
  const present = new Set(live.map(key));
  const toInsert = wanted.filter((w) => !present.has(key(w)));
  return { own, foreign, toInsert };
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
    select t.slug, c.code, c.name, c.ec, c.category, c.tracks_codes
    from courses c join tenants t on t.id = c.tenant_id
    where t.slug in (${slugList(slugs)}) and c.code in (${codeList()})
    order by t.slug, c.code
  `);
  return res.rows;
}

function loadCatalogue(slug) {
  return JSON.parse(readFileSync(resolve(`scripts/catalogues/${slug}.json`), "utf8"));
}

async function up(db, present, dryRun) {
  const wanted = present.flatMap((slug) => rowsFor(slug, loadCatalogue(slug)));
  const before = await liveRows(db, present);
  const { own, foreign, toInsert } = classifyLive(wanted, before);
  console.log(`${TAG} before: ${before.length} row(s) for these codes; already ours: ${own.length}`);
  if (foreign.length) {
    for (const r of foreign) console.log(`  FOREIGN ${r.slug} ${r.code} ${r.name} ec=${r.ec} category=${r.category}`);
    throw new Error(
      `${TAG} refusing — ${foreign.length} pre-existing row(s) are not this migration's; nothing written`
    );
  }
  console.log(`${TAG} to insert: ${toInsert.length}`);
  if (dryRun || toInsert.length === 0) return;

  // One statement for every row. Tenant-scoped through the slug join;
  // `on conflict do nothing` makes a concurrent/partial re-run a no-op.
  await db.execute(sql`
    insert into courses
      (tenant_id, code, name, ec, quarters, span, type, category, tracks_codes, tags, prereqs,
       "desc", assessment, expected_knowledge, i18n)
    select t.id, r.code, r.name, r.ec, r.quarters, r.span, r.type::course_type, r.category, r.tracks,
           r.tags, r.prereqs, r."desc", r.assessment, r.expected_knowledge, r.i18n
    from jsonb_to_recordset(${JSON.stringify(toInsert)}::jsonb) as r(
      slug text, code text, name text, ec real, quarters jsonb, span int, type text, category text,
      tracks jsonb, tags jsonb, prereqs jsonb, "desc" text, assessment text, expected_knowledge text, i18n jsonb)
    join tenants t on t.slug = r.slug
    on conflict (tenant_id, code) do nothing
  `);
}

async function down(db, present, dryRun) {
  const refs = await db.execute(sql`
    select
      (select count(*)::int from plan_courses pc join plans p on p.id = pc.plan_id join tenants t on t.id = p.tenant_id
        where t.slug in (${slugList(present)}) and pc.course_code in (${codeList()})
          and pc.display_type <> 'custom') as plan_refs,
      (select count(*)::int from course_details d join courses c on c.id = d.course_id join tenants t on t.id = c.tenant_id
        where t.slug in (${slugList(present)}) and c.code in (${codeList()})) as detail_refs
  `);
  const { plan_refs: planRefs, detail_refs: detailRefs } = refs.rows[0];
  console.log(`${TAG} references: plan_courses=${planRefs}, course_details=${detailRefs}`);
  if (planRefs || detailRefs)
    throw new Error(`${TAG} refusing down — saved plans or course details still use these modules; nothing deleted`);
  const before = await liveRows(db, present);
  console.log(`${TAG} to delete: ${before.length}`);
  if (dryRun || before.length === 0) return;
  await db.execute(sql`
    delete from courses c using tenants t
    where t.id = c.tenant_id and t.slug in (${slugList(present)}) and c.code in (${codeList()})
  `);
}

async function run(direction, { dryRun = false } = {}) {
  const db = getDb();
  const dbName = await db.execute(sql`select current_database()`);
  console.log(`${TAG} current_database():`, dbName.rows[0]);
  console.log(`${TAG} direction: ${direction}${dryRun ? " (dry run)" : ""}`);

  const present = await presentTenants(db);
  if (!present.includes("tum")) throw new Error(`${TAG} no tenant row for slug "tum" — refusing`);
  for (const s of SLUGS) if (!present.includes(s)) console.warn(`${TAG} no tenant row for "${s}" — skipped`);

  if (direction === "down") await down(db, present, dryRun);
  else await up(db, present, dryRun);
  if (dryRun) {
    console.log(`${TAG} --dry-run: nothing written`);
    return;
  }

  // Post-check: up → every (tenant, code) present as a track-less mastermodule; down → none left.
  const after = await liveRows(db, present);
  const expected = direction === "down" ? 0 : present.length * CODES.length;
  const bad = after.filter((r) => r.category !== "mastermodule" || JSON.stringify(r.tracks_codes) !== "[]");
  console.log(`${TAG} after: ${after.length} row(s) (expected ${expected}); malformed: ${bad.length}`);
  if (after.length !== expected || bad.length) throw new Error(`${TAG} validation FAILED`);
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
