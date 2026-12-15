// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// GET /api/admin/timetable-catalogue?tenant=<slug>&termId=<id>[&column=<code>][&format=csv]
// The whole-catalogue timetable of one term for the admin "All courses" tab
// (timetable spec 2026-10-04 §6.6, T6 v0). Drafts included: admins only.
//
// v0 reads sessions/exams by term_id, inner-joined to `courses` on
// (tenant_id, code) so rows of a code that left the catalogue never surface.
// v1 (after T5) moves to course_offerings — not built here.
//
// 404 unless featureFlags.timetableCatalogue === true, checked before any
// read. Every read is scoped by ctx.tenant.id (never by a query parameter)
// and names its columns: no bare select() on timetable_* or courses.

import { and, asc, eq } from "drizzle-orm";
import { schema } from "../../../db/client.js";
import { catalogueSlotOf } from "../../../src/lib/planStructure.js";
import { sessionsToCsv } from "../../../src/lib/timetable/csv.js";
import { examOut, sessionOut } from "../timetableData.js";
import { adminSlots } from "./timetableEditor.js";

const T = () => schema.timetableTerms;
const S = () => schema.timetableSessions;
const E = () => schema.timetableExams;
const C = () => schema.courses;

const termColumns = () => ({
  id: T().id,
  label: T().label,
  status: T().status,
  academicYear: T().academicYear,
  catalogueSlot: T().catalogueSlot,
});
const sessionColumns = () => ({
  id: S().id,
  termId: S().termId,
  courseCode: S().courseCode,
  kind: S().kind,
  groupLabel: S().groupLabel,
  weekday: S().weekday,
  startMin: S().startMin,
  endMin: S().endMin,
  weeks: S().weeks,
  room: S().room,
  note: S().note,
  revision: S().revision,
});
const examColumns = () => ({
  id: E().id,
  termId: E().termId,
  courseCode: E().courseCode,
  date: E().date,
  startMin: E().startMin,
  endMin: E().endMin,
  room: E().room,
  label: E().label,
  revision: E().revision,
});
const courseColumns = () => ({
  code: C().code,
  name: C().name,
  category: C().category,
  tracksCodes: C().tracksCodes,
  ec: C().ec,
  quarters: C().quarters,
  discontinued: C().discontinued,
});

const sessionOrder = (a, b) =>
  a.weekday - b.weekday ||
  a.startMin - b.startMin ||
  a.kind.localeCompare(b.kind) ||
  (a.groupLabel || "").localeCompare(b.groupLabel || "") ||
  a.id - b.id;
