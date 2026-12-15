// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Split out of api/_lib/admin/institution.js (2026-09-24 cleanup pass): the
// per-programme-term module demand forecast and its CSV export. Pure
// extraction — behaviour and every export name are unchanged; institution.js
// re-exports everything below so existing importers (api/_lib/adminTools.js,
// api/_lib/admin/reports.js, institution.test.js) keep working unmodified.

import { sql } from "drizzle-orm";
import { neutraliseFormula } from "../../../src/lib/timetable/csv.js";
import { compulsoryForPlanSql, currentPlansCte, MIN_COHORT_K, num, round1, toRows } from "./shared.js";

// Courses returned per programme term in the demand forecast. The full ranked list is
// what the CSV export carries; the dashboard only ever renders a head.
const DEMAND_TOP_N = 30;
// Electives listed in the cross-term summary (Courses table, PDF report).
const ELECTIVE_TOP_N = 10;

// Ranks and totals one view (all planned, or elective-only) of a term.
function summariseDemandView(courses, key, topN) {
  const ranked = courses
    .filter((c) => (c[key] ?? 0) > 0)
    .sort((a, b) => b[key] - a[key] || a.code.localeCompare(b.code));
  return {
    moduleCount: ranked.length,
    // Distinct-student counts are per module, so they cannot be summed into
    // a headcount — seatCount is exactly what it says: total seats demanded.
    seatCount: ranked.reduce((s, c) => s + c[key], 0),
    studentEc: round1(ranked.reduce((s, c) => s + (c.ec == null ? 0 : c.ec * c[key]), 0)),
    courses: ranked.slice(0, topN),
    truncated: Math.max(0, ranked.length - topN),
  };
}

// "Elective" is per student, the same predicate as the demand forecast's
// "Electives only" view (getDemandForecast below, mirroring
// isCompulsory() in src/lib/validation.js): a core course is compulsory on the
// tracks it is tagged with, a profile course only on a matching track AND
// profile — so a module core on one track is an elective pick on another.
// One predicate: compulsoryForPlanSql in shared.js.
//
// Counted ACROSS terms (a student once per module however many terms it sits
// in), which is what the Overview tile and the Courses answer both show; the
// per-term forecast below counts per term and so can differ from it.
export async function getElectiveDemandSummary(db, tid) {
  const res = await db.execute(sql`
    WITH ${currentPlansCte(tid)},
    picks AS (
      SELECT
        pc.course_code AS code,
        p.user_id,
        ${compulsoryForPlanSql()} AS required
      FROM current_plans p
      JOIN plan_courses pc ON pc.plan_id = p.id AND pc.variant = p.active_variant
      LEFT JOIN courses c ON c.tenant_id = p.tenant_id AND c.code = pc.course_code
    ),
    demand AS (
      SELECT code, count(DISTINCT user_id)::int AS students
      FROM picks
      WHERE NOT required
      GROUP BY 1
      HAVING count(DISTINCT user_id) >= ${MIN_COHORT_K}
    )
    SELECT d.code, c.name, d.students, count(*) OVER ()::int AS in_demand
    FROM demand d
    LEFT JOIN courses c ON c.tenant_id = ${tid} AND c.code = d.code
    ORDER BY d.students DESC, d.code
    LIMIT ${ELECTIVE_TOP_N}
  `);
  const rows = toRows(res);
  const topModules = rows.map((r) => ({ code: r.code, name: r.name ?? r.code, students: num(r.students) }));
  return {
    topModule: topModules[0] ?? null,
    topModules,
    modulesInDemand: rows.length ? num(rows[0].in_demand) : 0,
  };
}

/**
 * Per-programme-term module demand: for every (term, module) pair, how many
 * distinct students currently plan to take it, and the teaching load that
 * implies. NOTE: `term` here is the student's own plan position (assigned_q),
 * not a calendar term — see ACC-06. Labelled "programme term" in the UI.
 *
 * This is the single most valuable artefact for a department: registration
 * numbers, ~1-4 terms before registration exists.
 *
 * Each count is split into students for whom the module is compulsory and
 * students who chose it. "Compulsory" is decided per student, not per course,
 * with the same rule as isCompulsory() in src/lib/validation.js: a core course
 * is compulsory on the tracks it is tagged with, a profile course only on a
 * matching track AND profile. So a module that is core on one track counts as
 * an elective pick for a student on another.
 *
 * Privacy: only each student's current plan is read (current_plans: one plan
 * per student, student memberships only — a Plan B or a staff test plan never
 * adds demand), and any (term, module) cell under MIN_COHORT_K distinct
 * students is dropped in SQL. Stated to prospects as "small groups are hidden".
 * The elective/compulsory split is nulled whenever either half is 1..K-1,
 * since one half plus the total would reveal the other.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {{topN?: number}} [opts]
 */
