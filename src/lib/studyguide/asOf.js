// Study guide S3 (docs/plans/2026-10-04-studyguide-next-spec.md §6.3): a course
// as it stood at the end of an academic year, rebuilt from the live row by
// reversing the change log. Pure: no React, no database, no clock — the server
// (api/_lib/studyguide/yearData.js) reads the rows and hands them in.
//
// The log (archive A3, api/_lib/archive/courseChangeDiff.js) stores
//   { "<field>": { before, after } }
// with the camelCase keys of COURSE_COLUMNS and "details.<field>" for the
// course_details columns a writer authors. Only the keys in ASOF_FIELDS are
// ever reversed or returned; meta, actor and everything else stay out.
//
// Bulk writers (the courses import) log a text longer than 256 characters as
// a digest { length, sha256, head } instead of the text (boundLongText). A
// digest `before` says the text changed, not what it was: the field is then
// unknown for that year (null, listed in `unrecorded`), never the digest.

const YEAR_RE = /^(\d{4})-(\d{2})$/;
const YEARS_MAX = 10;

/**
 * Whether the tenant's change log is complete for regulation membership (ask
 * A-3: `regulationCourses` diffs). No writer logs it yet, so a regulation's
 * course list "as of" a year is the list as recorded now and says so.
 */
const REGULATIONS_TRACKED = false;

/** 2025 → "2025-26". */
export function yearLabel(first) {
  return `${first}-${String((first + 1) % 100).padStart(2, "0")}`;
}

/** @returns {{first:number,label:string}|null} null unless "YYYY-YY" with YY = (YYYY + 1) mod 100. */
export function parseGuideYear(value) {
  if (typeof value !== "string") return null;
  const m = YEAR_RE.exec(value);
  if (!m) return null;
  const first = Number(m[1]);
  return Number(m[2]) === (first + 1) % 100 ? { first, label: value } : null;
}

/**
 * T(Y): the last moment of academic year `first` — the end of the latest term
 * day on record ("YYYY-MM-DD"), else 31 August of the following year.
 */
export function yearCutoffMs(first, latestTermEnd) {
  const m = typeof latestTermEnd === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(latestTermEnd) : null;
  const [y, mo, d] = m ? [Number(m[1]), Number(m[2]) - 1, Number(m[3])] : [first + 1, 7, 31];
  return Date.UTC(y, mo, d, 23, 59, 59);
}

// The fields the guide shows (§6.3). Course columns, then course_details ones.
const COURSE_FIELDS = [
  "code",
  "name",
  "ec",
  "quarters",
  "span",
  "type",
  "category",
  "tracksCodes",
  "desc",
  "assessment",
  "expectedKnowledge",
  "i18n",
  "discontinued",
  "replaces",
  // shown on the course page too (prerequisites, "Registration required",
  // the official link): a past year must not show today's (review #253)
  "prereqs",
  "regRequired",
  "externalId",
];
const DETAIL_FIELDS = [
  "objectives",
  "teachingMethod",
  "contactHours",
  "languages",
  "assessmentTypes",
  "lecturers",
  "literature",
  "exclusions",
  "registration",
].map((k) => `details.${k}`);
const ASOF_FIELDS = new Set([...COURSE_FIELDS, ...DETAIL_FIELDS]);

/**
 * Guide section → the logged field its text is written from. A reversed field
 * invalidates that section's stored blocks (blocks are derived from the plain
 * text and are not logged themselves).
 */
export const SECTION_SOURCE_KEYS = {
  description: "desc",
  objectives: "details.objectives",
  assessment: "assessment",
  teaching: "details.teachingMethod",
  priorKnowledge: "expectedKnowledge",
  literature: "details.literature",
  exclusions: "details.exclusions",
  registration: "details.registration",
};

const none = (status) => ({
  status,
  state: null,
  reversed: new Set(),
  unrecorded: new Set(),
  changedSince: false,
  codeThen: null,
});

/** archive A3's long-text digest (courseChangeDiff.js boundLongText). A text field is never an object. */
function isTextDigest(v) {
  return (
    v != null &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    typeof v.sha256 === "string" &&
    Number.isInteger(v.length) &&
    typeof v.head === "string"
  );
}

