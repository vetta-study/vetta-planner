#!/usr/bin/env node
// Data fix — TUM pilot students who signed up on /tudelft by mistake.
//
// When the TUM pilot opened, a track advisor handed out the /tudelft link.
// From 2026-10-08 10:17 UTC the TU Delft tenant took 94 sign-ups in one day
// (it had averaged about one a day before), 91 of the 114 post-cutoff Delft
// members also hold a TUM membership, and the rest are mostly tum.de/mytum.de
// or private addresses. TU Delft is a board demo, not a pilot, so every
// student membership created in TU Delft on or after CUTOFF is treated as a
// TUM student (founder decision, 2026-10-15):
//
//   - already has a TUM membership → drop the TU Delft membership
//   - no TUM membership            → move the membership to TUM
//   - either way their TU Delft plans (cascading to plan_courses) and
//     ai_suggestions are deleted: they hold Delft courses, useless in TUM.
//   - ALL their TU Delft events are re-labelled to TUM so the pilot keeps the
//     usage signal. Payload keys naming a Delft course, track or profile
//     (code, trackCode, ...) are stripped on the way: kept, they would put
//     AE4xxx codes and Delft track codes into TUM's statistics. Both readers
//     of those keys (api/_lib/pitfalls.js, admin/institutionCatalogue.js)
//     already skip events where the key is missing.
//
// Admin/coordinator memberships are never touched (role = 'student' only).
// The users rows and Clerk accounts are untouched: one person, two tenants.
// A moved student who opens /tudelft again simply gets a fresh membership
// there (api/_lib/auth.js upserts one on first visit).
//
// Reversible: up() dumps every row it deletes and every id it re-labels or
// moves to scripts/migrations/backups/<ISO>-tudelft-wrong-link.json BEFORE
// mutating, and --down restores from the newest dump. Without a dump --down
// refuses. --down cannot undo work a student did in TUM after the move (a
// moved student's new TUM plans stay where they are). If 0067 ran too, run
// 0067 --down first.
//
// Ran live 2026-10-15 18:58 UTC. The cohort is bounded by CUTOFF_END as well,
// so running this again from a checkout without the (gitignored) dump only
// finds the already-moved rows — never genuine Delft sign-ups after the run.
//
// Usage:  node scripts/migrations/0066-tudelft-wrong-link-cohort.js --dry-run
//         node scripts/migrations/0066-tudelft-wrong-link-cohort.js
//         node scripts/migrations/0066-tudelft-wrong-link-cohort.js --down
//
// /db-run discipline: current_database() printed before any mutation; all
// writes go in ONE db.batch() (neon-http runs a batch as a single
// transaction — db.transaction() throws on this driver); post-checks after.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TAG = "[migration 0066]";
const CUTOFF = "2026-10-08 00:00:00"; // memberships.created_at is UTC, without time zone
const CUTOFF_END = "2026-10-15 18:58:00"; // just before the live run
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-tudelft-wrong-link.json";
// Payload keys that tie an event to the Delft catalogue (see the event-key
// survey in the 2026-10-15 session). Stripped from every re-labelled event.
const DELFT_KEYS = ["code", "course_code", "codes", "droppedCodes", "track", "trackCode", "profile", "profileCode"];

const ids = (list) => sql`(select (jsonb_array_elements_text(${JSON.stringify(list)}::jsonb))::uuid)`;
const intIds = (list) => sql`(select (jsonb_array_elements_text(${JSON.stringify(list)}::jsonb))::int)`;
const keysArr = sql`array[${sql.join(
  DELFT_KEYS.map((k) => sql`${k}`),
  sql`, `
)}]::text[]`;

async function rows(db, query) {
  const res = await db.execute(query);
  return res.rows[0]?.rows ?? [];
}

