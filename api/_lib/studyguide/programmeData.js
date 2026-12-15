// Study guide S2 (docs/plans/2026-10-04-studyguide-next-spec.md §6.2): the
// programme and regulation pages, the landing's programme list, and "Part of" /
// "Offered" on a course page, read from the course-data archive tables.
//
// GATE. Everything here runs only when programmesOn(tenant): the tenant's
// featureFlags.studyguideProgrammes AND archiveRegulations (a regulation's
// rules stay empty until archive A2) AND archiveOfferings (archive A3's
// tables exist). Off → guideData.js and the
// handler never call in, no archive table is read, and every guide response is
// byte-identical to before S2 (api/studyguide/[action].test.js pins it).
//
// READS. programmes, regulations, regulation_courses, academic_terms,
// course_offerings and tracks.programme_id are not declared in db/schema.js on
// this branch (migrate first, declare second), so every read is raw SQL with
// an explicit column list. Every table a query names is filtered by
// `<alias>.tenant_id = $t` — regulation_courses directly (archive D1) AND
// through its regulations and courses joins (belt and braces, like
// course_details); programmeData.test.js asserts it on the rendered SQL.
// Fail closed: a missing table is a Postgres error → the handler's 500. The
// flag is the gate; nothing here probes for tables.
//
// Statuses: lists show `active` programmes (archive §17.1 A-6); a programme or
// regulation page serves `active` and `retired` rows, and the "All
// regulations" list keeps retired regulations, marked by their status. Any
// other status (draft) never leaves.
//
// Freshness: every response's `v` (the ETag epoch) is the newest updated_at of
// every row that shapes it, academic_terms included. tracks has no timestamp,
// so the handler folds a digest of the programme's track list into that
// ETag's key. A course's offerings also drop out when a term's ends_on passes;
// the day after the latest passed ends_on is folded into `v` (lastEndedOn).

import { sql } from "drizzle-orm";
import { derivedAssessmentKinds } from "../../../src/lib/assessmentKinds.js";
import { guideAcademicYear } from "../../../src/lib/studyguide/academicYear.js";
import { groupRegulationCourses } from "../../../src/lib/studyguide/regulationGroups.js";
import { toGuideIndexRow } from "../courseRows.js";
import { LEGACY_REDIRECT_PATH_RE } from "../tenantConfigSchema.js";

const OFFERINGS_MAX = 6;

/**
 * S2's switch (§6.2), all strictly true: studyguideProgrammes, plus
 * archiveRegulations (regulation rules are empty before archive A2) and
 * archiveOfferings — the only machine-checkable sign that archive 0060–0062
 * ran, and S2 reads academic_terms and course_offerings. Fail closed: a tenant
 * without A3 shows no S2 page rather than 500s.
 */
export function programmesOn(tenant) {
  const ff = tenant?.featureFlags;
  return ff?.studyguideProgrammes === true && ff?.archiveRegulations === true && ff?.archiveOfferings === true;
}

/** The guide's academic year as its first calendar year ("2026-27" → 2026). */
function currentYear(tenant, now) {
  return Number(guideAcademicYear(tenant?.displayConfig, now).slice(0, 4));
}

export const num = (v) => (v == null ? null : Number(v));

/** Newest of the given timestamps as an ISO string, or null (shared with guideData.js). */
export function maxTime(dates) {
  let max = 0;
  for (const d of dates) {
    const t = d ? new Date(d).getTime() : 0;
    if (t > max) max = t;
  }
  return max ? new Date(max).toISOString() : null;
}

// "2026-09-30" from a Date or a "2026-09-30 00:00:00" string; null otherwise.
function dateOnly(v) {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  const m = typeof v === "string" ? v.match(/^\d{4}-\d{2}-\d{2}/) : null;
  return m ? m[0] : null;
}

const termKey = (year, slot) => `${year}:${slot}`;
const before = (ay, as, by, bs) => ay < by || (ay === by && as < bs);

