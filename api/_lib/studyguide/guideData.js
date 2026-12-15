// Data for the three study-guide actions (06-spec §2.4-2.6). Every query is
// filtered by the tenant id on every table it reads; explicit columns only.
// Shaping is pure and lives next to the queries so the handler stays a
// prelude. Emails are redacted by the caller's output pass (redactEmailsDeep).

import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { schema } from "../../../db/client.js";
import { derivedAssessmentKinds } from "../../../src/lib/assessmentKinds.js";
import { groupTrackCourses, trackCategories } from "../../../src/lib/studyguide/trackGroups.js";
import { COURSE_COLUMNS, runsIn, toGuideIndexRow } from "../courseRows.js";
import {
  legacyTrackRedirect,
  loadCourseProgrammes,
  loadIndexProgrammes,
  maxTime,
  programmesOn,
} from "./programmeData.js";
import { fromPlainText } from "./richText.js";
import { loadCourseYear } from "./yearData.js";

const C = schema.courses;
const D = schema.courseDetails;
const T = schema.tracks;

// The planner's explicit columns plus the 0042 timestamp the ETag reads.
const GUIDE_COURSE_COLUMNS = { ...COURSE_COLUMNS, updatedAt: C.updatedAt };

// Everything the course page reads from the details row (explicit: never a
// bare select on a table later migrations keep extending).
const DETAIL_COURSE_COLUMNS = {
  languages: D.languages,
  assessmentTypes: D.assessmentTypes,
  lecturers: D.lecturers,
  contactHours: D.contactHours,
  objectives: D.objectives,
  teachingMethod: D.teachingMethod,
  literature: D.literature,
  exclusions: D.exclusions,
  registration: D.registration,
  blocks: D.blocks,
  i18n: D.i18n,
  sourceUrl: D.sourceUrl,
  sourceKind: D.sourceKind,
  retrievedAt: D.retrievedAt,
  updatedAt: D.updatedAt,
};

const DETAIL_INDEX_COLUMNS = {
  languages: D.languages,
  assessmentTypes: D.assessmentTypes,
  lecturers: D.lecturers,
  updatedAt: D.updatedAt,
  hasBlocks: sql`coalesce(${D.blocks} <> '{}'::jsonb, false)`,
};

/** How many period slots a tenant's pips show. */
export function slotCountOf(tenant) {
  const n = tenant?.rulesConfig?.timetable?.slotsPerYear ?? tenant?.displayConfig?.termScheme?.count;
  return Number.isInteger(n) && n > 0 ? n : 4;
}

async function trackOrder(db, tenantId) {
  return db
    .select({ code: T.code, name: T.name, i18n: T.i18n })
    .from(T)
    .where(eq(T.tenantId, tenantId))
    .orderBy(asc(T.id));
}

function detailsJoin(tenantId) {
  return and(eq(D.courseId, C.id), eq(D.tenantId, tenantId));
}

function indexRowsFrom(rows, tenant, order) {
  const slotCount = slotCountOf(tenant);
  const rank = new Map(order.map((t, i) => [t.code, i]));
  const firstTrack = (r) => Math.min(...(r.tracks.length ? r.tracks.map((c) => rank.get(c) ?? 999) : [999]));
  return rows
    .map(({ course, details }) =>
      toGuideIndexRow(course, details, {
        slotCount,
        derivedAssessment: details?.assessmentTypes?.length ? null : derivedAssessmentKinds(course.assessment),
      })
    )
    .sort((a, b) => firstTrack(a) - firstTrack(b) || a.code.localeCompare(b.code));
}

// ── index ────────────────────────────────────────────────────────────────────

export async function loadIndex(db, tenant) {
  // S2 (studyguide-next §6.2): flag off → no key, no archive read.
  const [rows, order, s2] = await Promise.all([
    db
      .select({ course: GUIDE_COURSE_COLUMNS, details: DETAIL_INDEX_COLUMNS })
      .from(C)
      .leftJoin(D, detailsJoin(tenant.id))
      .where(and(eq(C.tenantId, tenant.id), eq(C.discontinued, false))),
    trackOrder(db, tenant.id),
    programmesOn(tenant) ? loadIndexProgrammes(db, tenant) : null,
  ]);
  const v = maxTime(rows.flatMap((r) => [r.course.updatedAt, r.details?.updatedAt]));
  const out = { v, tenant: tenant.slug, courses: indexRowsFrom(rows, tenant, order) };
  if (s2) {
    out.programmes = s2.programmes;
    out.v = maxTime([v, s2.v]);
  }
  return out;
}

// ── course ───────────────────────────────────────────────────────────────────

// Section key → [details column, courses column, courses i18n key]
const SECTION_SOURCES = {
  description: [null, "desc", "desc"],
  objectives: ["objectives", null, null],
  assessment: [null, "assessment", "assessment"],
  teaching: ["teachingMethod", null, null],
  priorKnowledge: [null, "expectedKnowledge", "expectedKnowledge"],
  literature: ["literature", null, null],
  exclusions: ["exclusions", null, null],
  registration: ["registration", null, null],
};

