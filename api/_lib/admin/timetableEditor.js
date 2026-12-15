// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Admin timetable editor actions (spec §6, §10). Available to tenant admins
// regardless of featureFlags.timetable: drafts are invisible to students.
// Every write re-checks that the term belongs to ctx.tenant.

import { and, eq, sql } from "drizzle-orm";
import { schema } from "../../../db/client.js";
import { TIMETABLE_EXAM_COLUMNS, TIMETABLE_SESSION_COLUMNS, TIMETABLE_TERM_COLUMNS } from "../../../db/columns.js";
import {
  checkGroups,
  diffRows,
  examKey,
  normalizeExam,
  normalizeSession,
  normalizeTerm,
  sessionKey,
} from "../../../src/lib/timetable/rows.js";
import { weekCount } from "../../../src/lib/timetable/weeks.js";
import { withArchiveLinks } from "../archive/timetableLinks.js";
import { withTermOfferings } from "../archive/timetableOfferings.js";
import { isDivisionByZero } from "../pgErrors.js";
import { bustTimetableCache, examOut, sessionOut, termOut, timetableSlotsPerYear } from "../timetableData.js";
import { reportIncident } from "../withErrorHandler.js";

const T = () => schema.timetableTerms;
const S = () => schema.timetableSessions;
const E = () => schema.timetableExams;
const MAX_ROWS = 60;

// The admin form still works before rulesConfig.timetable exists (data can be
// entered before the flip); 4 is the widest real cadence (TU Delft quarters).
export const adminSlots = (tenant) => timetableSlotsPerYear(tenant) ?? 4;

async function loadTerm(db, tenantId, id) {
  if (!Number.isInteger(id)) return null;
  const [term] = await db
    .select(TIMETABLE_TERM_COLUMNS)
    .from(T())
    .where(and(eq(T().id, id), eq(T().tenantId, tenantId)))
    .limit(1);
  return term || null;
}

export async function handleTimetableTerms(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db } = ctx;
  const terms = await db.select(TIMETABLE_TERM_COLUMNS).from(T()).where(eq(T().tenantId, tenant.id));
  const counts = await db
    .select({ termId: S().termId, n: sql`count(distinct ${S().courseCode})::int` })
    .from(S())
    .where(eq(S().tenantId, tenant.id))
    .groupBy(S().termId);
  const byTerm = new Map(counts.map((c) => [c.termId, Number(c.n)]));
  const out = terms
    .map((t) => ({ ...termOut(t), courseCount: byTerm.get(t.id) || 0 }))
    .sort((a, b) => a.academicYear - b.academicYear || a.catalogueSlot - b.catalogueSlot);
  // archiveOfferings on: each term gains `offerings` (the editor's `offered`
  // marker, timetable-next T5); off: this very array, no extra query.
  const withOfferings = await withTermOfferings(db, tenant, out, (err) => reportIncident(err, req, "backend"));
  return res.status(200).json({ slotsPerYear: adminSlots(tenant), terms: withOfferings });
}

// drizzle-orm 0.45's neon-http driver wraps every driver-level failure in a
// DrizzleQueryError ("Failed query: …", no `.code` of its own) — the real
// Postgres error, including `.code` and the constraint-name `.message`, is
// nested on `.cause`. Checking `err.code`/`err.message` directly (as an
// un-wrapped `pg` driver would have) never matches, so the 409 below could
// never fire; this reads both the top-level and `.cause` shapes.
function isDuplicateTermError(err) {
  const code = err?.code ?? err?.cause?.code;
  const msg = String(err?.cause?.message || err?.message || "");
  return code === "23505" || msg.includes("timetable_terms_tenant_year_slot_idx");
}

// Courses with a session pinned to a week index past the new week count:
// those weeks would silently vanish from every student's timetable.
async function strandedCourses(db, tenantId, termId, weeks) {
  const rows = await db
    .select({ courseCode: S().courseCode, weeks: S().weeks })
    .from(S())
    .where(and(eq(S().tenantId, tenantId), eq(S().termId, termId)));
  const codes = rows.filter((s) => s.weeks?.some((w) => w > weeks)).map((s) => s.courseCode);
  return [...new Set(codes)].sort();
}

