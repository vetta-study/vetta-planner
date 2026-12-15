// The sessions CSV importer's parser and planner (contract: SESSION_CSV_HEADER in
// ./csv.js), shared by scripts/timetable-import.mjs and the `timetable-feed`
// connector (api/_lib/integrations/providers/timetableFeed.js): one parser, so a
// feed and a hand-run import accept and reject exactly the same files. Pure.

import { stripFormulaGuard } from "./csv.js";
import { checkGroups, normalizeSession } from "./rows.js";

const KIND_ALIAS = {
  lecture: "lecture",
  vo: "lecture",
  tutorial: "tutorial",
  ue: "tutorial",
  ü: "tutorial",
  lab: "lab",
  pr: "lab",
};
const DAY = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, mo: 1, di: 2, mi: 3, do: 4, fr: 5, sa: 6 };

export function splitCsvLine(line) {
  const out = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

function hm(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s || "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : Number.NaN;
}

export function parseImportCsv(text) {
  const lines = text
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .filter((l) => l.trim());
  const header = splitCsvLine(lines[0] || "").map((h) => h.toLowerCase());
  const col = (name) => header.indexOf(name);
  const need = ["module_code", "kind", "group", "weekday", "start", "end", "weeks", "room"];
  const missing = need.filter((n) => col(n) === -1);
  if (missing.length) return { rows: [], errors: [`missing columns: ${missing.join(", ")}`] };
  const rows = [];
  const errors = [];
  for (let i = 1; i < lines.length; i++) {
    const f = splitCsvLine(lines[i]);
    // csvCell puts an apostrophe in front of a cell that would be a spreadsheet formula
    const get = (n) => stripFormulaGuard(f[col(n)] ?? "");
    const code = get("module_code");
    const kind = KIND_ALIAS[get("kind").toLowerCase()];
    const dayRaw = get("weekday").toLowerCase();
    const weekday = DAY[dayRaw] ?? (Number.isInteger(Number(dayRaw)) ? Number(dayRaw) : Number.NaN);
    const weeksRaw = get("weeks").toLowerCase();
    const weeks =
      !weeksRaw || weeksRaw === "all"
        ? null
        : weeksRaw
            .split(/[;\s]+/)
            .filter(Boolean)
            .map(Number);
    const r = normalizeSession(
      {
        kind,
        groupLabel: get("group"),
        weekday,
        startMin: hm(get("start")),
        endMin: hm(get("end")),
        weeks,
        room: get("room"),
        note: null,
      },
      60 // bounds are re-checked against the real term's week count in planImport()
    );
    if (!code) errors.push(`line ${i + 1}: missing module_code`);
    else if (r.error) errors.push(`line ${i + 1} (${code}): ${r.error}`);
    else rows.push({ code, session: r.value });
  }
  return { rows, errors };
}

// Groups parsed rows by course, applying the checks that need the real term
// and catalogue (unknown codes, out-of-range weeks, unbalanced groups). Pure
// and DB-free: `knownCodes` and `weekCount` are already resolved by the
// caller. Returns every problem in one `errors` list (parse errors passed in
// plus everything found here) so the caller's abort check is a single
// `errors.length` read.
export function planImport(rows, parseErrors, knownCodes, weekCount) {
  const errors = [...parseErrors];
  const rawByCode = new Map();
  for (const r of rows) {
    if (!knownCodes.has(r.code)) {
      errors.push(`${r.code}: not in the catalogue, skipped`);
      continue;
    }
    if (r.session.weeks?.some((w) => w > weekCount)) {
      errors.push(`${r.code}: weeks beyond ${weekCount}, skipped row`);
      continue;
    }
    if (!rawByCode.has(r.code)) rawByCode.set(r.code, []);
    rawByCode.get(r.code).push(r.session);
  }
  const byCode = new Map();
  for (const [code, incoming] of rawByCode) {
    const groupError = checkGroups(incoming);
    if (groupError) {
      errors.push(`${code}: ${groupError}, skipped course`);
      continue;
    }
    byCode.set(code, incoming);
  }
  return { byCode, errors };
}