/** True when the regulation's intake window contains (year, slot). Null bounds are open. */
export function coversIntake(r, year, slot = 1) {
  if (r.validFromYear != null && before(year, slot, r.validFromYear, r.validFromSlot)) return false;
  if (r.validToYear != null && before(r.validToYear, r.validToSlot, year, slot)) return false;
  return true;
}

function programmeOut(p) {
  const out = { slug: p.slug, name: p.name, i18n: p.i18n ?? null, degree: p.degree ?? null };
  out.ectsTotal = num(p.ects_total);
  return out;
}

function regulationFrom(row) {
  return {
    id: num(row.id),
    code: row.code,
    status: row.status,
    validFromYear: num(row.valid_from_year),
    validFromSlot: num(row.valid_from_slot),
    validToYear: num(row.valid_to_year),
    validToSlot: num(row.valid_to_slot),
    rules: row.rules && typeof row.rules === "object" ? row.rules : {},
    sourceUrl: row.source_url ?? null,
    verifiedAt: dateOnly(row.verified_at),
    updatedAt: row.updated_at ?? null,
  };
}

// An intake bound as the client shows it: the academic term's own label when
// the tenant has that term on record, else the academic year ("2026-27").
function intakeTerm(year, slot, labels) {
  if (year == null) return null;
  const label = labels.get(termKey(year, slot)) ?? `${year}-${String((year + 1) % 100).padStart(2, "0")}`;
  return { academicYear: year, slot, label };
}

function regulationOut(r, labels) {
  return {
    code: r.code,
    intakes: {
      from: intakeTerm(r.validFromYear, r.validFromSlot, labels),
      to: intakeTerm(r.validToYear, r.validToSlot, labels),
    },
    status: r.status,
    sourceUrl: r.sourceUrl,
    verifiedAt: r.verifiedAt,
  };
}

// ── index ────────────────────────────────────────────────────────────────────

/** `programmes` for the index: active programmes, by name. */
export async function loadIndexProgrammes(db, tenant) {
  const t = tenant.id;
  const res = await db.execute(sql`
    select p.slug, p.name, p.i18n, p.degree, p.ects_total, p.updated_at
    from programmes p
    where p.tenant_id = ${t} and p.status = 'active'
    order by p.name, p.slug
  `);
  const rows = res.rows || [];
  const programmes = rows.map((p) => {
    const out = programmeOut(p);
    if (out.i18n == null) delete out.i18n;
    return out;
  });
  return { programmes, v: maxTime(rows.map((p) => p.updated_at)) };
}

// ── programme ────────────────────────────────────────────────────────────────

async function findProgramme(db, t, slug) {
  const res = await db.execute(sql`
    select p.id, p.slug, p.name, p.i18n, p.degree, p.ects_total, p.updated_at
    from programmes p
    where p.tenant_id = ${t} and p.slug = ${slug} and p.status in ('active', 'retired')
    limit 1
  `);
  return res.rows?.[0] ?? null;
}

/** { labels: Map("year:slot" → label), updatedAt: [] } of the tenant's academic terms. */
async function termLabels(db, t) {
  const res = await db.execute(sql`
    select at.academic_year, at.slot, at.label, at.updated_at
    from academic_terms at
    where at.tenant_id = ${t}
  `);
  const rows = res.rows || [];
  return {
    labels: new Map(rows.map((r) => [termKey(num(r.academic_year), num(r.slot)), r.label])),
    updatedAt: rows.map((r) => r.updated_at),
  };
}

async function programmeRegulations(db, t, programmeId) {
  const res = await db.execute(sql`
    select r.id, r.code, r.status, r.valid_from_year, r.valid_from_slot, r.valid_to_year, r.valid_to_slot,
           r.rules, r.source_url, r.verified_at, r.updated_at
    from regulations r
    where r.tenant_id = ${t} and r.programme_id = ${programmeId} and r.status in ('active', 'retired')
    order by r.valid_from_year nulls first, r.valid_from_slot nulls first, r.code
  `);
  return (res.rows || []).map(regulationFrom);
}

