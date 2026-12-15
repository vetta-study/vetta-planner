// sqill → Vetta mapping for the IDE course details (docs/studyguide/06-spec.md
// §3.6, deliverable S-23). Pure: raw study-guide records in, reviewed
// `course_details` values out. `scripts/build-ide-course-details.mjs` runs it
// over the offline sweep and writes scripts/catalogues/tudelft-ide-details.json;
// migration 0044 reads that file. Nothing here touches the network or the DB.

import { computeContentHash } from "../../api/_lib/studyguide/contentHash.js";
import { normalizeRichText, toPlainText } from "../../api/_lib/studyguide/richText.js";
import { buildIndex, matchCode, parseLecturers } from "./tudelft-studyguide.mjs";

export const SOURCE_URL_BASE = "https://studyguide.tudelft.nl/courses/study-guide/educations/";

const LANGUAGE_CODES = { English: "en", Dutch: "nl" };

// Rich-text fields: our field key (06-spec §3.1) → sqill attribute(s) and the
// course_details column that holds the plain derivation. `desc`, `assessment`
// and `priorKnowledge` live on `courses.*`, so they carry a `course` column.
const TEXT_FIELDS = [
  { key: "description", sqill: ["vakbeschrijving"], course: "desc" },
  { key: "objectives", sqill: ["leerdoelen"], details: "objectives" },
  { key: "assessment", sqill: ["toetsing"], course: "assessment" },
  { key: "priorKnowledge", sqill: ["cr_expected_prior_knowledge_nld"], course: "expectedKnowledge" },
  { key: "literature", sqill: ["literatuur_en_studiemateriaal"], details: "literature" },
  { key: "exclusions", sqill: ["toelatingseisen_nld"], details: "exclusions" },
  {
    key: "registration",
    sqill: ["cr_enrolment_nld_1", "cr_more_information_on_requirements_and_registration_nld"],
    details: "registration",
  },
];

const en = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v.en : v);

function source(url, retrievedAt, parsed) {
  const s = { url, kind: "official", retrievedAt };
  if (parsed.truncated) s.truncated = true;
  if (parsed.emailsRemoved) s.emailsRemoved = parsed.emailsRemoved;
  return s;
}

function parseJoined(record, attrs) {
  const blocks = [];
  let truncated = false;
  let emailsRemoved = 0;
  for (const a of attrs) {
    const p = normalizeRichText(en(record[a]), { from: "html" });
    blocks.push(...p.blocks);
    truncated ||= p.truncated;
    emailsRemoved += p.emailsRemoved;
  }
  return { blocks, plain: toPlainText(blocks) || null, truncated, emailsRemoved };
}

// `onderwijs_activiteiten.en` ("Lecture", "Self-study", …) becomes a list
// appended to the teaching-method text.
function teaching(record) {
  const p = normalizeRichText(en(record.toelichting_onderwijsmethode), { from: "html" });
  const activities = (en(record.onderwijs_activiteiten) || [])
    .filter((a) => typeof a === "string" && a.trim())
    .map((a) => [{ t: "text", v: a.trim() }]);
  const blocks = activities.length ? [...p.blocks, { type: "ul", items: activities }] : p.blocks;
  return { ...p, blocks, plain: toPlainText(blocks) || null };
}

/**
 * One sqill record → the values migration 0044 fills. Fill-only semantics are
 * the migration's job; this returns everything the record offers.
 *
 * @param {object} record   sqill `attributes.data`
 * @param {{ retrievedAt: string }} opts
 */
export function mapSqillRecord(record, { retrievedAt }) {
  const sourceUrl = `${SOURCE_URL_BASE}${record.item_id}`;
  const blocks = {};
  const fieldSources = {};
  const details = {};
  const course = {};

  for (const f of TEXT_FIELDS) {
    const p = parseJoined(record, f.sqill);
    if (!p.blocks.length) continue;
    blocks[f.key] = p.blocks;
    fieldSources[f.key] = source(sourceUrl, retrievedAt, p);
    if (f.course) course[f.course] = p.plain;
    else details[f.details] = p.plain;
  }

  const t = teaching(record);
  if (t.blocks.length) {
    blocks.teaching = t.blocks;
    details.teachingMethod = t.plain;
    fieldSources.teaching = source(sourceUrl, retrievedAt, t);
  }

  const hours = normalizeRichText(en(record.contacturen_per_week_nederlands), { from: "html" });
  if (hours.plain) {
    details.contactHours = hours.plain;
    fieldSources.contactHours = source(sourceUrl, retrievedAt, hours);
  }

  const languages = [...new Set((en(record.voertaal) || []).map((l) => LANGUAGE_CODES[l]).filter(Boolean))];
  if (languages.length) {
    details.languages = languages;
    fieldSources.languages = { url: sourceUrl, kind: "official", retrievedAt };
  }

  const lecturers = parseLecturers([1, 2, 3, 4].map((n) => record[`verantwoordelijk_docent_${n}`]));
  if (lecturers.length) {
    details.lecturers = lecturers;
    fieldSources.lecturers = { url: sourceUrl, kind: "official", retrievedAt };
  }

  return { itemId: Number(record.item_id), sourceUrl, course, details, blocks, fieldSources };
}