async function tenantIds(db) {
  const res = await db.execute(sql`select slug, id from tenants where slug in ('tudelft', 'tum')`);
  const bySlug = Object.fromEntries(res.rows.map((r) => [r.slug, r.id]));
  if (!bySlug.tudelft || !bySlug.tum) throw new Error(`${TAG} missing tudelft or tum tenant row`);
  return bySlug;
}

// An empty id list makes `in ${ids([])}` match nothing, so no special case.

// Everything up() will touch, read in full so the dump is a verbatim copy.
async function snapshot(db, delft, tum) {
  const members = await rows(
    db,
    sql`select coalesce(json_agg(x), '[]') as rows from (
      select m.*, exists (select 1 from memberships t where t.user_id = m.user_id and t.tenant_id = ${tum}) as has_tum
      from memberships m
      where m.tenant_id = ${delft} and m.role = 'student' and m.created_at >= ${CUTOFF}::timestamp and m.created_at < ${CUTOFF_END}::timestamp) x`
  );
  const userIds = members.map((m) => m.user_id);
  if (userIds.length === 0) return { members };
  // Migration 0054's programme/regulation FKs are tenant-bound: moving a row
  // that carries them would fail the batch. Not pushed to prod as of
  // 2026-10-15; refuse rather than guess if that changes.
  const cohortCols = await db.execute(sql`
    select count(*) as n from information_schema.columns
    where table_schema = 'public' and table_name = 'memberships' and column_name = 'programme_id'`);
  if (Number(cohortCols.rows[0].n) > 0)
    throw new Error(`${TAG} memberships.programme_id exists — extend the move to null the 0054 columns first`);
  const plans = await rows(
    db,
    sql`select coalesce(json_agg(p), '[]') as rows from plans p where p.tenant_id = ${delft} and p.user_id in ${ids(userIds)}`
  );
  const planIds = plans.map((p) => p.id);
  const planCourses = planIds.length
    ? await rows(
        db,
        sql`select coalesce(json_agg(pc), '[]') as rows from plan_courses pc where pc.plan_id in ${ids(planIds)}`
      )
    : [];
  // Plan deletes cascade into these tables, which the dump does not copy.
  // Zero for this cohort on 2026-10-15; abort if a student has since used them.
  const cascade = await db.execute(sql`
    select (select count(*) from calendar_feeds where plan_id in ${ids(planIds)})
         + (select count(*) from shares where plan_id in ${ids(planIds)})
         + (select count(*) from submissions where plan_id in ${ids(planIds)})
         + (select count(*) from timetable_plan_settings where plan_id in ${ids(planIds)})
         + (select count(*) from timetable_trials where plan_id in ${ids(planIds)}) as n`);
  if (Number(cascade.rows[0].n) > 0)
    throw new Error(
      `${TAG} ${cascade.rows[0].n} cascade rows under cohort plans would be lost — extend the dump first`
    );
  const suggestions = await rows(
    db,
    sql`select coalesce(json_agg(s), '[]') as rows from ai_suggestions s where s.tenant_id = ${delft} and s.user_id in ${ids(userIds)}`
  );
  // Original payloads of the events whose Delft keys get stripped, for --down.
  const strippedEvents = await rows(
    db,
    sql`select coalesce(json_agg(json_build_object('id', e.id, 'payload', e.payload)), '[]') as rows from events e
        where e.tenant_id = ${delft} and e.user_id in ${ids(userIds)}
          and jsonb_typeof(e.payload) = 'object' and e.payload ?| ${keysArr}`
  );
  const relabelled = await rows(
    db,
    sql`select coalesce(json_agg(e.id), '[]') as rows from events e
        where e.tenant_id = ${delft} and e.user_id in ${ids(userIds)}`
  );
  return { members, plans, planCourses, suggestions, strippedEvents, relabelledEventIds: relabelled };
}