async function programmeTracks(db, t, programmeId) {
  const res = await db.execute(sql`
    select tr.code, tr.name, tr.i18n
    from tracks tr
    where tr.tenant_id = ${t} and tr.programme_id = ${programmeId}
    order by tr.id
  `);
  return (res.rows || []).map((r) =>
    r.i18n ? { code: r.code, name: r.name, i18n: r.i18n } : { code: r.code, name: r.name }
  );
}

/**
 * The active regulation whose intake window contains the current year's first
 * slot — the newest when several do (an open-ended old one and its successor):
 * `regulations` is ordered by valid_from ascending, so search from the end.
 */
function currentRegulationOf(regulations, year) {
  return regulations.findLast((r) => r.status === "active" && coversIntake(r, year, 1)) ?? null;
}

/** GET /api/studyguide/programme (§6.2). null → 404. */
export async function loadProgramme(db, tenant, slug, now = new Date()) {
  const t = tenant.id;
  const programme = await findProgramme(db, t, slug);
  if (!programme) return null;
  const id = num(programme.id);
  const [regulations, tracks, terms] = await Promise.all([
    programmeRegulations(db, t, id),
    programmeTracks(db, t, id),
    termLabels(db, t),
  ]);
  // A track whose old URL redirects (legacyTrackRedirects) leads back to a
  // programme/regulation page — for tudelft-ide's DFI, to this very page.
  const { labels } = terms;
  const current = currentRegulationOf(regulations, currentYear(tenant, now));
  return {
    v: maxTime([programme.updated_at, ...regulations.map((r) => r.updatedAt), ...terms.updatedAt]),
    programme: programmeOut(programme),
    currentRegulation: current?.code ?? null,
    regulations: regulations.map((r) => regulationOut(r, labels)),
    tracks: tracks.filter((tr) => !legacyTrackRedirect(tenant, tr.code)),
  };
}

// ── regulation ───────────────────────────────────────────────────────────────

async function findRegulation(db, t, programmeId, code) {
  const res = await db.execute(sql`
    select r.id, r.code, r.status, r.valid_from_year, r.valid_from_slot, r.valid_to_year, r.valid_to_slot,
           r.rules, r.source_url, r.verified_at, r.updated_at
    from regulations r
    where r.tenant_id = ${t} and r.programme_id = ${programmeId} and r.code = ${code} and r.status in ('active', 'retired')
    limit 1
  `);
  const row = res.rows?.[0];
  return row ? regulationFrom(row) : null;
}

// One query: the regulation's courses with the index columns of courses and
// course_details (§6.2 "Course query"). regulation_courses is filtered by its
// own tenant_id and reached through both tenant-scoped joins.
async function regulationCourseRows(db, t, regulationId) {
  const res = await db.execute(sql`
    select c.code, c.name, c.ec, c.quarters, c.span, c.type, c.category, c.tracks_codes, c.tags, c."desc",
           c.assessment, c.reg_required, c.i18n, c.updated_at,
           rc.role, rc.category as rc_category, rc.groups, rc.updated_at as rc_updated_at,
           d.languages, d.assessment_types, d.lecturers, d.updated_at as d_updated_at,
           coalesce(d.blocks <> '{}'::jsonb, false) as has_blocks
    from regulation_courses rc
    join regulations r on r.id = rc.regulation_id and r.tenant_id = ${t}
    join courses c on c.id = rc.course_id and c.tenant_id = ${t}
    left join course_details d on d.course_id = c.id and d.tenant_id = ${t}
    where rc.tenant_id = ${t} and r.id = ${regulationId} and c.discontinued = false
    order by c.code
  `);
  return res.rows || [];
}