const holidayKey = (list) => JSON.stringify((list || []).map((h) => [h.from, h.to]));

function bumpRevisions(db, table, tenantId, termId, now) {
  return db
    .update(table)
    .set({ revision: sql`${table.revision} + 1`, updatedAt: now })
    .where(and(eq(table.tenantId, tenantId), eq(table.termId, termId)));
}

// Stranded-weeks race: strandedCourses() above is a read, the UPDATE after it
// a separate write, and a course save can commit weeks in between. Both
// writers' batches therefore open with this row lock on the term (a batch is
// one transaction, so the lock holds to its end and the writers queue), and
// the shortening UPDATE re-checks the sessions inside that same transaction.
// Raw SQL on purpose: the statement is the contract. Both values are bound.
function lockTerm(db, tenantId, termId) {
  return db.execute(sql`SELECT id FROM timetable_terms WHERE id = ${termId} AND tenant_id = ${tenantId} FOR UPDATE`);
}

// The course writer validated its weeks against the term it READ; a shortening
// can commit between that read and its batch. Placed right after lockTerm, this
// statement re-reads the term's dates under the lock and divides by zero (which
// aborts the whole batch) when they no longer match what was validated.
function assertTermDates(db, tenantId, term) {
  return db.execute(
    sql`SELECT 1 / count(*)::int AS term_unchanged FROM timetable_terms WHERE id = ${term.id} AND tenant_id = ${tenantId} AND lecture_start = ${term.lectureStart}::date AND lecture_end = ${term.lectureEnd}::date`
  );
}

// True while no session of this tenant's term is pinned to a week past `weeks`.
function noStrandedWeeks(tenantId, termId, weeks) {
  return sql`NOT EXISTS (SELECT 1 FROM timetable_sessions s WHERE s.tenant_id = ${tenantId} AND s.term_id = ${termId} AND s.weeks IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(s.weeks) AS w WHERE w > ${weeks}::int))`;
}

const strandedMessage = (codes) =>
  `Shortening the term strands weeks on: ${codes.join(", ")} — edit those courses first`;

// `links` = the archive link statements to append (archive spec §6 A3), [] with
// featureFlags.archiveOfferings off — then the writes are exactly today's.
async function updateTerm(db, tenantId, existing, value, links = []) {
  const datesChanged = existing.lectureStart !== value.lectureStart || existing.lectureEnd !== value.lectureEnd;
  const newWeeks = weekCount(value);
  if (datesChanged) {
    // Fast path with a friendly message; the guarded UPDATE below is the
    // check that cannot race.
    const stranded = await strandedCourses(db, tenantId, existing.id, newWeeks);
    if (stranded.length) return { error: strandedMessage(stranded) };
  }
  const now = new Date();
  const termUpdate = db
    .update(T())
    .set({ ...value, updatedAt: now })
    .where(
      and(
        eq(T().id, existing.id),
        eq(T().tenantId, tenantId),
        ...(datesChanged ? [noStrandedWeeks(tenantId, existing.id, newWeeks)] : [])
      )
    )
    .returning(TIMETABLE_TERM_COLUMNS);
  // Every occurrence date of a published term follows its lecture dates and
  // holidays, and a calendar only re-reads an event whose SEQUENCE grew.
  const calendarChanged = datesChanged || holidayKey(existing.holidays) !== holidayKey(value.holidays);
  const bump = existing.status === "published" && calendarChanged;
  if (!datesChanged && !bump && links.length === 0) {
    const [term] = await termUpdate;
    return { term };
  }
  const [, rows] = await db.batch([
    lockTerm(db, tenantId, existing.id),
    termUpdate,
    ...(bump
      ? [bumpRevisions(db, S(), tenantId, existing.id, now), bumpRevisions(db, E(), tenantId, existing.id, now)]
      : []),
    ...links,
  ]);
  const [term] = rows;
  if (term) return { term };
  // The guard matched nothing: a course save committed weeks past the new
  // count after the read above, or the term is gone.
  if (!(await loadTerm(db, tenantId, existing.id))) return { error: "Term not found", status: 404 };
  const stranded = await strandedCourses(db, tenantId, existing.id, newWeeks);
  if (stranded.length) return { error: strandedMessage(stranded), status: 409 };
  return { error: "The term changed while saving. Reload and try again.", status: 409 };
}

