#!/usr/bin/env node
// One-off loader for a TUMonline timetable export into timetable_sessions
// (spec D10). DRY RUN by default: prints the full plan (and any problems)
// and writes nothing. --live applies it, but only when there are zero
// problems across the whole file (unknown module codes, out-of-range weeks,
// bad rows, unbalanced groups) — one bad row aborts the entire import before
// the first write, there is no escape-hatch flag.
//
// Per course, incoming rows are matched to existing DB rows by content,
// ignoring `note` (spec: a note is an admin annotation, not an identity
// field). A match is left untouched — its id, revision AND note all
// survive. An unmatched existing row is deleted; an unmatched incoming row
// is inserted. This is a content-matched delete+insert diff, never an
// in-place update: a changed field always shows as one delete plus one
// insert (and no revision bump), which is why it is only safe to run
// against a term that has not been published yet — after publishing,
// corrections go through the admin editor's own update-preserving diff
// (src/lib/timetable/rows.js diffRows). --live refuses a published term.
//
// Only courses present in the file are touched. Sessions of other courses
// are never deleted. The term must exist (create it in the admin editor
// first).
//
// --kind exams (timetable-next spec §6.1) loads exam dates instead, from a CSV
// `module_code,date,start,end,room,label`, with an UPDATE-PRESERVING diff
// (planExamCourse): an unchanged exam keeps its id and revision, a moved one
// is updated in place with revision + 1, so a subscribed calendar sees an
// edit, not a delete+add. That is why --live is allowed on a published term
// for exams (and only for exams). Same strictness: any problem aborts before
// the first write. Each exams run, dry or live, records one import_runs row
// (scripts/lib/importRuns.mjs; printed instead while that table is absent).
// The sessions path does not record runs yet (T3 adds that with the fetch
// manifest).
//
// Usage: node scripts/timetable-import.mjs --tenant tum --term 12 --file export.csv [--kind sessions|exams] [--live]

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { buildCourseWrites } from "../api/_lib/admin/timetableEditor.js";
import { withArchiveLinks } from "../api/_lib/archive/timetableLinks.js";
import { isValidTenantSlug } from "../api/_lib/rateLimit.js";
import { TENANT_COLUMNS, TIMETABLE_SESSION_COLUMNS, TIMETABLE_TERM_COLUMNS } from "../db/columns.js";
import { parseImportCsv, planImport, splitCsvLine } from "../src/lib/timetable/csvImport.js";
import { addDays } from "../src/lib/timetable/dates.js";
import { examKey, normalizeExam, slotKey } from "../src/lib/timetable/rows.js";
import { lectureWeeks } from "../src/lib/timetable/weeks.js";
import { finishImportRun, gitActor, readManifest, runSource, startImportRun } from "./lib/importRuns.mjs";

// The parser and planner moved to src/lib/timetable/csvImport.js (the
// `timetable-feed` connector shares them); re-exported for this script's callers.
export { parseImportCsv, planImport };

// Content-matched delete+insert diff for one course, keyed on slotKey, which
// deliberately leaves out `note` (ruling: a note edited by an admin after the
// fact must survive a re-import of the same slot). A matched existing row
// is left completely untouched (id, revision, note survive) — never updated
// in place. Two identical incoming rows with no existing match collapse to
// one insert, since they would otherwise create indistinguishable duplicate
// DB rows for the same slot.
export function planCourse(existing, incoming) {
  const pool = new Map();
  for (const e of existing) {
    const k = slotKey(e);
    if (!pool.has(k)) pool.set(k, []);
    pool.get(k).push(e.id);
  }
  const toInsert = [];
  const insertedKeys = new Set();
  for (const row of incoming) {
    const k = slotKey(row);
    const bucket = pool.get(k);
    if (bucket?.length) {
      bucket.shift(); // matched: leave the existing row as-is
      continue;
    }
    if (insertedKeys.has(k)) continue; // duplicate incoming row, no match: insert once
    insertedKeys.add(k);
    toInsert.push(row);
  }
  const toDelete = [];
  for (const ids of pool.values()) toDelete.push(...ids);
  return { toInsert, toDelete };
}