function regulationIndexRow(r, slotCount) {
  const course = {
    code: r.code,
    name: r.name,
    ec: num(r.ec),
    quarters: r.quarters,
    span: num(r.span),
    type: r.type,
    category: r.category ?? null,
    tracksCodes: r.tracks_codes || [],
    tags: r.tags || [],
    desc: r.desc,
    regRequired: r.reg_required === true,
    i18n: r.i18n ?? null,
  };
  const details = r.d_updated_at
    ? { languages: r.languages, assessmentTypes: r.assessment_types, lecturers: r.lecturers, hasBlocks: r.has_blocks }
    : null;
  const row = toGuideIndexRow(course, details, {
    slotCount,
    derivedAssessment: details?.assessmentTypes?.length ? null : derivedAssessmentKinds(r.assessment),
  });
  // Under a regulation, the category and role are the regulation's own.
  if (r.rc_category) row.category = r.rc_category;
  else delete row.category;
  row.role = r.role;
  row.groups = Array.isArray(r.groups) ? r.groups : [];
  return row;
}

// The regulation's rules over the tenant's (the keys the page reads). Until
// archive A0's resolver (src/lib/rulesResolve.js mergeRuleSources) is on this
// branch, the two regulation keys a regulation page needs are taken here with
// the same precedence: the regulation's value, else the tenant's legacy one.
function regulationRulesOf(tenantRules, regulationRules) {
  const own = (k) => regulationRules?.[k] !== undefined;
  return {
    categoryMinimums: own("categoryMinimums") ? regulationRules.categoryMinimums : tenantRules?.categoryMinimums,
    minTotalEC: own("minTotalEC") ? regulationRules.minTotalEC : tenantRules?.minTotalEC,
    legacyTrackCode: regulationRules?.legacyTrackCode ?? null,
  };
}

/** GET /api/studyguide/regulation (§6.2). null → 404. */
export async function loadRegulation(db, tenant, programmeSlug, code, { slotCount } = {}) {
  const t = tenant.id;
  const programme = await findProgramme(db, t, programmeSlug);
  if (!programme) return null;
  const regulation = await findRegulation(db, t, num(programme.id), code);
  if (!regulation) return null;
  const [rows, terms] = await Promise.all([regulationCourseRows(db, t, regulation.id), termLabels(db, t)]);
  const { labels } = terms;
  const rules = regulationRulesOf(tenant.rulesConfig, regulation.rules);
  const courses = rows.map((r) => regulationIndexRow(r, slotCount));
  const totalEc = Number.isFinite(rules.minTotalEC) ? rules.minTotalEC : num(programme.ects_total);
  const { intakes, sourceUrl, verifiedAt, status } = regulationOut(regulation, labels);
  return {
    v: maxTime([
      programme.updated_at,
      regulation.updatedAt,
      ...rows.flatMap((r) => [r.updated_at, r.rc_updated_at, r.d_updated_at]),
      ...terms.updatedAt,
    ]),
    programme: { slug: programme.slug, name: programme.name, i18n: programme.i18n ?? null },
    regulation: { code: regulation.code, intakes, status, sourceUrl, verifiedAt, totalEc },
    groups: groupRegulationCourses(regulation, courses, rules),
  };
}

// ── course: part of, offerings ───────────────────────────────────────────────

async function partOfRows(db, t, courseId) {
  const res = await db.execute(sql`
    select p.slug, p.name, p.i18n, r.code, r.status, r.valid_from_year, r.valid_from_slot, r.valid_to_year,
           r.valid_to_slot, rc.role, rc.category, rc.groups, rc.updated_at,
           r.updated_at as r_updated_at, p.updated_at as p_updated_at
    from regulation_courses rc
    join regulations r on r.id = rc.regulation_id and r.tenant_id = ${t}
    join programmes p on p.id = r.programme_id and p.tenant_id = ${t}
    join courses c on c.id = rc.course_id and c.tenant_id = ${t}
    where rc.tenant_id = ${t} and rc.course_id = ${courseId} and r.status = 'active' and p.status = 'active'
    order by p.name, r.code
  `);
  return res.rows || [];
}

// Lecturer names only: a string, or an object's `name`. The output pass
// (redactEmailsDeep) still runs over the whole body.
export function lecturerNames(list) {
  if (!Array.isArray(list)) return [];
  return list.map((l) => (typeof l === "string" ? l : l?.name)).filter((n) => typeof n === "string" && n.trim());
}