function buildSections(course, details) {
  const langs = details?.languages || [];
  const lang = langs.length === 1 ? langs[0] : undefined;
  const sections = {};
  const sectionsI18n = {};
  for (const [key, [detailCol, courseCol, i18nKey]] of Object.entries(SECTION_SOURCES)) {
    const stored = details?.blocks?.[key];
    const plain = detailCol ? details?.[detailCol] : course[courseCol];
    const blocks = Array.isArray(stored) && stored.length ? stored : fromPlainText(plain || "");
    if (blocks.length) sections[key] = lang ? { blocks, lang } : { blocks };
    for (const [loc, fields] of Object.entries(course.i18n || {})) {
      const text = i18nKey ? fields?.[i18nKey] : details?.i18n?.[loc]?.[detailCol];
      const locBlocks = details?.i18n?.[loc]?.blocks?.[key] || fromPlainText(text || "");
      if (locBlocks.length) {
        sectionsI18n[loc] ??= {};
        sectionsI18n[loc][key] = { blocks: locBlocks, lang: loc };
      }
    }
  }
  return { sections, sectionsI18n };
}

// The university's own page: the imported source URL, else the tenant's
// `displayConfig.officialCourseUrl` template ("…/{externalId}") filled with the
// course's external id. Behaviour comes from config, never from the slug.
function officialUrlOf(tenant, course, details) {
  if (details?.sourceUrl) return details.sourceUrl;
  const template = tenant.displayConfig?.officialCourseUrl;
  if (typeof template === "string" && template.includes("{externalId}") && course.externalId) {
    return template.replace("{externalId}", encodeURIComponent(course.externalId));
  }
  return null;
}

async function findCourseRow(db, tenantId, code) {
  const [row] = await db
    .select({ course: GUIDE_COURSE_COLUMNS, details: DETAIL_COURSE_COLUMNS })
    .from(C)
    .leftJoin(D, detailsJoin(tenantId))
    .where(and(eq(C.tenantId, tenantId), eq(C.code, code)))
    .limit(1);
  return row ?? null;
}

async function findAliasTarget(db, tenantId, code) {
  const A = schema.courseCodeAliases;
  const [alias] = await db
    .select({ newCode: A.newCode })
    .from(A)
    .where(and(eq(A.tenantId, tenantId), eq(A.oldCode, code)))
    .limit(1);
  return alias ?? null;
}

// The lookups one course page needs besides its own row. The last is null
// while S2's switch is off (no archive read) and in a past-year view, where
// the current regulations would be the wrong answer.
function courseLookups(db, tenant, code, course, s2On) {
  const trackCodes = course.tracksCodes || [];
  const prereqCodes = course.prereqs || [];
  return Promise.all([
    trackCodes.length
      ? db
          .select({ code: T.code, name: T.name, i18n: T.i18n })
          .from(T)
          .where(and(eq(T.tenantId, tenant.id), inArray(T.code, trackCodes)))
      : [],
    prereqCodes.length
      ? db
          .select({ code: C.code })
          .from(C)
          .where(and(eq(C.tenantId, tenant.id), inArray(C.code, prereqCodes)))
      : [],
    db
      .select({ code: C.code, name: C.name })
      .from(C)
      .where(and(eq(C.tenantId, tenant.id), sql`${C.replaces} @> jsonb_build_array(${code}::text)`)),
    s2On ? loadCourseProgrammes(db, tenant, course.id) : null,
  ]);
}

function sourceOf(details) {
  if (!(details?.retrievedAt || details?.sourceUrl)) return null;
  return {
    url: details.sourceUrl || null,
    kind: details.sourceKind,
    retrievedAt: details.retrievedAt ? new Date(details.retrievedAt).toISOString() : null,
  };
}

function trackOut(t) {
  return t.i18n ? { code: t.code, name: t.name, i18n: t.i18n } : { code: t.code, name: t.name };
}