// A change that created the course: it carries a `code` that had no value.
const isCreation = (diff) => diff?.code != null && typeof diff.code === "object" && diff.code.before == null;

const sameJson = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * @param {object} p
 *   live            flat state keyed like a diff: course fields by name, details fields as "details.<name>"
 *   changes         [{ atMs, diff }] — any order; only those after the cutoff matter
 *   cutoffMs        T(Y)
 *   historyStartMs  H(tenant): when the log's baseline was written (null = no baseline)
 * @returns {{status:"reconstructed"|"no_record"|"not_in_catalogue", state:object|null,
 *            reversed:Set<string>, unrecorded:Set<string>, changedSince:boolean, codeThen:string|null}}
 *   `unrecorded`: reversed fields whose value then is known only as a digest (state null).
 */
export function courseAsOf({ live, changes, cutoffMs, historyStartMs }) {
  if (historyStartMs == null || cutoffMs < historyStartMs) return none("no_record");
  const after = changes.filter((c) => c.atMs > cutoffMs).sort((a, b) => b.atMs - a.atMs);
  if (after.some((c) => isCreation(c.diff))) return none("not_in_catalogue");
  const state = {};
  for (const k of ASOF_FIELDS) if (k in live) state[k] = live[k];
  const reversed = new Set();
  const unrecorded = new Set();
  // Newest first, so the last assignment is the oldest change after the
  // cutoff — the year's value; whether it is unknown follows that one.
  for (const c of after) {
    for (const [key, ch] of Object.entries(c.diff || {})) {
      if (!ASOF_FIELDS.has(key) || !ch || typeof ch !== "object" || !("before" in ch)) continue;
      const digest = isTextDigest(ch.before);
      state[key] = digest ? null : (ch.before ?? null);
      if (digest) unrecorded.add(key);
      else unrecorded.delete(key);
      reversed.add(key);
    }
  }
  const differs = [...reversed].filter((k) => !sameJson(state[k], live[k]));
  const codeThen = state.code != null && state.code !== live.code ? state.code : null;
  return { status: "reconstructed", state, reversed, unrecorded, changedSince: differs.length > 0, codeThen };
}

// ── regulation by intake year ────────────────────────────────────────────────

const before = (ay, as, by, bs) => ay < by || (ay === by && as < bs);

/** True when the intake window ({from,to}: {academicYear,slot}|null) contains (year, slot). Null bounds are open. */
export function intakeCovers(intakes, year, slot = 1) {
  const { from, to } = intakes || {};
  if (from && before(year, slot, from.academicYear, from.slot ?? 1)) return false;
  if (to && before(to.academicYear, to.slot ?? 1, year, slot)) return false;
  return true;
}

/** The regulation of a programme for students starting in `year` (first slot): newest start wins; null if none. */
export function regulationForIntake(regulations, year) {
  const hits = (regulations || []).filter((r) => intakeCovers(r.intakes, year, 1));
  hits.sort((a, b) => (b.intakes?.from?.academicYear ?? -Infinity) - (a.intakes?.from?.academicYear ?? -Infinity));
  return hits[0] ?? null;
}

// ── the year switcher's list ─────────────────────────────────────────────────

/**
 * `years` (§6.3): every year with text coverage (its cutoff is not before the
 * baseline) or a recorded offering, plus the current year; newest first, at
 * most 10, never a future year.
 */
export function listYears({ currentFirst, historyStartMs, termEnds, offeringYears }) {
  const set = new Set([currentFirst]);
  if (historyStartMs != null) {
    for (let y = currentFirst; y > currentFirst - YEARS_MAX; y--) {
      if (yearCutoffMs(y, termEnds.get(y)) < historyStartMs) break;
      set.add(y);
    }
  }
  for (const y of offeringYears) if (y <= currentFirst) set.add(y);
  return [...set]
    .sort((a, b) => b - a)
    .slice(0, YEARS_MAX)
    .map(yearLabel);
}

/** Per-year coverage flags for the response's asOf.coverage. */
export function yearCoverage({ first, historyStartMs, termEnds, offeringYears }) {
  return {
    texts: historyStartMs != null && yearCutoffMs(first, termEnds.get(first)) >= historyStartMs,
    offerings: offeringYears.has(first),
    regulations: REGULATIONS_TRACKED,
  };
}
