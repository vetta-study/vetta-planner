#!/usr/bin/env node
// Follow-up to 0066. That migration stripped TOP-level Delft keys from the
// events it re-labelled to TUM, but two payload shapes nest a Delft code one
// level down: friction_encountered keeps it in context.course_code, and
// ai_paired_removal_applied lists codes under `removed`. 79 such events
// reached TUM on 2026-10-15. This strips those two paths, only on events whose
// ids are in 0066's dump, so nothing outside that cohort is touched.
//
// Reversible: up() writes the original payloads to
// scripts/migrations/backups/<ISO>-tudelft-wrong-link-nested.json before the
// update; --down puts them back. Without a dump --down refuses. To undo
// both, run this --down BEFORE 0066 --down (this one is scoped to TUM rows).
//
// Usage:  node scripts/migrations/0067-tudelft-wrong-link-nested-codes.js [--dry-run | --down]

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TAG = "[migration 0067]";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const SOURCE_SUFFIX = "-tudelft-wrong-link.json";
const BACKUP_SUFFIX = "-tudelft-wrong-link-nested.json";

function newestDump(suffix) {
  if (!existsSync(BACKUP_DIR)) return null;
  const dumps = readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith(suffix))
    .sort();
  return dumps.length ? resolve(BACKUP_DIR, dumps[dumps.length - 1]) : null;
}

async function up({ dryRun }) {
  const db = getDb();
  console.log(`${TAG} current_database():`, (await db.execute(sql`select current_database()`)).rows[0]);
  const source = newestDump(SOURCE_SUFFIX);
  if (!source) throw new Error(`${TAG} no 0066 dump — cannot tell which events belong to the cohort`);
  const { tum, relabelledEventIds } = JSON.parse(readFileSync(source, "utf8"));
  const idList = sql`(select (jsonb_array_elements_text(${JSON.stringify(relabelledEventIds)}::jsonb))::int)`;

  const res = await db.execute(sql`
    select coalesce(json_agg(json_build_object('id', id, 'payload', payload)), '[]') as rows from events
    where tenant_id = ${tum} and id in ${idList}
      and (payload #> '{context,course_code}' is not null or payload ? 'removed')`);
  const originals = res.rows[0].rows;
  console.log(`${TAG} events to clean: ${originals.length}`);
  if (originals.length === 0 || dryRun) return;
  if (newestDump(BACKUP_SUFFIX))
    throw new Error(`${TAG} a ${BACKUP_SUFFIX} dump already exists — refusing a second run`);

  const backupPath = resolve(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(backupPath, JSON.stringify({ tum, events: originals }, null, 2));
  console.log(`${TAG} backup written:`, backupPath);

  const ids = sql`(select (jsonb_array_elements_text(${JSON.stringify(originals.map((e) => e.id))}::jsonb))::int)`;
  await db.batch([
    db.execute(sql`update events set payload = (payload - 'removed') #- '{context,course_code}'
      where tenant_id = ${tum} and id in ${ids}`),
  ]);
  const left = await db.execute(sql`
    select count(*) as n from events where tenant_id = ${tum} and id in ${idList}
      and (payload #> '{context,course_code}' is not null or payload ? 'removed')`);
  console.log(`${TAG} cohort events still carrying a nested Delft code: ${left.rows[0].n}`);
  if (Number(left.rows[0].n) !== 0) throw new Error(`${TAG} validation FAILED — restore with --down`);
  console.log(`${TAG} done`);
}

async function down() {
  const db = getDb();
  console.log(`${TAG} current_database():`, (await db.execute(sql`select current_database()`)).rows[0]);
  const path = newestDump(BACKUP_SUFFIX);
  if (!path) throw new Error(`${TAG} no backup dump found — refusing to guess prior state`);
  const { tum, events } = JSON.parse(readFileSync(path, "utf8"));
  console.log(`${TAG} restoring ${events.length} payloads from:`, path);
  const [res] = await db.batch([
    db.execute(sql`update events e set payload = o.payload
      from jsonb_to_recordset(${JSON.stringify(events)}::jsonb) as o(id int, payload jsonb)
      where e.id = o.id and e.tenant_id = ${tum} returning e.id`),
  ]);
  // Zero here usually means 0066 --down already ran and moved these events
  // back to Delft — this one has to go first.
  if (res.rows.length !== events.length)
    throw new Error(`${TAG} restored ${res.rows.length} of ${events.length} payloads — run this before 0066 --down`);
  console.log(`${TAG} restored ${res.rows.length} payloads`);
}

const dryRun = process.argv.includes("--dry-run");
if (dryRun && process.argv.includes("--down")) throw new Error(`${TAG} --down has no dry-run mode`);
await (process.argv.includes("--down") ? down() : up({ dryRun }));
process.exit(0);
