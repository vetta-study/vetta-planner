#!/usr/bin/env node
// 0068-tudelft-add-ae4asm528.js
//
// Adds AE4ASM528 "Aircraft Airworthiness and Certification" (3 EC, Q4) to tenant
// `tudelft`. The 2026-2027 study guide (education 29666) lists it as a preferred
// elective under every track's profiles, but the catalogue never had a row, so
// no student could find or add it.
//
// Structured fields come from src/data/courses.js (the same row the offline
// fallback ships); desc / assessment / expected_knowledge come from the study
// guide artifact scripts/catalogues/tudelft-descriptions.json, so the DB gets
// the official text rather than the short client-side summary.
//
// Insert-only: `on conflict (tenant_id, code) do nothing`, so a re-run is a
// no-op and an existing row is never overwritten. `--down` deletes the row, and
// refuses when any saved plan already holds the course — deleting it then would
// leave plan_courses pointing at nothing.
//
// Usage (up):      node scripts/migrations/0068-tudelft-add-ae4asm528.js
// Usage (dry run): node scripts/migrations/0068-tudelft-add-ae4asm528.js --dry-run
// Usage (down):    node scripts/migrations/0068-tudelft-add-ae4asm528.js --down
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
import { COURSES } from "../../src/data/courses.js";
import { loadTudelftDescriptions } from "../tudelft-descriptions.js";

const TAG = "[migration 0068]";
export const SLUG = "tudelft";
export const CODE = "AE4ASM528";

/** The row to insert, assembled from the catalogue and the study-guide artifact. Throws if either lacks it. */
export function buildRow() {
  const c = COURSES.find((x) => x.code === CODE);
  if (!c) throw new Error(`${TAG} ${CODE} is not in src/data/courses.js`);
  const g = loadTudelftDescriptions().courses[CODE];
  if (!g?.desc) throw new Error(`${TAG} ${CODE} has no study-guide description in tudelft-descriptions.json`);
  if (g.ects !== c.ec) throw new Error(`${TAG} EC mismatch: catalogue ${c.ec} vs study guide ${g.ects}`);
  return {
    code: c.code,
    name: c.name,
    ec: c.ec,
    quarters: c.quarters,
    span: c.span,
    type: c.type,
    tracks: c.tracks,
    profiles: c.profiles ?? [],
    tags: c.tags ?? [],
    prereqs: c.prereqs ?? [],
    externalId: c.id,
    desc: g.desc,
    assessment: g.assessment ?? null,
    expectedKnowledge: g.expectedKnowledge ?? null,
  };
}

async function tenantId(db) {
  const res = await db.execute(sql`select id from tenants where slug = ${SLUG}`);
  if (res.rows.length !== 1) throw new Error(`${TAG} tenant "${SLUG}" not found — refusing`);
  return res.rows[0].id;
}

const liveRow = (db, tid) =>
  db
    .execute(
      sql`select code, name, ec, quarters, span, type, tracks_codes, profile_codes, external_id,
                 length("desc") as desc_len, assessment, expected_knowledge
          from courses where tenant_id = ${tid} and code = ${CODE}`
    )
    .then((r) => r.rows[0] ?? null);

async function up(db, tid, dryRun) {
  const before = await liveRow(db, tid);
  console.log(`${TAG} before:`, before ?? "(no row)");
  if (before) {
    console.log(`${TAG} ${CODE} already present — nothing to do`);
    return;
  }
  const r = buildRow();
  if (dryRun) {
    console.log(`${TAG} --dry-run: would insert`, { ...r, desc: `${r.desc.length} chars` });
    return;
  }
  await db.execute(sql`
    insert into courses (tenant_id, code, name, ec, quarters, span, type, tracks_codes, profile_codes,
                         tags, prereqs, external_id, "desc", assessment, expected_knowledge)
    values (${tid}, ${r.code}, ${r.name}, ${r.ec}, ${JSON.stringify(r.quarters)}::jsonb, ${r.span},
            ${r.type}::course_type, ${JSON.stringify(r.tracks)}::jsonb, ${JSON.stringify(r.profiles)}::jsonb,
            ${JSON.stringify(r.tags)}::jsonb, ${JSON.stringify(r.prereqs)}::jsonb, ${r.externalId},
            ${r.desc}, ${r.assessment}, ${r.expectedKnowledge})
    on conflict (tenant_id, code) do nothing
  `);
  const after = await liveRow(db, tid);
  console.log(`${TAG} after:`, after);
  if (!after || after.ec !== r.ec || after.type !== r.type || after.tracks_codes.length !== r.tracks.length) {
    throw new Error(`${TAG} validation FAILED`);
  }
  console.log(`${TAG} validation OK`);
}

async function down(db, tid, dryRun) {
  const before = await liveRow(db, tid);
  console.log(`${TAG} before:`, before ?? "(no row)");
  if (!before) {
    console.log(`${TAG} ${CODE} already absent — nothing to do`);
    return;
  }
  const used = await db.execute(sql`
    select count(*)::int as n from plan_courses pc join plans p on p.id = pc.plan_id
    where p.tenant_id = ${tid} and pc.course_code = ${CODE}
  `);
  if (used.rows[0].n > 0) {
    throw new Error(`${TAG} refusing to delete — ${used.rows[0].n} saved plan row(s) hold ${CODE}`);
  }
  if (dryRun) {
    console.log(`${TAG} --dry-run: would delete ${CODE}`);
    return;
  }
  await db.execute(sql`delete from courses where tenant_id = ${tid} and code = ${CODE}`);
  if (await liveRow(db, tid)) throw new Error(`${TAG} validation FAILED — row still present`);
  console.log(`${TAG} deleted ${CODE}; validation OK`);
}

async function run(direction, dryRun) {
  const db = getDb();
  console.log(`${TAG} current_database():`, (await db.execute(sql`select current_database()`)).rows[0]);
  console.log(`${TAG} direction: ${direction}${dryRun ? " (dry run)" : ""}`);
  const tid = await tenantId(db);
  await (direction === "down" ? down : up)(db, tid, dryRun);
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  run(process.argv.includes("--down") ? "down" : "up", process.argv.includes("--dry-run")).catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
