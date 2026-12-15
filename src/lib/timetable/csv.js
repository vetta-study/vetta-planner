// The sessions CSV contract of scripts/timetable-import.mjs, written in ONE
// place: the TUM fetch script (eventsToCsv) and the admin "All courses"
// export (api/_lib/admin/timetableCatalogue.js) both format rows here, so an
// export edited in Excel goes straight back through the importer
// (timetable spec §6.6).

import { fmtMin } from "./dates.js";

export const SESSION_CSV_HEADER = "module_code,kind,group,weekday,start,end,weeks,room";

// Quotes a cell only when it holds a quote or a comma, exactly as the fetch
// script always has (its committed CSVs are byte-identical through this).
// A line break would split the row for the importer's line-based reader, so
// it becomes a space. A cell starting with = + - @ or a tab is a live formula
// when opened in a spreadsheet (hostile room or group string), so it gets an
// apostrophe in front; scripts/timetable-import.mjs strips it again (stripFormulaGuard).
export function csvCell(value) {
  const s = neutraliseFormula(value == null ? "" : String(value).replace(/\r\n|[\r\n]/g, " "));
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// The spreadsheet-formula guard on its own, for every CSV that leaves the
// building (also api/_lib/admin/institutionDemand.js demandToCsv): an
// apostrophe where a cell can start and a trigger (TRIGGER) follows (quotes and
// spaces in between are looked through), and before a leading CR (OWASP's
// list). A cell can start at the start of the value, and also right after a
// ';' or a line break inside it: German Excel (TUM's) opens a .csv split on ';'
// and honours quotes only at the start of a ';' field, so there the text after
// a ';' — or after a line break inside a quoted cell — begins a cell of its
// own. Ordinary line breaks and text are left alone.
// = + - @ tab, the pipe (DDE: |cmd), and the full-width ＝ ＋ － ＠ some
// spreadsheets also read as an operator.
const TRIGGER = "[=+\\-@\\t|＝＋－＠]";
const FORMULA_START = new RegExp(`(?<=^|[;\\r\\n])(?=[ "]*${TRIGGER})|^(?=\\r)`, "g");
export function neutraliseFormula(s) {
  return s.replace(FORMULA_START, "'");
}

// The importer's inverse of neutraliseFormula for a timetable cell (whose line
// breaks csvCell already turned into spaces): every apostrophe it added goes.
const FORMULA_GUARD = new RegExp(`(?<=^|;)'(?=[ "]*${TRIGGER})`, "g");
export function stripFormulaGuard(s) {
  return s.replace(FORMULA_GUARD, "");
}

// One CSV line from already-formatted fields (strings or numbers).
export function sessionCsvRow({ code, kind, group, weekday, start, end, weeks, room }) {
  return [code, kind, group, weekday, start, end, weeks, room].map(csvCell).join(",");
}

// A stored session (sessionOut shape) -> its importer fields.
export function sessionCsvFields(code, s) {
  return {
    code,
    kind: s.kind,
    group: s.groupLabel || "",
    weekday: s.weekday,
    start: fmtMin(s.startMin),
    end: fmtMin(s.endMin),
    weeks: Array.isArray(s.weeks) && s.weeks.length ? s.weeks.join(";") : "all",
    room: s.room || "",
  };
}

// [{ code, session }] -> a whole importer file, header first, one trailing newline.
export function sessionsToCsv(rows) {
  const lines = [SESSION_CSV_HEADER];
  for (const { code, session } of rows) lines.push(sessionCsvRow(sessionCsvFields(code, session)));
  return `${lines.join("\n")}\n`;
}