// One course's batch: its inserts and deletes, then — with the tenant's
// featureFlags.archiveOfferings on — the archive link statements for that
// course (archive spec §6 A3, writer 3), so every inserted row carries its
// offering_id when the batch commits. Flag off: exactly the writes it had
// before. `drizzle` = { and, eq } (imported lazily by main()).
export function importCourseWrites(db, drizzle, { S, tenant, termId, code, toInsert, toDelete }) {
  const { and, eq } = drizzle;
  const writes = [
    ...toInsert.map((s) => db.insert(S).values({ ...s, tenantId: tenant.id, termId, courseCode: code })),
    ...toDelete.map((id) => db.delete(S).where(and(eq(S.id, id), eq(S.tenantId, tenant.id)))),
  ];
  return withArchiveLinks(db, tenant, writes, { termId, courseCode: code, part: "course" });
}

// The term-level archive link statements (academic-term upsert, stale clear,
// term link) — once per term per run, not once per course: right before the
// first course batch (so the academic term exists for the course statements;
// never on a run that aborts or writes nothing) and again after the last write
// (dates are filled once the term has sessions).
// [] with archiveOfferings off.
export function termLinkStatements(db, tenant, termId) {
  return withArchiveLinks(db, tenant, [], { termId, part: "term" });
}

async function runTermLinks(db, tenant, termId) {
  const stmts = termLinkStatements(db, tenant, termId);
  if (stmts.length) await db.batch(stmts);
}

// The trailing term-level link run of an import that committed at least one
// course batch — also when a later batch threw. Its own failure is logged and
// returned (the message), never thrown: it must not replace the import's error.
// The caller makes it visible (non-zero exit, import_runs counts.linkError).
async function finishTermLinks(store, log) {
  if (!store.finishLinks) return null;
  try {
    await store.finishLinks();
    return null;
  } catch (error) {
    const message = String(error?.message ?? error);
    log(`[timetable-import] archive term links failed: ${message}`);
    return message;
  }
}

// A cache bust after committed writes: logged, never thrown (the real error,
// or the run's record, must not be lost to a cache hiccup).
async function guardedBust(store, log) {
  try {
    await store.bust();
  } catch (error) {
    log(`[timetable-import] cache bust failed: ${error?.message ?? error}`);
  }
}

/** The line an import prints (and exits non-zero on) when the trailing term
 * links did not finish. */
export function relinkHint(slug, linkError) {
  return (
    `[timetable-import] archive term links not finished (${linkError}) — ` +
    `run node scripts/migrations/0062-timetable-archive-links.js --relink --tenant ${slug}`
  );
}

// The sessions run over an injected store (the exams run's shape):
//   store.existing(code) → rows; store.apply(code, { toInsert, toDelete }) →
//   one batch; store.finishLinks() → the trailing term links; store.bust().
// Throws the first batch error, after the trailing links and the cache bust of
// whatever committed before it; otherwise returns { totals, linkError }.
export async function runSessionImport({ byCode, live, store, log = console.log }) {
  let totals = { courses: 0, inserted: 0, deleted: 0 };
  let wrote = false;
  let linkError = null;
  try {
    for (const [code, incoming] of byCode) {
      const { toInsert, toDelete } = planCourse(await store.existing(code), incoming);
      totals = {
        courses: totals.courses + 1,
        inserted: totals.inserted + toInsert.length,
        deleted: totals.deleted + toDelete.length,
      };
      log(`${code}: +${toInsert.length} -${toDelete.length}`);
      if (!live || (!toInsert.length && !toDelete.length)) continue;
      await store.apply(code, { toInsert, toDelete });
      wrote = true;
    }
  } finally {
    // Once, even if a later course's batch throws — a course or two may
    // already have committed by then, so the links must follow and the cache
    // must not keep serving the pre-import snapshot.
    if (wrote) {
      linkError = await finishTermLinks(store, log);
      await guardedBust(store, log);
    }
  }
  return { totals, linkError };
}

// ── Exams (--kind exams, timetable-next spec §6.1) ──────────────────────────

const EXAM_COLUMNS = ["module_code", "date", "start", "end", "room", "label"];
const SESSION_ONLY_COLUMNS = ["kind", "group", "weekday", "weeks"];
// Days after lecture_end an exam may still fall on: catches year typos while
// letting WiSe retakes (April) through.
const EXAM_WINDOW_DAYS = 120;

// Strict HH:MM (00:00–23:59): an exam row is never guessed.
function examMinutes(s) {
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(s || "");
  return m && Number(m[1]) <= 23 ? Number(m[1]) * 60 + Number(m[2]) : Number.NaN;
}

