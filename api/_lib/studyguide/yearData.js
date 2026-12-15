// Study guide S3 (docs/plans/2026-10-04-studyguide-next-spec.md §6.3): the
// `?year=` academic-year view of a course, a programme and a regulation.
//
// GATE. yearsOn(tenant): featureFlags.studyguideYears AND archiveOfferings
// (archive A3's migration 0060 created course_changes, academic_terms and
// course_offerings together; archiveOfferings is the only machine-checkable
// sign it ran, so a tenant without it ignores `year` rather than 500s — the
// same fail-closed rule as S2's programmesOn). Off → the handler never calls
// in, `year` is ignored and every response is byte-identical to before S3.
//
// READS. All raw SQL with explicit columns (academic_terms and
// course_offerings are not declared in db/schema.js; course_changes is, but
// one query shape keeps the tenant-scope proof in one place). Every table a
// query names is filtered by `<alias>.tenant_id = $t`. A missing table is a
// Postgres error → the handler's 500, never an empty page.
//
// Per request: one tenant-level coverage query, and for a course in a past
// year one change-log query and one offerings query (3 in all; programme and
// regulation add only the coverage query).

import { sql } from "drizzle-orm";
import { guideAcademicYear } from "../../../src/lib/studyguide/academicYear.js";
import {
  courseAsOf,
  intakeCovers,
  listYears,
  parseGuideYear,
  regulationForIntake,
  SECTION_SOURCE_KEYS,
  yearCoverage,
  yearCutoffMs,
} from "../../../src/lib/studyguide/asOf.js";
import { lecturerNames, num } from "./programmeData.js";

const CHANGES_MAX = 1000;

/** S3's switch: studyguideYears, plus archiveOfferings (A3's tables exist). Both strictly true. */
export function yearsOn(tenant) {
  const ff = tenant?.featureFlags;
  return ff?.studyguideYears === true && ff?.archiveOfferings === true;
}

/**
 * The `year` query parameter.
 * @returns {{on:false}|{on:true,ok:false}|{on:true,ok:true,sel:{first:number,label:string,currentFirst:number,isCurrent:boolean}}}
 *   `on:false` → ignore the parameter entirely. Flag on and no parameter → the current year.
 */
export function parseYearParam(tenant, raw, now = new Date()) {
  if (!yearsOn(tenant)) return { on: false };
  const currentLabel = guideAcademicYear(tenant.displayConfig, now);
  const currentFirst = Number(currentLabel.slice(0, 4));
  const picked = raw === undefined ? { first: currentFirst, label: currentLabel } : parseGuideYear(raw);
  // A year after the current one has no history and no offerings to show: reject it.
  if (!picked || picked.first > currentFirst) return { on: true, ok: false };
  return { on: true, ok: true, sel: { ...picked, currentFirst, isCurrent: picked.first === currentFirst } };
}

// ── tenant-level coverage ────────────────────────────────────────────────────

/** @returns {Promise<{historyStartMs:number|null, termEnds:Map<number,string|null>, offeringYears:Set<number>}>} */
export async function loadYearCoverage(db, tenant) {
  const t = tenant.id;
  const res = await db.execute(sql`
    select
      (select (extract(epoch from min(cc.changed_at)) * 1000)::float8
         from course_changes cc
        where cc.tenant_id = ${t} and cc.source = 'baseline') as history_start_ms,
      (select coalesce(jsonb_object_agg(x.academic_year::text, x.ends_on), '{}'::jsonb)
         from (select tm.academic_year, to_char(max(tm.ends_on), 'YYYY-MM-DD') as ends_on
                 from academic_terms tm
                where tm.tenant_id = ${t}
                group by tm.academic_year) x) as term_ends,
      (select coalesce(jsonb_agg(distinct tm.academic_year), '[]'::jsonb)
         from course_offerings o
         join academic_terms tm on tm.id = o.academic_term_id and tm.tenant_id = ${t}
        where o.tenant_id = ${t}) as offering_years
  `);
  const row = res.rows?.[0] ?? {};
  const termEnds = new Map(Object.entries(row.term_ends || {}).map(([y, e]) => [Number(y), e]));
  return {
    historyStartMs: row.history_start_ms == null ? null : Number(row.history_start_ms),
    termEnds,
    offeringYears: new Set((row.offering_years || []).map(Number)),
  };
}