// The course body from its row and the lookups (the S2 keys are added by the caller).
function courseOut(tenant, { course, details }, { tracks, prereqRows, successors }) {
  const trackCodes = course.tracksCodes || [];
  const prereqCodes = course.prereqs || [];
  const inCatalogue = new Set(prereqRows.map((r) => r.code));
  const trackByCode = new Map(tracks.map((t) => [t.code, t]));
  const lecturers = [
    ...(details?.lecturers || []).filter((l) => l.role === "responsible"),
    ...(details?.lecturers || []).filter((l) => l.role !== "responsible"),
  ];
  const { sections, sectionsI18n } = buildSections(course, details);
  const out = {
    code: course.code,
    name: course.name,
    ec: course.ec,
    quarters: course.quarters,
    span: course.span,
    runsIn: runsIn(course.quarters, course.span, slotCountOf(tenant)),
    type: course.type,
    tracks: trackCodes.filter((c) => trackByCode.has(c)).map((c) => trackOut(trackByCode.get(c))),
    regRequired: course.regRequired === true,
    discontinued: course.discontinued === true,
    replacedBy: successors,
    prereqs: prereqCodes.map((c) => ({ code: c, inCatalogue: inCatalogue.has(c) })),
    sections,
    officialUrl: officialUrlOf(tenant, course, details),
  };
  if (course.category) out.category = course.category;
  if (course.i18n) out.i18n = course.i18n;
  if (details?.languages?.length) out.languages = details.languages;
  if (details?.assessmentTypes?.length) out.assessmentTypes = details.assessmentTypes;
  if (details?.contactHours) out.contactHours = details.contactHours;
  if (lecturers.length) out.lecturers = lecturers.map((l) => ({ name: l.name, role: l.role ?? null }));
  if (Object.keys(sectionsI18n).length) out.sectionsI18n = sectionsI18n;
  const source = sourceOf(details);
  if (source) out.source = source;
  return out;
}

/**
 * @param {{year?: object|null}} [opts] year: parseYearParam's selection (S3), set only when studyguideYears is on
 * @returns {Promise<{course:object, v:string, asOf?:object, years?:string[]}|{redirect:{code:string}}|null>}
 */
export async function loadCourse(db, tenant, code, { year = null } = {}) {
  const live = await findCourseRow(db, tenant.id, code);
  if (!live) {
    const alias = await findAliasTarget(db, tenant.id, code);
    return alias ? { redirect: { code: alias.newCode } } : null;
  }
  // S3 (studyguide-next §6.3): flag off → year is null and nothing below changes.
  const yv = year ? await loadCourseYear(db, tenant, live, year) : null;
  const yearKeys = yv ? { asOf: yv.asOf, years: yv.years } : {};
  const v = maxTime([live.course.updatedAt, live.details?.updatedAt, ...(yv?.updatedAt || [])]);
  if (yv?.bare) return { course: { ...yv.bare, offerings: yv.offerings }, v, ...yearKeys };
  const row = yv?.row ?? live;
  // S2 (studyguide-next §6.2): flag off → null, no archive read.
  const s2On = programmesOn(tenant) && !yv?.past;
  const [tracks, prereqRows, successors, s2] = await courseLookups(db, tenant, code, row.course, s2On);
  const out = courseOut(tenant, row, { tracks, prereqRows, successors });
  if (yv?.past) return { course: { ...out, offerings: yv.offerings }, v, ...yearKeys };
  if (!s2) return { course: out, v, ...yearKeys };
  out.partOf = s2.partOf;
  out.offerings = s2.offerings;
  return { course: out, v: maxTime([v, ...s2.updatedAt]), ...yearKeys };
}

// ── track ────────────────────────────────────────────────────────────────────

/** @returns {Promise<object|{redirect:{path:string}}|null>} */
export async function loadTrack(db, tenant, trackCode) {
  // S2: an old IDE track URL moves to its programme/regulation page, decided
  // before the tracks lookup (the archive keeps most of those rows).
  const path = legacyTrackRedirect(tenant, trackCode);
  if (path) return { redirect: { path } };
  const [track] = await db
    .select({ code: T.code, name: T.name, i18n: T.i18n })
    .from(T)
    .where(and(eq(T.tenantId, tenant.id), eq(T.code, trackCode)))
    .limit(1);
  if (!track) return null;
  // Tagged with the track, or UNtagged and in a category whose minimum applies
  // to it (tudelft-ide's theme courses carry only a category). A course tagged
  // with other tracks never joins by category: every track's thesis is "thesis".
  const tagged = sql`${C.tracksCodes} @> jsonb_build_array(${trackCode}::text)`;
  const categories = trackCategories(track.code, tenant.rulesConfig);
  const onTrack = categories.length
    ? or(tagged, and(inArray(C.category, categories), sql`${C.tracksCodes} = '[]'::jsonb`))
    : tagged;
  const [rows, order] = await Promise.all([
    db
      .select({ course: GUIDE_COURSE_COLUMNS, details: DETAIL_INDEX_COLUMNS })
      .from(C)
      .leftJoin(D, detailsJoin(tenant.id))
      .where(and(eq(C.tenantId, tenant.id), eq(C.discontinued, false), onTrack)),
    trackOrder(db, tenant.id),
  ]);
  const courses = indexRowsFrom(rows, tenant, order);
  const totalEc = tenant.rulesConfig?.minTotalEC;
  return {
    v: maxTime(rows.flatMap((r) => [r.course.updatedAt, r.details?.updatedAt])),
    track: {
      code: track.code,
      name: track.name,
      i18n: track.i18n || null,
      totalEc: Number.isFinite(totalEc) ? totalEc : null,
    },
    groups: groupTrackCourses(track, courses, tenant.rulesConfig),
  };
}