function examRowError(get) {
  if (!get("start") && !get("end")) {
    return "no start/end time; a date without a time is not importable (list it in *-exams-without-time.txt)";
  }
  if (get("room").length > 128) return "room longer than 128 characters";
  if (get("label").length > 64) return "label longer than 64 characters";
  return null;
}

export function parseExamCsv(text) {
  const lines = text
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .filter((l) => l.trim());
  const header = splitCsvLine(lines[0] || "").map((h) => h.toLowerCase());
  const col = (name) => header.indexOf(name);
  const missing = EXAM_COLUMNS.filter((n) => col(n) === -1);
  if (missing.length) {
    const hint = SESSION_ONLY_COLUMNS.some((n) => col(n) !== -1)
      ? " (this looks like a sessions CSV: --kind sessions)"
      : "";
    return { rows: [], errors: [`missing columns: ${missing.join(", ")}${hint}`] };
  }
  const rows = [];
  const errors = [];
  for (let i = 1; i < lines.length; i++) {
    const f = splitCsvLine(lines[i]);
    const get = (n) => f[col(n)] ?? "";
    const code = get("module_code");
    if (!code) {
      errors.push(`line ${i + 1}: missing module_code`);
      continue;
    }
    const rowError = examRowError(get);
    const r = rowError
      ? { error: rowError }
      : normalizeExam({
          date: get("date"),
          startMin: examMinutes(get("start")),
          endMin: examMinutes(get("end")),
          room: get("room"),
          label: get("label"),
        });
    if (r.error) errors.push(`line ${i + 1} (${code}): ${r.error}`);
    else rows.push({ code, exam: r.value });
  }
  return { rows, errors };
}

// Groups parsed exam rows by course with the checks that need the catalogue
// and the term: unknown code, date outside [lecture_start, lecture_end + 120
// days]. Identical rows of one course collapse to one. Pure and DB-free.
export function planExamImport(rows, parseErrors, knownCodes, term) {
  const errors = [...parseErrors];
  const last = addDays(term.lectureEnd, EXAM_WINDOW_DAYS);
  const byCode = new Map();
  const seen = new Set();
  for (const { code, exam } of rows) {
    if (!knownCodes.has(code)) {
      errors.push(`${code}: not in the catalogue, skipped`);
      continue;
    }
    if (exam.date < term.lectureStart || exam.date > last) {
      errors.push(`${code}: exam date ${exam.date} outside ${term.lectureStart}..${last}, skipped row`);
      continue;
    }
    const key = JSON.stringify([code, examKey(exam)]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!byCode.has(code)) byCode.set(code, []);
    byCode.get(code).push(exam);
  }
  return { byCode, errors };
}

const byDate = (a, b) =>
  a.date.localeCompare(b.date) || a.startMin - b.startMin || a.endMin - b.endMin || (a.id ?? 0) - (b.id ?? 0);

// Update-preserving diff for one course's exams, in diffRows' output shape
// ({ toInsert, toUpdate: [{ id, row, revision }], toDelete }):
//   1. pair by full examKey → untouched (id and revision survive);
//   2. pair the rest by label (null = null), then by date order → update in
//      place with revision + 1 (a moved exam stays the same calendar event);
//   3. leftover existing → delete; leftover incoming → insert.
export function planExamCourse(existing, incoming) {
  const pool = new Map();
  for (const e of existing) {
    const k = examKey(e);
    if (!pool.has(k)) pool.set(k, []);
    pool.get(k).push(e);
  }
  const unmatched = [];
  for (const row of incoming) {
    const bucket = pool.get(examKey(row));
    if (bucket?.length) bucket.shift();
    else unmatched.push(row);
  }
  const leftByLabel = new Map();
  for (const e of [...pool.values()].flat()) {
    const k = e.label ?? null;
    if (!leftByLabel.has(k)) leftByLabel.set(k, []);
    leftByLabel.get(k).push(e);
  }
  for (const list of leftByLabel.values()) list.sort(byDate);
  const out = { toInsert: [], toUpdate: [], toDelete: [] };
  for (const row of [...unmatched].sort(byDate)) {
    const old = leftByLabel.get(row.label ?? null)?.shift();
    if (old) out.toUpdate.push({ id: old.id, row, revision: (old.revision || 0) + 1 });
    else out.toInsert.push(row);
  }
  for (const list of leftByLabel.values()) out.toDelete.push(...list.map((e) => e.id));
  return out;
}