export async function getDemandForecast(db, tenantId, opts = {}) {
  const topN = opts.topN ?? DEMAND_TOP_N;
  const k = MIN_COHORT_K;

  const rowsRes = await db.execute(sql`
    WITH ${currentPlansCte(tenantId)},
    planned AS (
      SELECT
        pc.assigned_q AS term,
        pc.course_code AS code,
        p.user_id,
        ${compulsoryForPlanSql()} AS required
      FROM plan_courses pc
      JOIN current_plans p ON p.id = pc.plan_id AND pc.variant = p.active_variant
      LEFT JOIN courses c ON c.tenant_id = p.tenant_id AND c.code = pc.course_code
    ),
    per_course AS (
      SELECT
        term,
        code,
        count(DISTINCT user_id)::int AS students,
        (count(DISTINCT user_id) FILTER (WHERE NOT required))::int AS elective_students,
        (count(DISTINCT user_id) FILTER (WHERE required))::int AS required_students
      FROM planned
      GROUP BY 1, 2
    ),
    counted AS (
      SELECT
        *,
        (count(*) FILTER (WHERE students < ${k}) OVER (PARTITION BY term))::int AS hidden_in_term
      FROM per_course
    )
    SELECT
      d.term,
      d.code,
      c.name,
      c.ec,
      c.category,
      c.tracks_codes AS columns,
      d.students,
      CASE WHEN d.elective_students BETWEEN 1 AND ${k - 1} OR d.required_students BETWEEN 1 AND ${k - 1}
        THEN NULL ELSE d.elective_students END AS elective_students,
      CASE WHEN d.elective_students BETWEEN 1 AND ${k - 1} OR d.required_students BETWEEN 1 AND ${k - 1}
        THEN NULL ELSE d.required_students END AS required_students,
      d.hidden_in_term
    FROM counted d
    LEFT JOIN courses c ON c.tenant_id = ${tenantId} AND c.code = d.code
    WHERE d.students >= ${k}
    ORDER BY 1, d.students DESC, 2
  `);

  const byTerm = new Map();
  for (const r of toRows(rowsRes)) {
    const term = num(r.term);
    if (!byTerm.has(term)) byTerm.set(term, { hidden: num(r.hidden_in_term), courses: [] });
    const cols = typeof r.columns === "string" ? JSON.parse(r.columns) : r.columns;
    const ec = r.ec == null ? null : Number(r.ec);
    const students = num(r.students);
    byTerm.get(term).courses.push({
      code: r.code,
      // A plan_course whose catalogue row was deleted still counts as demand —
      // surface it as such rather than dropping the row (that would silently
      // under-report the term total).
      name: r.name || null,
      ec,
      category: r.category || null,
      columns: Array.isArray(cols) ? cols : [],
      students,
      // null = withheld (one half is under the privacy floor), not zero.
      electiveStudents: r.elective_students == null ? null : num(r.elective_students),
      requiredStudents: r.required_students == null ? null : num(r.required_students),
      // Student-EC is the teaching-load proxy a department actually staffs
      // against: 40 students × 5 EC is a different problem from 8 × 5.
      studentEc: ec == null ? null : round1(ec * students),
    });
  }

  const terms = [...byTerm.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([term, { hidden, courses }]) => ({
      term,
      ...summariseDemandView(courses, "students", topN),
      // Modules planned by fewer than MIN_COHORT_K students: counted, never listed.
      hiddenModules: hidden,
      electives: summariseDemandView(courses, "electiveStudents", topN),
    }));

  return { terms, minStudents: k };
}

// ── CSV ──────────────────────────────────────────────────────────────────────
// Universities run capacity planning in Excel, not in a web dashboard. The
// forecast is only actionable once it can be handed to the timetabling office,
// so the export is a first-class output of this module, not an afterthought.

// Quotes a cell holding a quote, comma, semicolon or line break (CR too: a bare
// CR ends a row in Excel). A text cell
// starting with = + - @ or a tab would run as a formula when the office opens
// the file (a module name is admin-controlled text, and since I4 the file also
// leaves through /api/v1/scheduling/demand), so it gets an apostrophe first —
// the csvCell rule of src/lib/timetable/csv.js. Numbers are never guarded.
function csvCell(v) {
  if (v == null) return "";
  const s = typeof v === "number" ? String(v) : neutraliseFormula(String(v));
  return /[",\r\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Programme-term label for the CSV: the tenant's term scheme, else "<quarterLabel|Term> <n>". */
export function demandTermLabeller(tenant) {
  const labels = tenant?.displayConfig?.termScheme?.labels;
  const word = tenant?.rulesConfig?.quarterLabel || "Term";
  return (t) => labels?.[t - 1] || `${word} ${t}`;
}

/**
 * @param {{terms: Array<object>}} demand  full (untruncated) forecast
 * @param {(term: number) => string} termLabel
 */
export function demandToCsv(demand, termLabel = (t) => `Term ${t}`) {
  // ACC-06: named "programme_term" rather than "term" because the number is the
  // student's own plan position, not a calendar term. This file leaves the
  // building for the timetabling office, so the column name is the only thing
  // telling a reader which of the two it is.
  const header = [
    "programme_term",
    "programme_term_label",
    "module_code",
    "module_name",
    "ec",
    "category",
    "columns",
    "students",
    "elective_students",
    "compulsory_students",
    "student_ec",
  ];
  const lines = [header.join(",")];
  for (const t of demand.terms) {
    for (const c of t.courses) {
      lines.push(
        [
          t.term,
          termLabel(t.term),
          c.code,
          c.name,
          c.ec,
          c.category,
          (c.columns || []).join(" "),
          c.students,
          c.electiveStudents,
          c.requiredStudents,
          c.studentEc,
        ]
          .map(csvCell)
          .join(",")
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
