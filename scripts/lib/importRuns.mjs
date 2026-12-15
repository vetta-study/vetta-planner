// Run records for CLI importers (docs/plans/2026-10-04-course-archive-spec.md
// §5.3 "import_runs"; timetable-next spec §5.1, §6.1, §7.2).
//
// One import_runs row per run, dry or live: inserted `running` at the start,
// updated once to succeeded|aborted|failed with counts and finished_at at the
// end. Who ran it (counts.actor) and the first problem line (counts.error)
// live in counts — the table has no columns for them.
//
// import_runs is created by migration 0047 and is deliberately NOT declared in
// db/schema.js (declaring it before prod has the table would make every
// drizzle insert name it), so this module writes raw SQL. When the table is
// absent (`to_regclass` is null: 0047 not pushed yet, timetable-next decision
// 7) nothing is recorded and the row that would have been written is printed
// instead — an importer is never blocked by the archive's schedule.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { sql } from "drizzle-orm";

const TAG = "[import-runs]";

// `source` in the archive's format: fetched data carries its provenance in the
// fetch manifest (timetable-next §7.1), a hand-made CSV is identified by hash.
export function runSource(fileBytes, manifest) {
  if (manifest) return `tumonline:curriculum=${manifest.curricula.join(",")},term=${manifest.termId}`;
  return `csv:${createHash("sha256").update(fileBytes).digest("hex")}`;
}

// The fetch writes docs/timetable/<out>.manifest.json next to <out>.csv.
export const manifestPathFor = (csvPath) => `${csvPath.replace(/\.csv$/i, "")}.manifest.json`;

// { manifest } (null when there is none) or { error }. Only the fields the run
// record uses are checked; a manifest without them is a problem, not a guess.
export function readManifest(csvPath) {
  const path = manifestPathFor(csvPath);
  if (!existsSync(path)) return { manifest: null };
  let m;
  try {
    m = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return { error: `${path}: not valid JSON (${e.message})` };
  }
  const ints = (a) => Array.isArray(a) && a.length > 0 && a.every(Number.isInteger);
  if (!m || !Number.isInteger(m.termId) || !ints(m.curricula)) {
    return { error: `${path}: needs an integer termId and a non-empty integer curricula list` };
  }
  return { manifest: m };
}

export function gitActor() {
  try {
    const name = execFileSync("git", ["config", "user.name"], { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
    return `cli:${name || "unknown"}`;
  } catch {
    return "cli:unknown";
  }
}

// row = { tenantId, kind, source, dryRun, counts }. Returns the handle that
// finishImportRun() takes; `id` is null when nothing was recorded.
export async function startImportRun(db, row) {
  const reg = await db.execute(sql`select to_regclass('public.import_runs') as reg`);
  const startedAt = new Date().toISOString();
  if (reg.rows[0]?.reg == null) return { id: null, row, startedAt };
  const res = await db.execute(sql`
    insert into import_runs (tenant_id, kind, source, dry_run, status, counts)
    values (${row.tenantId}, ${row.kind}, ${row.source}, ${row.dryRun}, 'running', ${JSON.stringify(row.counts)}::jsonb)
    returning id
  `);
  return { id: res.rows[0].id, row, startedAt };
}

export async function finishImportRun(db, run, { status, counts }, log = console.log) {
  if (run.id == null) {
    const would = {
      tenant_id: run.row.tenantId,
      kind: run.row.kind,
      source: run.row.source,
      dry_run: run.row.dryRun,
      status,
      counts,
      started_at: run.startedAt,
      finished_at: new Date().toISOString(),
    };
    log(`${TAG} import_runs does not exist in this database (migration 0047 not pushed): nothing recorded.`);
    log(`${TAG} the row it would have written: ${JSON.stringify(would)}`);
    return;
  }
  await db.execute(sql`
    update import_runs
    set status = ${status}, counts = ${JSON.stringify(counts)}::jsonb, finished_at = now()
    where id = ${run.id} and tenant_id = ${run.row.tenantId}
  `);
  log(`${TAG} recorded import_runs id ${run.id}: ${status}`);
}