const NO_SESSION_CHANGES = { toInsert: [], toUpdate: [], toDelete: [] };

// drizzle queries for one course's exam plan. tenant-guard: an insert carries
// tenant_id/term_id/course_code in its values; every update and delete is
// scoped by id AND tenant_id, term_id and course_code in its WHERE, so a
// stray id can never touch another tenant's (or term's, or course's) row.
export function examWriteQueries(db, E, base, plan, now) {
  return buildCourseWrites(NO_SESSION_CHANGES, plan, base, now).map((w) => {
    if (w.op === "insert") return db.insert(E).values(w.values);
    const where = and(
      eq(E.id, w.id),
      eq(E.tenantId, base.tenantId),
      eq(E.termId, base.termId),
      eq(E.courseCode, base.courseCode)
    );
    if (w.op === "update") return db.update(E).set(w.set).where(where);
    return db.delete(E).where(where);
  });
}

// One course's exam batch: examWriteQueries, then — with the tenant's
// featureFlags.archiveOfferings on — the archive link statements for that
// course (archive spec §6 A3, writer 4): offering find-or-create/promotion,
// timetable_exams.offering_id, and the demotion of a timetable offering the
// change leaves without rows. Flag off: exactly examWriteQueries.
export function examCourseWrites(db, tenant, E, base, plan, now) {
  return withArchiveLinks(db, tenant, examWriteQueries(db, E, base, plan, now), {
    termId: base.termId,
    courseCode: base.courseCode,
    part: "course",
  });
}

// The exams run, over an injected store so the abort/record/bust rules are
// tested without a database:
//   store.knownCodes() → Set; store.existing(code) → rows with id/revision;
//   store.apply(code, plan) → one batch; store.bust() → once, after a write.
// Never throws: a thrown error comes back as { status: "failed", error } so
// the caller can record the run before re-throwing.
export async function runExamImport({ text, term, live, store, log = console.log }) {
  const totals = { courses: 0, inserted: 0, updated: 0, deleted: 0, errors: 0 };
  let errors = [];
  let wrote = false;
  let outcome;
  try {
    const { rows, errors: parseErrors } = parseExamCsv(text);
    const plan = planExamImport(rows, parseErrors, await store.knownCodes(), term);
    errors = plan.errors;
    totals.errors = errors.length;
    if (live && errors.length) {
      log(`[timetable-import] ${errors.length} problem(s), aborting before any write:\n  ${errors.join("\n  ")}`);
      outcome = { status: "aborted" };
    } else {
      for (const [code, incoming] of plan.byCode) {
        const diff = planExamCourse(await store.existing(code), incoming);
        log(`${code}: +${diff.toInsert.length} ~${diff.toUpdate.length} -${diff.toDelete.length}`);
        if (live && (diff.toInsert.length || diff.toUpdate.length || diff.toDelete.length)) {
          await store.apply(code, diff);
          wrote = true;
        }
        // Counted only once applied, so a failed run's totals are what committed.
        totals.courses += 1;
        totals.inserted += diff.toInsert.length;
        totals.updated += diff.toUpdate.length;
        totals.deleted += diff.toDelete.length;
      }
      outcome = { status: errors.length ? "aborted" : "succeeded" };
    }
  } catch (error) {
    outcome = { status: "failed", error };
  }
  // Once, even if a later course's batch threw: earlier courses committed.
  // Neither the link run nor the cache bust may escape: the caller still has
  // to record the run. A link failure keeps the status (it says what the
  // writes did) and comes back as linkError.
  let linkError = null;
  if (wrote) {
    linkError = await finishTermLinks(store, log);
    await guardedBust(store, log);
  }
  return { ...outcome, totals, errors, linkError };
}

// counts for the import_runs row (timetable-next §5.1).
export function examRunCounts({ termId, manifest, actor, totals, error, linkError = null }) {
  const counts = {
    params: { timetableTermId: termId, kind: "exams", preset: manifest?.preset ?? null },
    fetch: manifest?.counts ?? null,
    import: totals,
    actor,
  };
  if (error) counts.error = error;
  if (linkError) counts.linkError = linkError;
  return counts;
}

const USAGE =
  "Usage: node scripts/timetable-import.mjs --tenant <slug> --term <id> --file <csv> [--kind sessions|exams] [--live]";

