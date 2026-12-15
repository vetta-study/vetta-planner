// Row <-> wire-format conversions shared by CourseEditor. Kept separate so
// CourseEditor.jsx stays under the ~300-line split threshold (Task 11 brief).
// Rows always hold startMin/endMin as raw "HH:MM" text (see timeInput.js);
// only the canonical (wire) shape uses parsed minute integers.
//
// Also holds the cell/button styles shared by CourseSessionsTable.jsx and
// CourseExamsTable.jsx (fix round 1: these were duplicated verbatim).

import { bd, P, T } from "../../lib/theme.js";
import { formatHm, parseHm } from "./timeInput.js";

export const CELL_INPUT = {
  width: "100%",
  boxSizing: "border-box",
  fontSize: 12,
  fontFamily: bd,
  color: P.ink,
  background: P.card,
  border: `1px solid ${P.borderMd}`,
  borderRadius: T.rSm,
  padding: "5px 7px",
};

// Red border on anything parseHm can't read — shared invalid-time-cell look
// for the session/exam start and end inputs.
export function timeInputStyle(text) {
  const invalid = parseHm(text) == null;
  return { ...CELL_INPUT, borderColor: invalid ? P.redBd : P.borderMd };
}

// "+ Session" / "+ Exam" ghost button under each table.
export const GHOST_ADD_BTN = {
  fontSize: 12,
  fontWeight: 600,
  fontFamily: bd,
  padding: "6px 12px",
  borderRadius: T.rBtn,
  border: `1px solid ${P.borderMd}`,
  background: P.card,
  color: P.slate,
  cursor: "pointer",
};

let keySeed = 0;
// New rows have no `id` and need a client-only React key. crypto.randomUUID()
// isn't guaranteed in every test/legacy environment, hence the fallback.
export function newKey() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  keySeed += 1;
  return `row-${keySeed}`;
}

export const toSessionRow = (s) => ({
  _key: newKey(),
  id: s.id,
  kind: s.kind,
  groupLabel: s.groupLabel || "",
  weekday: s.weekday,
  startMin: formatHm(s.startMin),
  endMin: formatHm(s.endMin),
  weeks: s.weeks ?? null,
  room: s.room || "",
  note: s.note || "",
});

export const toExamRow = (x) => ({
  _key: newKey(),
  id: x.id,
  date: x.date,
  startMin: formatHm(x.startMin),
  endMin: formatHm(x.endMin),
  room: x.room || "",
  label: x.label || "",
});

export const canonSessions = (list) =>
  list.map((s) => ({
    id: s.id ?? null,
    kind: s.kind,
    groupLabel: s.groupLabel || null,
    weekday: s.weekday,
    startMin: s.startMin,
    endMin: s.endMin,
    weeks: s.weeks ?? null,
    room: s.room || null,
    note: s.note || null,
  }));

export const canonExams = (list) =>
  list.map((x) => ({
    id: x.id ?? null,
    date: x.date,
    startMin: x.startMin,
    endMin: x.endMin,
    room: x.room || null,
    label: x.label || null,
  }));