function summary(s) {
  const moved = s.members.filter((m) => !m.has_tum).length;
  return {
    memberships: s.members.length,
    dropped_delft_membership: s.members.length - moved,
    moved_to_tum: moved,
    plans_deleted: s.plans?.length ?? 0,
    plan_courses_deleted: s.planCourses?.length ?? 0,
    ai_suggestions_deleted: s.suggestions?.length ?? 0,
    events_relabelled_to_tum: s.relabelledEventIds?.length ?? 0,
    events_delft_keys_stripped: s.strippedEvents?.length ?? 0,
  };
}

async function counts(db, delft, tum) {
  const res = await db.execute(sql`
    select
      (select count(*) from memberships where tenant_id = ${delft}) as delft_members,
      (select count(*) from memberships where tenant_id = ${delft} and role = 'student' and created_at >= ${CUTOFF}::timestamp and created_at < ${CUTOFF_END}::timestamp) as delft_post_cutoff,
      (select count(*) from memberships where tenant_id = ${tum}) as tum_members,
      (select count(*) from plans where tenant_id = ${delft}) as delft_plans`);
  return res.rows[0];
}

async function up({ dryRun }) {
  const db = getDb();
  console.log(`${TAG} current_database():`, (await db.execute(sql`select current_database()`)).rows[0]);
  const { tudelft: delft, tum } = await tenantIds(db);
  console.log(`${TAG} before:`, await counts(db, delft, tum));

  const snap = await snapshot(db, delft, tum);
  if (snap.members.length === 0) {
    console.log(`${TAG} no TU Delft student membership between ${CUTOFF} and ${CUTOFF_END} — already applied`);
    return;
  }
  console.log(`${TAG} plan:`, summary(snap));
  if (dryRun) {
    console.log(`${TAG} --dry-run: nothing written`);
    return;
  }

  if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
  // --down restores only the newest dump, so a second up() would hide the
  // first, complete one. Resolve leftovers by hand instead.
  if (readdirSync(BACKUP_DIR).some((f) => f.endsWith(BACKUP_SUFFIX)))
    throw new Error(`${TAG} a ${BACKUP_SUFFIX} dump already exists — refusing a second run`);
  const backupPath = resolve(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(backupPath, JSON.stringify({ delft, tum, cutoff: CUTOFF, ...snap }, null, 2));
  console.log(`${TAG} backup written:`, backupPath);

  const moveIds = snap.members.filter((m) => !m.has_tum).map((m) => m.user_id);
  const dropIds = snap.members.filter((m) => m.has_tum).map((m) => m.user_id);
  const planIds = snap.plans.map((p) => p.id);
  const suggIds = snap.suggestions.map((s) => s.id);

  await db.batch([
    db.execute(sql`update events
      set tenant_id = ${tum},
          payload = case when jsonb_typeof(payload) = 'object' then payload - ${keysArr} else payload end
      where tenant_id = ${delft} and id in ${intIds(snap.relabelledEventIds)}`),
    db.execute(sql`delete from ai_suggestions where tenant_id = ${delft} and id in ${intIds(suggIds)}`),
    db.execute(sql`delete from plans where tenant_id = ${delft} and id in ${ids(planIds)}`),
    db.execute(
      sql`delete from memberships where tenant_id = ${delft} and role = 'student' and user_id in ${ids(dropIds)}`
    ),
    // A TUM membership created since the snapshot would hit the unique index;
    // the guard leaves that row in Delft and the post-check below reports it.
    db.execute(sql`update memberships m set tenant_id = ${tum}
      where m.tenant_id = ${delft} and m.role = 'student' and m.user_id in ${ids(moveIds)}
        and not exists (select 1 from memberships t where t.user_id = m.user_id and t.tenant_id = ${tum})`),
    // Force the Delft dashboard caches to recompute (same as reports.js reset).
    db.execute(sql`update tenants set coordinator_cache_at = null, digest_cache_at = null where id = ${delft}`),
  ]);

  const after = await counts(db, delft, tum);
  console.log(`${TAG} after:`, after);
  const left = await db.execute(sql`
    select count(*) as n from memberships
    where tenant_id = ${delft} and user_id in ${ids(snap.members.map((m) => m.user_id))}`);
  const missingTum = await db.execute(sql`
    select count(*) as n from jsonb_array_elements_text(${JSON.stringify(snap.members.map((m) => m.user_id))}::jsonb) as x(u)
    where not exists (select 1 from memberships t where t.user_id = x.u::uuid and t.tenant_id = ${tum})`);
  const delftEvents = await db.execute(sql`
    select count(*) as n from events where tenant_id = ${delft} and id in ${intIds(snap.relabelledEventIds)}`);
  console.log(
    `${TAG} cohort still in Delft: ${left.rows[0].n}; cohort without TUM membership: ${missingTum.rows[0].n}; cohort events still in Delft: ${delftEvents.rows[0].n}`
  );
  if ([left, missingTum, delftEvents].some((r) => Number(r.rows[0].n) !== 0))
    throw new Error(`${TAG} validation FAILED — see counts above; restore with --down`);
  console.log(`${TAG} done`);
}

async function down() {
  const db = getDb();
  console.log(`${TAG} current_database():`, (await db.execute(sql`select current_database()`)).rows[0]);
  if (!existsSync(BACKUP_DIR)) throw new Error(`${TAG} no backups directory — refusing to guess prior state`);
  const dumps = readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith(BACKUP_SUFFIX))
    .sort();
  if (dumps.length === 0) throw new Error(`${TAG} no backup dump found — refusing to guess prior state`);
  const path = resolve(BACKUP_DIR, dumps[dumps.length - 1]);
  const b = JSON.parse(readFileSync(path, "utf8"));
  console.log(`${TAG} restoring from:`, path);

  const strip = (m) => {
    const { has_tum, ...row } = m;
    return row;
  };
  const moved = b.members.filter((m) => !m.has_tum);
  const dropped = b.members.filter((m) => m.has_tum).map(strip);
  const json = (v) => sql`${JSON.stringify(v)}::jsonb`;

  // Order matters inside the batch: memberships, then plans, then their
  // plan_courses (FK). ON CONFLICT DO NOTHING keeps a re-run harmless.
  await db.batch([
    db.execute(sql`update memberships m set tenant_id = ${b.delft}
      where m.tenant_id = ${b.tum} and m.user_id in ${ids(moved.map((m) => m.user_id))}
        and not exists (select 1 from memberships d where d.user_id = m.user_id and d.tenant_id = ${b.delft})`),
    db.execute(
      sql`insert into memberships select * from jsonb_populate_recordset(null::memberships, ${json(dropped)}) on conflict do nothing`
    ),
    db.execute(
      sql`insert into plans select * from jsonb_populate_recordset(null::plans, ${json(b.plans)}) on conflict do nothing`
    ),
    db.execute(
      sql`insert into plan_courses select * from jsonb_populate_recordset(null::plan_courses, ${json(b.planCourses)}) on conflict do nothing`
    ),
    db.execute(
      sql`insert into ai_suggestions select * from jsonb_populate_recordset(null::ai_suggestions, ${json(b.suggestions)}) on conflict do nothing`
    ),
    db.execute(
      sql`update events set tenant_id = ${b.delft} where tenant_id = ${b.tum} and id in ${intIds(b.relabelledEventIds)}`
    ),
    db.execute(sql`update events e set payload = o.payload
      from jsonb_to_recordset(${json(b.strippedEvents)}) as o(id int, payload jsonb)
      where e.id = o.id and e.tenant_id = ${b.delft}`),
    db.execute(sql`update tenants set coordinator_cache_at = null, digest_cache_at = null where id = ${b.delft}`),
  ]);
  console.log(`${TAG} after restore:`, await counts(db, b.delft, b.tum));
}

const dryRun = process.argv.includes("--dry-run");
if (dryRun && process.argv.includes("--down")) throw new Error(`${TAG} --down has no dry-run mode`);
await (process.argv.includes("--down") ? down() : up({ dryRun }));
process.exit(0);