/** The response's `asOf` and `years` for one year selection. */
export function yearEnvelope(sel, coverage, { status, changedSince = false, codeThen = null, ...extra }) {
  const cutoffMs = yearCutoffMs(sel.first, coverage.termEnds.get(sel.first));
  return {
    asOf: {
      year: sel.label,
      cutoff: new Date(cutoffMs).toISOString(),
      status,
      changedSince,
      codeThen,
      coverage: yearCoverage({ first: sel.first, ...coverage }),
      ...extra,
    },
    years: listYears({ currentFirst: sel.currentFirst, ...coverage }),
  };
}

// ── course ───────────────────────────────────────────────────────────────────

/** The row as the change log's keys see it: course fields by name, details as "details.<name>". */
function liveState({ course, details }) {
  const state = { ...course };
  if (details) for (const [k, v] of Object.entries(details)) state[`details.${k}`] = v;
  return state;
}

async function loadChangesAfter(db, tenant, courseId, cutoffMs) {
  const t = tenant.id;
  const cutoffIso = new Date(cutoffMs).toISOString();
  const res = await db.execute(sql`
    select (extract(epoch from cc.changed_at) * 1000)::float8 as at_ms, cc.diff
    from course_changes cc
    where cc.tenant_id = ${t} and cc.course_id = ${courseId} and cc.changed_at > ${cutoffIso}::timestamp
    order by cc.changed_at desc, cc.id desc
    limit ${CHANGES_MAX}
  `);
  const rows = res.rows || [];
  return { changes: rows.map((r) => ({ atMs: Number(r.at_ms), diff: r.diff })), truncated: rows.length >= CHANGES_MAX };
}

/** The course's offerings in academic year `first`, in the shape of the S2 `offerings`. */
async function loadOfferingsIn(db, tenant, courseId, first) {
  const t = tenant.id;
  const res = await db.execute(sql`
    select tm.academic_year, tm.slot, tm.label, o.status, o.language, o.lecturers, o.updated_at,
           tm.updated_at as tm_updated_at
    from course_offerings o
    join academic_terms tm on tm.id = o.academic_term_id and tm.tenant_id = ${t}
    where o.tenant_id = ${t} and o.course_id = ${courseId} and tm.academic_year = ${first}
    order by tm.slot
  `);
  const rows = res.rows || [];
  return {
    offerings: rows.map((o) => ({
      term: { academicYear: num(o.academic_year), slot: num(o.slot), label: o.label },
      status: o.status,
      language: o.language ?? null,
      lecturers: lecturerNames(o.lecturers),
    })),
    updatedAt: rows.flatMap((o) => [o.updated_at, o.tm_updated_at]),
  };
}

// Blocks and locale copies of a section whose source text was reversed belong
// to the text that replaced it: drop them, the section is rebuilt from the
// reversed plain text.
function withoutStaleSections(details, reversed) {
  const stale = Object.entries(SECTION_SOURCE_KEYS).filter(([, field]) => reversed.has(field));
  if (!stale.length) return details;
  const out = { ...details, blocks: { ...(details.blocks || {}) } };
  for (const [section] of stale) delete out.blocks[section];
  const i18n = {};
  for (const [loc, fields] of Object.entries(details.i18n || {})) {
    const copy = { ...fields, blocks: { ...(fields?.blocks || {}) } };
    for (const [section, field] of stale) {
      delete copy.blocks[section];
      delete copy[field.replace("details.", "")];
    }
    i18n[loc] = copy;
  }
  out.i18n = Object.keys(i18n).length ? i18n : details.i18n;
  return out;
}

// Course-level locale copies (courses.i18n) of a text that was reversed belong
// to the text that replaced it, exactly like the details' copies above: showing
// today's German beside the year's English would mix two states. Skipped when
// i18n itself was reversed — then the log already restored the copies.
const I18N_TEXT_FIELDS = ["name", "desc", "assessment", "expectedKnowledge"];
function withoutStaleLocaleText(i18n, reversed) {
  if (!i18n || typeof i18n !== "object" || reversed.has("i18n")) return i18n;
  const stale = I18N_TEXT_FIELDS.filter((f) => reversed.has(f));
  if (!stale.length) return i18n;
  const out = {};
  for (const [loc, fields] of Object.entries(i18n)) {
    const copy = { ...fields };
    for (const f of stale) delete copy[f];
    out[loc] = copy;
  }
  return out;
}

const SECTION_OF_FIELD = new Map(Object.entries(SECTION_SOURCE_KEYS).map(([section, field]) => [field, section]));

/** Unrecorded fields as guide section keys (a field without a section keeps its own key), sorted. */
function unrecordedSections(fields) {
  return [...(fields || [])].map((f) => SECTION_OF_FIELD.get(f) ?? f).sort();
}