export async function handleTimetableTermSave(req, res, ctx) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db } = ctx;
  const body = req.body || {};
  const r = normalizeTerm(body, adminSlots(tenant));
  if (r.error) return res.status(400).json({ error: r.error });
  try {
    if (body.id != null) {
      const existing = await loadTerm(db, tenant.id, body.id);
      if (!existing) return res.status(404).json({ error: "Term not found" });
      const links = withArchiveLinks(db, tenant, [], { termId: existing.id });
      const u = await updateTerm(db, tenant.id, existing, r.value, links);
      if (u.error) return res.status(u.status || 400).json({ error: u.error });
      await bustTimetableCache(tenant.id);
      return res.status(200).json({ term: termOut(u.term) });
    }
    const insert = db
      .insert(T())
      .values({ ...r.value, tenantId: tenant.id })
      .returning(TIMETABLE_TERM_COLUMNS);
    // The new term's id is unknown until the insert runs, so its archive link
    // is found by (year, slot), unique per tenant, in the same batch.
    const links = withArchiveLinks(db, tenant, [], {
      academicYear: r.value.academicYear,
      catalogueSlot: r.value.catalogueSlot,
    });
    const [term] = links.length ? (await db.batch([insert, ...links]))[0] : await insert;
    return res.status(200).json({ term: termOut(term) });
  } catch (err) {
    if (isDuplicateTermError(err)) {
      return res.status(409).json({ error: "A term for this year and slot already exists" });
    }
    throw err;
  }
}

export async function handleTimetableTermStatus(req, res, ctx) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db } = ctx;
  const { id, status } = req.body || {};
  if (status !== "draft" && status !== "published") return res.status(400).json({ error: "Invalid status" });
  const existing = await loadTerm(db, tenant.id, id);
  if (!existing) return res.status(404).json({ error: "Term not found" });
  const [term] = await db
    .update(T())
    .set({ status, publishedAt: status === "published" ? new Date() : null, updatedAt: new Date() })
    .where(and(eq(T().id, existing.id), eq(T().tenantId, tenant.id)))
    .returning(TIMETABLE_TERM_COLUMNS);
  await bustTimetableCache(tenant.id);
  return res.status(200).json({ term: termOut(term) });
}

export async function handleTimetableTermDelete(req, res, ctx) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db } = ctx;
  const existing = await loadTerm(db, tenant.id, req.body?.id);
  if (!existing) return res.status(404).json({ error: "Term not found" });
  if (existing.status !== "draft")
    return res.status(409).json({ error: "Move the term back to draft before deleting it" });
  const del = db.delete(T()).where(and(eq(T().id, existing.id), eq(T().tenantId, tenant.id), eq(T().status, "draft")));
  // The term's sessions and exams go with it (FK cascade); with
  // archiveOfferings on, the link statements in the same batch demote the
  // timetable offerings they leave without rows (archive spec §5.3 steps 3-4).
  const links = withArchiveLinks(db, tenant, [], { termId: existing.id });
  await (links.length ? db.batch([del, ...links]) : del);
  await bustTimetableCache(tenant.id);
  return res.status(200).json({ ok: true });
}

/** One course's stored sessions and exams in one term (explicit columns, tenant-scoped). */
async function loadCourseRows(db, tenantId, termId, courseCode) {
  const sessions = await db
    .select(TIMETABLE_SESSION_COLUMNS)
    .from(S())
    .where(and(eq(S().tenantId, tenantId), eq(S().termId, termId), eq(S().courseCode, courseCode)));
  const exams = await db
    .select(TIMETABLE_EXAM_COLUMNS)
    .from(E())
    .where(and(eq(E().tenantId, tenantId), eq(E().termId, termId), eq(E().courseCode, courseCode)));
  return { sessions, exams };
}

const validCode = (c) => typeof c === "string" && c.trim().length > 0 && c.length <= 64;