// Pure, so the checks run (and are tested) before any env or DB is touched.
// The slug rule is the API's own (isValidTenantSlug), so the script never
// builds a query from a slug the API would refuse.
export function parseImportArgs(argv) {
  const arg = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i === -1 ? null : argv[i + 1];
  };
  const slug = arg("tenant");
  // Number(null) is 0, an integer: without the raw check a missing --term
  // slipped through as term 0 and only failed after connecting to the DB.
  const termRaw = arg("term");
  const termId = Number(termRaw);
  const file = arg("file");
  if (!slug || !termRaw || !Number.isInteger(termId) || !file) return { error: USAGE, exitCode: 2 };
  if (!isValidTenantSlug(slug)) {
    return { error: `[timetable-import] invalid --tenant "${slug}": lowercase letters, digits and -`, exitCode: 1 };
  }
  return { slug, termId, file, live: argv.includes("--live") };
}

// --kind is read separately so parseImportArgs keeps its exact shape.
export function parseImportKind(argv) {
  const i = argv.indexOf("--kind");
  if (i === -1) return { kind: "sessions" };
  const kind = argv[i + 1];
  if (kind === "sessions" || kind === "exams") return { kind };
  return { error: USAGE, exitCode: 2 };
}

// runExamImport's store over drizzle. Every read and write is scoped to the
// tenant (and, for exams, the term and course).
function drizzleExamStore({ db, schema, tenant, termId, bustTimetableCache }) {
  const tenantId = tenant.id;
  let termLinked = false;
  const E = schema.timetableExams;
  const C = schema.courses;
  return {
    knownCodes: async () => {
      const catalogue = await db.select({ code: C.code }).from(C).where(eq(C.tenantId, tenantId));
      return new Set(catalogue.map((c) => c.code));
    },
    existing: (code) =>
      db
        .select({
          id: E.id,
          date: E.date,
          startMin: E.startMin,
          endMin: E.endMin,
          room: E.room,
          label: E.label,
          revision: E.revision,
        })
        .from(E)
        .where(and(eq(E.tenantId, tenantId), eq(E.termId, termId), eq(E.courseCode, code))),
    apply: async (code, plan) => {
      // the term-level link statements, once, right before the first write
      if (!termLinked) await runTermLinks(db, tenant, termId);
      termLinked = true;
      return db.batch(examCourseWrites(db, tenant, E, { tenantId, termId, courseCode: code }, plan, new Date()));
    },
    finishLinks: () => (termLinked ? runTermLinks(db, tenant, termId) : undefined),
    bust: () => bustTimetableCache(tenantId),
  };
}

async function importExams({ db, sql, schema, tenant, term, file, live, bustTimetableCache }) {
  const fileBytes = readFileSync(file);
  const { manifest, error: manifestError } = readManifest(file);
  const actor = gitActor();
  const run = await startImportRun(db, {
    tenantId: tenant.id,
    kind: "exams",
    source: runSource(fileBytes, manifest),
    dryRun: !live,
    counts: examRunCounts({ termId: term.id, manifest, actor, totals: null }),
  });
  const store = drizzleExamStore({ db, schema, tenant, termId: term.id, bustTimetableCache });
  const result = manifestError
    ? { status: "aborted", totals: null, errors: [manifestError], linkError: null }
    : await runExamImport({ text: fileBytes.toString("utf8"), term, live, store });
  const firstProblem = result.error?.message ?? result.errors[0];
  // A failure to record the run must never hide what the import did (or why it
  // failed): writes may already be committed. The row then stays `running`.
  try {
    await finishImportRun(db, run, {
      status: result.status,
      counts: examRunCounts({
        termId: term.id,
        manifest,
        actor,
        totals: result.totals,
        error: firstProblem,
        linkError: result.linkError,
      }),
    });
  } catch (recordErr) {
    console.error(`[timetable-import] could not finish the import_runs row: ${recordErr.message}`);
  }
  if (result.linkError) console.error(relinkHint(tenant.slug, result.linkError));
  if (result.error) throw result.error;

  console.log("[timetable-import] totals:", result.totals);
  const { errors } = result;
  if (errors.length) console.log(`[timetable-import] ${errors.length} problem(s):\n  ${errors.join("\n  ")}`);
  const check = await db.execute(
    sql`select count(*)::int as n, count(distinct course_code)::int as courses from timetable_exams where tenant_id = ${tenant.id} and term_id = ${term.id}`
  );
  console.log("[timetable-import] post-check:", check.rows[0]);
  return { hadErrors: errors.length > 0 || result.linkError != null };
}