/** The live row with the reconstructed fields laid over it. The URL's (live) code stays. */
function reconstructedRow(row, { state, reversed }) {
  const course = { ...row.course };
  let details = row.details ? { ...row.details } : null;
  for (const [key, value] of Object.entries(state)) {
    if (key === "code") continue;
    if (key.startsWith("details.")) {
      details ??= {};
      details[key.slice("details.".length)] = value;
    } else course[key] = value;
  }
  if (course.i18n) course.i18n = withoutStaleLocaleText(course.i18n, reversed);
  if (details) {
    details = withoutStaleSections(details, reversed);
    details.retrievedAt = null; // "retrieved <date>" is when the live text was fetched, not then
  }
  return { course, details };
}

/** What a year without a record shows: the URL's identity, nothing described. */
function bareCourse({ course }) {
  return {
    code: course.code,
    name: course.name,
    regRequired: false,
    discontinued: false,
    replacedBy: [],
    tracks: [],
    prereqs: [],
    sections: {},
    officialUrl: null,
  };
}

/**
 * The year view of one course row (§6.3).
 * @returns {Promise<{row:object|null, bare:object|null, offerings:Array|null, updatedAt:Array, past:boolean, asOf:object, years:string[]}>}
 *   `row` is what loadCourse renders (live for the current year, reconstructed
 *   for a past one); `bare` replaces it when there is no record or the course
 *   did not exist; `offerings` (past years only) replaces S2's coming terms.
 */
export async function loadCourseYear(db, tenant, row, sel) {
  const coverage = await loadYearCoverage(db, tenant);
  if (sel.isCurrent)
    return {
      row,
      bare: null,
      offerings: null,
      updatedAt: [],
      past: false,
      ...yearEnvelope(sel, coverage, { status: "current" }),
    };
  const cutoffMs = yearCutoffMs(sel.first, coverage.termEnds.get(sel.first));
  // parseYearParam already rejects a future year (400 invalid_year).
  const historyStartMs = coverage.historyStartMs;
  const recorded = historyStartMs != null && cutoffMs >= historyStartMs;
  const [log, inYear] = await Promise.all([
    recorded ? loadChangesAfter(db, tenant, row.course.id, cutoffMs) : { changes: [], truncated: false },
    loadOfferingsIn(db, tenant, row.course.id, sel.first),
  ]);
  const r = courseAsOf({
    live: liveState(row),
    changes: log.changes,
    cutoffMs,
    historyStartMs: log.truncated ? null : historyStartMs,
  });
  const base = { offerings: inYear.offerings, updatedAt: inYear.updatedAt, past: true };
  // Texts the log holds only as digests (bulk import, archive A3): named by
  // guide section (or field) so the page can say they are not shown.
  const unrecorded = unrecordedSections(r.unrecorded);
  const env = yearEnvelope(sel, coverage, {
    status: r.status,
    changedSince: r.changedSince,
    codeThen: r.codeThen,
    ...(unrecorded.length ? { unrecorded } : {}),
  });
  if (!r.state) return { row: null, bare: bareCourse(row), ...base, ...env };
  return { row: reconstructedRow(row, r), bare: null, ...base, ...env };
}

// ── programme and regulation ─────────────────────────────────────────────────

/** The programme body for a year: `currentRegulation` becomes the regulation for students starting that year. */
export async function withProgrammeYear(db, tenant, data, sel) {
  const coverage = await loadYearCoverage(db, tenant);
  if (sel.isCurrent) {
    return { ...data, ...yearEnvelope(sel, coverage, { status: "current", regulation: data.currentRegulation }) };
  }
  const reg = regulationForIntake(data.regulations, sel.first);
  const status = reg ? "reconstructed" : "no_record";
  const env = yearEnvelope(sel, coverage, { status, regulation: reg?.code ?? null });
  return { ...data, currentRegulation: reg?.code ?? null, ...env };
}

/** The regulation body for a year. The course list is as recorded now: coverage.regulations says so. */
export async function withRegulationYear(db, tenant, data, sel) {
  const coverage = await loadYearCoverage(db, tenant);
  // A past year outside the regulation's intake window: it did not apply to
  // students starting then (review #253), so there is nothing to reconstruct.
  const applies = intakeCovers(data.regulation?.intakes, sel.first, 1);
  const status = sel.isCurrent ? "current" : applies ? "reconstructed" : "no_record";
  return { ...data, ...yearEnvelope(sel, coverage, { status }) };
}