export async function handleTimetableCourse(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db } = ctx;
  const termId = Number(req.query?.termId);
  const code = req.query?.code;
  if (!validCode(code)) return res.status(400).json({ error: "Missing course code" });
  const term = await loadTerm(db, tenant.id, termId);
  if (!term) return res.status(404).json({ error: "Term not found" });
  const rows = await loadCourseRows(db, tenant.id, term.id, code.trim());
  return res.status(200).json({ sessions: rows.sessions.map(sessionOut), exams: rows.exams.map(examOut) });
}

function normalizeAll(list, fn) {
  const out = [];
  for (const [i, raw] of list.entries()) {
    const r = fn(raw);
    if (r.error) return { error: `Row ${i + 1}: ${r.error}` };
    out.push(r.value);
  }
  return { value: out };
}

// Timetable rows for a code outside the tenant's catalogue could never be
// matched to a plan entry: they would sit in the table as orphans.
async function courseExists(db, tenantId, code) {
  const [row] = await db
    .select({ code: schema.courses.code })
    .from(schema.courses)
    .where(and(eq(schema.courses.tenantId, tenantId), eq(schema.courses.code, code)))
    .limit(1);
  return !!row;
}

// The write list for one course save, as plain descriptors (no db): sessions
// before exams, each as inserts, updates, deletes. A row's own `id` never
// reaches an insert's values or an update's set; the update targets `id` from
// the diff, which diffRows only takes from rows already loaded for this course.
export function buildCourseWrites(sDiff, eDiff, base, now) {
  const writes = [];
  for (const [table, diff] of [
    ["sessions", sDiff],
    ["exams", eDiff],
  ]) {
    for (const { id: _id, ...row } of diff.toInsert) writes.push({ table, op: "insert", values: { ...base, ...row } });
    for (const { id, row, revision } of diff.toUpdate) {
      const { id: _ignored, ...fields } = row;
      writes.push({ table, op: "update", id, set: { ...fields, revision, updatedAt: now } });
    }
    for (const id of diff.toDelete) writes.push({ table, op: "delete", id });
  }
  return writes;
}

const WRITE_TABLES = { sessions: S, exams: E };

function toQuery(db, tenantId, w) {
  const table = WRITE_TABLES[w.table]();
  if (w.op === "insert") return db.insert(table).values(w.values);
  const where = and(eq(table.id, w.id), eq(table.tenantId, tenantId));
  if (w.op === "update") return db.update(table).set(w.set).where(where);
  return db.delete(table).where(where);
}

// Validates raw rows against the term: { sessions, exams } normalised, or { error }.
function normalizeCourseRows(term, sessionsIn, examsIn) {
  const weeks = weekCount(term);
  const sessions = normalizeAll(sessionsIn, (r) => normalizeSession(r, weeks));
  if (sessions.error) return { error: sessions.error };
  const exams = normalizeAll(examsIn, normalizeExam);
  if (exams.error) return { error: exams.error };
  const groupError = checkGroups(sessions.value);
  if (groupError) return { error: groupError };
  return { sessions: sessions.value, exams: exams.value };
}

/**
 * Saves one course's whole timetable for one term: the desired session and
 * exam lists (rows that keep an `id` are updates, rows without one inserts,
 * stored rows left out are deletes). The per-course row cap (MAX_ROWS), validation, the update-preserving diff
 * (ids and revisions stay stable, so calendar UIDs do), ONE batch under the
 * term row lock with the term-date re-check, then the timetable cache bust.
 *
 * Shared by the admin editor (handleTimetableCourseSave) and the integrations
 * apply step (api/_lib/integrations/entities/timetable.js), so a connector can never write a
 * timetable row the editor would refuse. `term` must already be the caller's
 * tenant's term (loaded with tenant_id); every statement is tenant-scoped.
 *
 * `opts` lets a caller that saves many courses at once batch the reads around
 * the save: `current` (this course's stored rows, read by the caller — the diff
 * and the desired lists then come from the same snapshot), `courseKnown` (the
 * catalogue check, done for many codes in one read), `bust: false` (the caller
 * busts the timetable cache once) and `reload: false` (no read-back; sessions
 * and exams are then absent from the result). `tenant` (the tenant row, same
 * tenant as `tenantId`) appends the archive link statements when
 * featureFlags.archiveOfferings is on (api/_lib/archive/timetableLinks.js);
 * without it the batch is the row writes alone.
 *
 * @param {{current?: {sessions: object[], exams: object[]}, courseKnown?: boolean,
 *   bust?: boolean, reload?: boolean, tenant?: object}} [opts]
 * @returns {Promise<{status: number, error: string} | {sessions?: object[], exams?: object[],
 *   wrote: boolean, changed: {inserted: number, updated: number, deleted: number}}>}
 */