const examOrder = (a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin || a.id - b.id;
const byCode = (a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);

// Day x hour load: a weekly session counts once in every clock hour it
// overlaps (09:45-11:15 -> 9, 10, 11). The unit is weekly session slots, not
// students and not dated occurrences.
export function loadByHour(sessions) {
  const cells = new Map();
  for (const s of sessions) {
    for (let h = Math.floor(s.startMin / 60); h * 60 < s.endMin; h++) {
      const k = s.weekday * 100 + h;
      cells.set(k, (cells.get(k) || 0) + 1);
    }
  }
  return [...cells]
    .sort((a, b) => a[0] - b[0])
    .map(([k, n]) => ({ weekday: Math.floor(k / 100), hour: k % 100, sessions: n }));
}

const offeredIn = (course, slot, slotsPerYear) =>
  Array.isArray(course.quarters) &&
  course.quarters.some((q) => Number.isInteger(q) && catalogueSlotOf(q, slotsPerYear, 0) === slot);

// Pure: the loaded rows -> the response body (minus `term`). `column` keeps
// only courses whose tracks_codes contain it (the pre-programme filter, §6.6).
export function buildCatalogue({ term, sessions, exams, courses, slotsPerYear, column = null }) {
  const catalogue = new Map(courses.map((c) => [c.code, c]));
  const inColumn = (c) => !column || (Array.isArray(c.tracksCodes) && c.tracksCodes.includes(column));
  const rows = new Map();
  const rowFor = (code) => {
    const c = catalogue.get(code);
    if (!c || !inColumn(c)) return null;
    if (!rows.has(code)) {
      rows.set(code, {
        code,
        name: c.name,
        category: c.category ?? null,
        columns: Array.isArray(c.tracksCodes) ? c.tracksCodes : [],
        ec: c.ec,
        sessions: [],
        exams: [],
      });
    }
    return rows.get(code);
  };
  for (const s of sessions) rowFor(s.courseCode)?.sessions.push(sessionOut(s));
  for (const x of exams) rowFor(x.courseCode)?.exams.push(examOut(x));
  const out = [...rows.values()].sort(byCode);
  for (const r of out) {
    r.sessions.sort(sessionOrder);
    r.exams.sort(examOrder);
  }
  const timed = new Set(out.filter((r) => r.sessions.length).map((r) => r.code));
  const uncovered = courses
    .filter((c) => !c.discontinued && inColumn(c) && !timed.has(c.code))
    .filter((c) => offeredIn(c, term.catalogueSlot, slotsPerYear))
    .map((c) => ({ code: c.code, name: c.name, category: c.category ?? null }))
    .sort(byCode);
  return { courses: out, uncovered, load: loadByHour(out.flatMap((r) => r.sessions)) };
}

async function loadRows(db, tenantId, termId) {
  const sessions = db
    .select(sessionColumns())
    .from(S())
    .innerJoin(C(), and(eq(C().tenantId, S().tenantId), eq(C().code, S().courseCode)))
    .where(and(eq(S().tenantId, tenantId), eq(S().termId, termId)))
    .orderBy(asc(S().courseCode), asc(S().id));
  const exams = db
    .select(examColumns())
    .from(E())
    .innerJoin(C(), and(eq(C().tenantId, E().tenantId), eq(C().code, E().courseCode)))
    .where(and(eq(E().tenantId, tenantId), eq(E().termId, termId)))
    .orderBy(asc(E().courseCode), asc(E().id));
  const courses = db.select(courseColumns()).from(C()).where(eq(C().tenantId, tenantId));
  const [s, e, c] = await Promise.all([sessions, exams, courses]);
  return { sessions: s, exams: e, courses: c };
}

const fileSafe = (s) =>
  String(s)
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "term";

export async function handleTimetableCatalogue(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db, slug } = ctx;
  if (tenant?.featureFlags?.timetableCatalogue !== true) return res.status(404).json({ error: "Not found" });
  const q = req.query || {};
  const termId = /^\d+$/.test(String(q.termId ?? "")) ? Number(q.termId) : null;
  if (!Number.isSafeInteger(termId)) return res.status(400).json({ error: "Missing termId" });
  const format = q.format ?? "json";
  if (format !== "json" && format !== "csv") return res.status(400).json({ error: "format must be json or csv" });
  const column = q.column == null || q.column === "" ? null : String(q.column);
  if (column && column.length > 64) return res.status(400).json({ error: "Invalid column" });

  const [term] = await db
    .select(termColumns())
    .from(T())
    .where(and(eq(T().id, termId), eq(T().tenantId, tenant.id)))
    .limit(1);
  if (!term) return res.status(404).json({ error: "Term not found" });

  const rows = await loadRows(db, tenant.id, term.id);
  const body = buildCatalogue({ term, ...rows, slotsPerYear: adminSlots(tenant), column });

  if (format === "csv") {
    const csv = sessionsToCsv(body.courses.flatMap((c) => c.sessions.map((session) => ({ code: c.code, session }))));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="vetta-timetable-${fileSafe(slug)}-${fileSafe(term.label)}.csv"`
    );
    return res.status(200).send(csv);
  }
  return res.status(200).json({
    term: {
      id: term.id,
      label: term.label,
      status: term.status,
      academicYear: term.academicYear,
      slot: term.catalogueSlot,
    },
    ...body,
  });
}