// The coming terms: from the current academic year on, minus terms already
// over (ends_on before today) — so "≥ current term" holds where dates exist.
async function offeringRows(db, t, courseId, year) {
  const res = await db.execute(sql`
    select at.academic_year, at.slot, at.label, o.status, o.language, o.lecturers, o.updated_at,
           at.updated_at as at_updated_at
    from course_offerings o
    join academic_terms at on at.id = o.academic_term_id and at.tenant_id = ${t}
    where o.tenant_id = ${t} and o.course_id = ${courseId}
      and (at.academic_year, at.slot) >= (${year}, 1)
      and (at.ends_on is null or at.ends_on >= current_date)
    order by at.academic_year, at.slot
    limit ${OFFERINGS_MAX}
  `);
  return res.rows || [];
}

// The latest ends_on, before today, of this course's offerings from the
// current academic year on: the term that most recently dropped off the list.
async function lastEndedOn(db, t, courseId, year) {
  const res = await db.execute(sql`
    select max(at.ends_on) as ended_on
    from course_offerings o
    join academic_terms at on at.id = o.academic_term_id and at.tenant_id = ${t}
    where o.tenant_id = ${t} and o.course_id = ${courseId}
      and (at.academic_year, at.slot) >= (${year}, 1)
      and at.ends_on < current_date
  `);
  return res.rows?.[0]?.ended_on ?? null;
}

/** The moment a term ending on `endsOn` left the list: the next day, 00:00 UTC. */
export function dayAfter(endsOn) {
  const d = dateOnly(endsOn);
  return d ? new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString() : null;
}

/**
 * `partOf` and `offerings` for one course (§6.2), plus their newest
 * updated_at for the ETag. Only regulations current for this academic year
 * are listed; older ones belong to S3.
 */
export async function loadCourseProgrammes(db, tenant, courseId, now = new Date()) {
  const t = tenant.id;
  const year = currentYear(tenant, now);
  const [parts, offers, endedOn] = await Promise.all([
    partOfRows(db, t, courseId),
    offeringRows(db, t, courseId, year),
    lastEndedOn(db, t, courseId, year),
  ]);
  const partOf = parts
    .filter((r) => coversIntake(regulationFrom(r), year, 1))
    .map((r) => {
      const programme = r.i18n ? { slug: r.slug, name: r.name, i18n: r.i18n } : { slug: r.slug, name: r.name };
      return {
        programme,
        regulation: { code: r.code, current: true },
        role: r.role,
        category: r.category ?? null,
        groups: Array.isArray(r.groups) ? r.groups : [],
      };
    });
  const offerings = offers.map((o) => ({
    term: { academicYear: num(o.academic_year), slot: num(o.slot), label: o.label },
    status: o.status,
    language: o.language ?? null,
    lecturers: lecturerNames(o.lecturers),
  }));
  const updatedAt = [
    ...parts.flatMap((r) => [r.updated_at, r.r_updated_at, r.p_updated_at]),
    ...offers.flatMap((o) => [o.updated_at, o.at_updated_at]),
    dayAfter(endedOn),
  ];
  return { partOf, offerings, updatedAt };
}

// ── track: legacy redirects ──────────────────────────────────────────────────

/**
 * The page an old track URL now lives at (§6.2), or null. Decided by the
 * tenant's map alone — never by whether a `tracks` row exists (the archive
 * keeps IPD/DFI/SPD's rows) — and only while programmesOn. A stored path that
 * is not `programme/<slug>[/regulation/<code>]` is ignored.
 */
export function legacyTrackRedirect(tenant, trackCode) {
  if (!programmesOn(tenant)) return null;
  const map = tenant.displayConfig?.studyguide?.legacyTrackRedirects;
  if (!map || typeof map !== "object" || !Object.hasOwn(map, trackCode)) return null;
  const path = map[trackCode];
  return typeof path === "string" && LEGACY_REDIRECT_PATH_RE.test(path) ? path : null;
}