export async function saveCourseTimetable(db, tenantId, term, courseCode, sessionsIn, examsIn, opts = {}) {
  if (sessionsIn.length > MAX_ROWS || examsIn.length > MAX_ROWS) return { status: 400, error: "Too many rows" };
  const rows = normalizeCourseRows(term, sessionsIn, examsIn);
  if (rows.error) return { status: 400, error: rows.error };
  // An empty save only deletes, so it stays allowed for a course that has since
  // left the catalogue; anything that writes rows must name a real course.
  const writesRows = rows.sessions.length > 0 || rows.exams.length > 0;
  const known = writesRows && (opts.courseKnown ?? (await courseExists(db, tenantId, courseCode)));
  if (writesRows && !known) return { status: 400, error: "unknown course" };

  const current = opts.current ?? (await loadCourseRows(db, tenantId, term.id, courseCode));
  const sDiff = diffRows(current.sessions, rows.sessions, sessionKey);
  const eDiff = diffRows(current.exams, rows.exams, examKey);
  if (sDiff.unknownIds.length || eDiff.unknownIds.length) {
    return { status: 400, error: "Some rows no longer exist. Reload the course and try again." };
  }

  const base = { tenantId, termId: term.id, courseCode };
  const writes = buildCourseWrites(sDiff, eDiff, base, new Date()).map((w) => toQuery(db, tenantId, w));
  if (writes.length) {
    // Same term lock as updateTerm: a shortening that is mid-flight finishes
    // (or is refused by its own guard) first; one that already committed since
    // our read fails assertTermDates, and nothing is written. The archive links
    // (flag-gated on opts.tenant) run last, after the row writes, in the same batch.
    const guarded = [lockTerm(db, tenantId, term.id), assertTermDates(db, tenantId, term), ...writes];
    try {
      await db.batch(
        opts.tenant ? withArchiveLinks(db, opts.tenant, guarded, { termId: term.id, courseCode }) : guarded
      );
    } catch (err) {
      if (!isDivisionByZero(err)) throw err;
      return { status: 409, error: "The term changed while saving. Reload and try again." };
    }
    if (opts.bust !== false) await bustTimetableCache(tenantId);
  }
  const changed = {
    inserted: sDiff.toInsert.length + eDiff.toInsert.length,
    updated: sDiff.toUpdate.length + eDiff.toUpdate.length,
    deleted: sDiff.toDelete.length + eDiff.toDelete.length,
  };
  const wrote = writes.length > 0;
  if (opts.reload === false) return { wrote, changed };
  const fresh = await loadCourseRows(db, tenantId, term.id, courseCode);
  return { sessions: fresh.sessions, exams: fresh.exams, wrote, changed };
}

export async function handleTimetableCourseSave(req, res, ctx) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db } = ctx;
  const body = req.body || {};
  if (!validCode(body.courseCode)) return res.status(400).json({ error: "Missing course code" });
  const sessionsIn = Array.isArray(body.sessions) ? body.sessions : [];
  const examsIn = Array.isArray(body.exams) ? body.exams : [];
  // Checked before the term lookup, as before the extraction (saveCourseTimetable re-checks for its other callers).
  if (sessionsIn.length > MAX_ROWS || examsIn.length > MAX_ROWS)
    return res.status(400).json({ error: "Too many rows" });
  const term = await loadTerm(db, tenant.id, body.termId);
  if (!term) return res.status(404).json({ error: "Term not found" });
  const saved = await saveCourseTimetable(db, tenant.id, term, body.courseCode.trim(), sessionsIn, examsIn, {
    tenant,
  });
  if (saved.error) return res.status(saved.status).json({ error: saved.error });
  return res.status(200).json({
    sessions: saved.sessions.map(sessionOut),
    exams: saved.exams.map(examOut),
    changed: saved.changed,
  });
}
