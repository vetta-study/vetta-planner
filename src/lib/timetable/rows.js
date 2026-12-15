// Validation and diff for admin-entered timetable rows. Shared by the admin
// API (authoritative), the admin editor (inline hints) and the import script.
// The diff keeps row ids, and revisions, stable for unchanged rows. That is
// what keeps calendar UIDs stable (spec §6, §9).

import { KINDS } from "./attended.js";
import { isIsoDate, toDayNumber } from "./dates.js";

export const TIMEZONES = ["Europe/Berlin", "Europe/Amsterdam"];

export const str = (v, max) => {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
};
export const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
export const timesOk = (a, b) => isInt(a, 0, 1440) && isInt(b, 0, 1440) && a < b;

export function normalizeTerm(raw, slotsPerYear) {
  const r = raw || {};
  const label = str(r.label, 64);
  if (!label) return { error: "Label is required" };
  if (!isInt(r.academicYear, 2000, 2100)) return { error: "Academic year must be a year like 2026" };
  if (!isInt(r.catalogueSlot, 1, slotsPerYear)) return { error: `Slot must be between 1 and ${slotsPerYear}` };
  if (!isIsoDate(r.lectureStart) || !isIsoDate(r.lectureEnd)) return { error: "Lecture dates must be YYYY-MM-DD" };
  const span = toDayNumber(r.lectureEnd) - toDayNumber(r.lectureStart);
  if (span < 0 || span > 400) return { error: "Lecture end must be after start, within 400 days" };
  if (!TIMEZONES.includes(r.timezone)) return { error: "Unsupported timezone" };
  const rawHolidays = Array.isArray(r.holidays) ? r.holidays : [];
  if (rawHolidays.length > 20) return { error: "At most 20 holiday ranges" };
  const holidays = [];
  for (const h of rawHolidays) {
    if (!isIsoDate(h?.from) || !isIsoDate(h?.to) || h.from > h.to)
      return { error: "Each holiday needs from <= to (YYYY-MM-DD)" };
    holidays.push({ from: h.from, to: h.to, ...(str(h.label, 64) ? { label: str(h.label, 64) } : {}) });
  }
  return {
    value: {
      label,
      academicYear: r.academicYear,
      catalogueSlot: r.catalogueSlot,
      lectureStart: r.lectureStart,
      lectureEnd: r.lectureEnd,
      holidays,
      timezone: r.timezone,
    },
  };
}

export function normalizeSession(raw, weekCount) {
  const r = raw || {};
  if (!KINDS.includes(r.kind)) return { error: "Kind must be lecture, tutorial or lab" };
  if (!isInt(r.weekday, 1, 6)) return { error: "Day must be Monday to Saturday" };
  if (!timesOk(r.startMin, r.endMin)) return { error: "End time must be after start time" };
  let weeks = null;
  if (r.weeks != null) {
    if (!Array.isArray(r.weeks) || !r.weeks.length) return { error: "Pick at least one week, or All" };
    if (!r.weeks.every((w) => isInt(w, 1, weekCount))) return { error: `Weeks must be between 1 and ${weekCount}` };
    weeks = [...new Set(r.weeks)].sort((a, b) => a - b);
  }
  const value = {
    kind: r.kind,
    groupLabel: str(r.groupLabel, 16),
    weekday: r.weekday,
    startMin: r.startMin,
    endMin: r.endMin,
    weeks,
    room: str(r.room, 128),
    note: str(r.note, 200),
  };
  if (Number.isInteger(r.id)) value.id = r.id;
  return { value };
}

export function normalizeExam(raw) {
  const r = raw || {};
  if (!isIsoDate(r.date)) return { error: "Exam date must be YYYY-MM-DD" };
  if (!timesOk(r.startMin, r.endMin)) return { error: "Exam end time must be after start time" };
  const value = {
    date: r.date,
    startMin: r.startMin,
    endMin: r.endMin,
    room: str(r.room, 128),
    label: str(r.label, 64),
  };
  if (Number.isInteger(r.id)) value.id = r.id;
  return { value };
}

// Within one kind a course's sessions are either all grouped or all ungrouped.
export function checkGroups(sessions) {
  for (const kind of KINDS) {
    const list = sessions.filter((s) => s.kind === kind);
    const grouped = list.filter((s) => s.groupLabel).length;
    if (grouped && grouped !== list.length) return `Every ${kind} needs a group, or none of them`;
  }
  return null;
}

// Where and when a session meets, without the admin's `note`. The import
// script matches on this so an annotated row survives a re-import.
export const slotKey = (r) =>
  JSON.stringify([r.kind, r.groupLabel ?? null, r.weekday, r.startMin, r.endMin, r.weeks ?? null, r.room ?? null]);

// Full content identity for the editor diff: a note change is a change.
export const sessionKey = (r) => JSON.stringify([slotKey(r), r.note ?? null]);

export const examKey = (r) => JSON.stringify([r.date, r.startMin, r.endMin, r.room ?? null, r.label ?? null]);

export function diffRows(existing, incoming, keyFn) {
  const byId = new Map(existing.map((r) => [r.id, r]));
  const sent = new Set();
  const out = { toInsert: [], toUpdate: [], toDelete: [], unknownIds: [] };
  for (const row of incoming) {
    if (row.id == null) {
      out.toInsert.push(row);
      continue;
    }
    if (!byId.has(row.id) || sent.has(row.id)) {
      out.unknownIds.push(row.id);
      continue;
    }
    sent.add(row.id);
    const old = byId.get(row.id);
    if (keyFn(old) !== keyFn(row)) out.toUpdate.push({ id: row.id, row, revision: (old.revision || 0) + 1 });
  }
  out.toDelete = existing.filter((r) => !sent.has(r.id)).map((r) => r.id);
  return out;
}