/**
 * Deduplicates placements by code (the same course appears once per programme
 * it is offered in; the content is identical) and maps each onto our codes.
 * The lowest item_id wins, so the source URL is stable across sweeps.
 *
 * @param {object[]} records     sqill `attributes.data` from every sweep file
 * @param {object[]} catalogue   our courses ({ code, name, ec, quarters })
 * @param {{ retrievedAt: string }} opts
 * @returns {{ courses: Record<string, object>, unmatched: string[], report: object[] }}
 */
export function buildIdeDetails(records, catalogue, { retrievedAt }) {
  const bySgCode = new Map();
  for (const r of records) {
    if (!r?.code) continue;
    const prev = bySgCode.get(r.code);
    if (!prev || Number(r.item_id) < Number(prev.item_id)) bySgCode.set(r.code, r);
  }
  const available = new Set(bySgCode.keys());
  const loose = buildIndex(available);

  const courses = {};
  const unmatched = [];
  const report = [];
  for (const c of catalogue) {
    const hit = matchCode(c.code, available, loose);
    if (!hit) {
      unmatched.push(c.code);
      continue;
    }
    const record = bySgCode.get(hit.sgCode);
    const mapped = mapSqillRecord(record, { retrievedAt });
    courses[c.code] = { sgCode: hit.sgCode, rule: hit.rule, ...mapped };
    // Report only (06-spec §3.6): EC is never overwritten from here.
    const ec = Number(record.studiepunten_ects);
    if (Number.isFinite(ec) && ec !== Number(c.ec)) report.push({ code: c.code, field: "ec", ours: c.ec, guide: ec });
  }
  return { courses, unmatched, report };
}

// ── Fill-only merge (migration 0044) ─────────────────────────────────────────

const COURSE_TEXT = ["desc", "assessment", "expectedKnowledge"];
const DETAIL_TEXT = ["objectives", "teachingMethod", "contactHours", "literature", "exclusions", "registration"];
const DETAIL_LISTS = ["languages", "lecturers"];

const blank = (v) =>
  v == null ||
  (typeof v === "string" && !v.trim()) ||
  (Array.isArray(v) && v.length === 0) ||
  (typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) && Object.keys(v).length === 0);

// jsonb hands objects back with its own key order, so compare canonically.
const stable = (v) =>
  JSON.stringify(v ?? null, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]])
        )
      : x
  );

/**
 * What 0044 writes for one course: every value is taken from `entry` only
 * where the live value is null / "" / [] / {} (per blocks key for `blocks`).
 * Hand-edited or previously imported values are never overwritten.
 *
 * @param {object} course    live courses row (camelCase)
 * @param {object|null} existing  live course_details row, or null
 * @param {object} entry     one `courses[code]` entry of tudelft-ide-details.json
 * @param {{ retrievedAt: string }} opts
 * @returns {{ courseSet: object, details: object, changed: boolean }}
 *   `details` is the full row to upsert (with contentHash); `changed` is false
 *   when neither table would change, so a re-run writes nothing.
 */
export function planFill(course, existing, entry, { retrievedAt }) {
  const courseSet = {};
  for (const k of COURSE_TEXT) if (blank(course[k]) && !blank(entry.course?.[k])) courseSet[k] = entry.course[k];

  const cur = existing || {};
  const details = {
    objectives: cur.objectives ?? null,
    teachingMethod: cur.teachingMethod ?? null,
    contactHours: cur.contactHours ?? null,
    languages: cur.languages ?? [],
    assessmentTypes: cur.assessmentTypes ?? [],
    lecturers: cur.lecturers ?? [],
    literature: cur.literature ?? null,
    exclusions: cur.exclusions ?? null,
    registration: cur.registration ?? null,
    blocks: { ...(cur.blocks || {}) },
    i18n: cur.i18n ?? null,
    sourceUrl: cur.sourceUrl ?? null,
    sourceKind: existing ? cur.sourceKind : "official",
    retrievedAt: cur.retrievedAt ?? null,
    fieldSources: { ...(cur.fieldSources || {}) },
  };
  const e = entry.details || {};
  for (const k of [...DETAIL_TEXT, ...DETAIL_LISTS]) if (blank(details[k]) && !blank(e[k])) details[k] = e[k];
  for (const [key, blocks] of Object.entries(entry.blocks || {})) {
    if (blank(details.blocks[key])) details.blocks[key] = blocks;
  }
  // Provenance follows the value: a key is (re)labelled only when it has none.
  for (const [key, src] of Object.entries(entry.fieldSources || {})) {
    if (!details.fieldSources[key]) details.fieldSources[key] = src;
  }
  if (blank(details.sourceUrl)) details.sourceUrl = entry.sourceUrl;
  if (details.retrievedAt == null) details.retrievedAt = new Date(retrievedAt);

  details.contentHash = computeContentHash({ ...course, ...courseSet }, details);

  const detailKeys = Object.keys(details).filter((k) => k !== "retrievedAt");
  const detailsChanged =
    !existing ||
    detailKeys.some((k) => stable(details[k]) !== stable(cur[k])) ||
    (cur.retrievedAt == null) !== (details.retrievedAt == null);
  return { courseSet, details, changed: detailsChanged || Object.keys(courseSet).length > 0 };
}