async function main() {
  const args = parseImportArgs(process.argv);
  if (args.error) {
    console.error(args.error);
    process.exit(args.exitCode);
  }
  const { slug, termId, file, live } = args;
  const kindArg = parseImportKind(process.argv);
  if (kindArg.error) {
    console.error(kindArg.error);
    process.exit(kindArg.exitCode);
  }
  const { config } = await import("dotenv");
  config({ path: ".env.local" });
  config({ path: ".env" });
  const { sql } = await import("drizzle-orm");
  const { getDb, schema } = await import("../db/client.js");
  const { bustTimetableCache } = await import("../api/_lib/timetableData.js");

  const db = getDb();
  const dbName = await db.execute(sql`select current_database()`);
  console.log("[timetable-import] current_database():", dbName.rows[0], live ? "LIVE" : "DRY RUN");

  const [tenant] = await db.select(TENANT_COLUMNS).from(schema.tenants).where(eq(schema.tenants.slug, slug)).limit(1);
  if (!tenant) throw new Error(`unknown tenant ${slug}`);
  const T = schema.timetableTerms;
  const S = schema.timetableSessions;
  const [term] = await db
    .select(TIMETABLE_TERM_COLUMNS)
    .from(T)
    .where(and(eq(T.id, termId), eq(T.tenantId, tenant.id)))
    .limit(1);
  if (!term) throw new Error(`term ${termId} not found for ${slug}`);

  if (kindArg.kind === "exams") {
    return importExams({ db, sql, schema, tenant, term, file, live, bustTimetableCache });
  }

  if (live && term.status === "published") {
    console.error(
      `[timetable-import] refusing --live: term "${term.label}" is published. ` +
        "This import is a pre-publish bulk load; post-publish corrections go through the admin editor."
    );
    return { hadErrors: true };
  }

  const weekCount = lectureWeeks(term).length;
  const { rows, errors: parseErrors } = parseImportCsv(readFileSync(file, "utf8"));
  const catalogue = await db
    .select({ code: schema.courses.code })
    .from(schema.courses)
    .where(eq(schema.courses.tenantId, tenant.id));
  const knownCodes = new Set(catalogue.map((c) => c.code));
  const { byCode, errors } = planImport(rows, parseErrors, knownCodes, weekCount);

  if (live && errors.length) {
    console.log(`[timetable-import] ${errors.length} problem(s), aborting before any write:\n  ${errors.join("\n  ")}`);
    return { hadErrors: true };
  }

  let termLinked = false;
  const store = {
    existing: (code) =>
      db
        .select(TIMETABLE_SESSION_COLUMNS)
        .from(S)
        .where(and(eq(S.tenantId, tenant.id), eq(S.termId, term.id), eq(S.courseCode, code))),
    apply: async (code, { toInsert, toDelete }) => {
      // the term-level link statements, once, right before the first write
      if (!termLinked) await runTermLinks(db, tenant, term.id);
      termLinked = true;
      await db.batch(importCourseWrites(db, { and, eq }, { S, tenant, termId: term.id, code, toInsert, toDelete }));
    },
    finishLinks: () => (termLinked ? runTermLinks(db, tenant, term.id) : undefined),
    bust: () => bustTimetableCache(tenant.id),
  };
  const { totals, linkError } = await runSessionImport({ byCode, live, store });
  if (linkError) console.error(relinkHint(slug, linkError));

  console.log("[timetable-import] totals:", totals);
  if (errors.length) console.log(`[timetable-import] ${errors.length} problem(s):\n  ${errors.join("\n  ")}`);
  const check = await db.execute(
    sql`select count(*)::int as n, count(distinct course_code)::int as courses from timetable_sessions where tenant_id = ${tenant.id} and term_id = ${term.id}`
  );
  console.log("[timetable-import] post-check:", check.rows[0]);
  return { hadErrors: errors.length > 0 || linkError != null };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
    .then((result) => process.exit(result?.hadErrors ? 1 : 0))
    .catch((e) => {
      console.error("[timetable-import] failed:", e.message);
      process.exit(1);
    });
}
