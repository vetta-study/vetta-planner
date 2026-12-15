// Pure course -> search-document extraction, and pure per-tenant search
// config resolution (docs/course-search-plan.md §4, §5, §6.1).
//
// Two rules the rest of the search feature depends on are enforced HERE, not
// left to each call site:
//
//   1. Every language a course carries becomes its OWN field (`desc` /
//      `desc_de` / ...), never concatenated into one string. minisearch
//      normalises relevance by field length *per field* — merging German
//      into the English field would size the index against the wrong text
//      (2.44 MB, not 1.15 MB) and systematically penalise the 529 translated
//      TUM courses against the 39 that have no German description.
//   2. `assessment` / `expectedKnowledge` are plain row reads. Every catalogue
//      row comes from /api/courses, which carries both fields (the static
//      src/data side maps and their getAssessment/getEK fallback were retired,
//      docs/studyguide/06-spec.md S-08). Not importing courseHelpers.js also
//      keeps the static seed and profession tables out of any chunk that
//      imports search (the study guide's, in particular).
//
// This module never imports minisearch (that lives in engine.js) and never
// reads `_hydratedRulesConfig` or any other mutable tenant state — every
// function here takes what it needs as an argument, so it can be unit-tested
// with plain object fixtures and no hydration step.

function joinTags(tags) {
  return Array.isArray(tags) ? tags.join(" ") : "";
}

// Guide index rows carry lecturer names as strings; a course payload carries
// `{ name, role }`. Either way only the names are indexed.
function joinLecturers(lecturers) {
  if (!Array.isArray(lecturers)) return "";
  return lecturers
    .map((l) => (typeof l === "string" ? l : l?.name || ""))
    .filter(Boolean)
    .join(" ");
}

// The seven fields a query can match against, and how to pull each one off a
// course object. All seven are plain row reads (rule 2 above); this is the ONLY
// place in the search feature that touches `assessment`/`expectedKnowledge`.
// `lecturers` (06-spec §5.2, S-25) is shared by both surfaces; planner rows
// carry none today, so it indexes as "" there and planner ranking is unchanged.
export const FIELD_MANIFEST = [
  { key: "code", get: (course) => course?.code || "" },
  { key: "name", get: (course) => course?.name || "" },
  { key: "tags", get: (course) => joinTags(course?.tags) },
  { key: "desc", get: (course) => course?.desc || "" },
  { key: "assessment", get: (course) => course?.assessment || "" },
  { key: "expectedKnowledge", get: (course) => course?.expectedKnowledge || "" },
  { key: "lecturers", get: (course) => joinLecturers(course?.lecturers) },
];

// `code` and `lecturers` never get a translated sibling — a module code and a
// person's name read the same in every language — so only these five fields
// ever grow a `_<locale>` slot.
const UNTRANSLATED_FIELDS = new Set(["code", "lecturers"]);
const LOCALIZABLE_FIELDS = FIELD_MANIFEST.filter((f) => !UNTRANSLATED_FIELDS.has(f.key)).map((f) => f.key);

// Every document is guaranteed a `_de` slot (default "") even when this
// particular course has no German override, so every course from a given
// catalogue shares the same key set — the shape §5 documents today. A course
// carrying some OTHER locale (tenant three) still gets its own `_<locale>`
// slots below; "de" is a baseline, not the only language this code knows
// about.
const GUARANTEED_LOCALES = ["de"];

// Reads one field off one locale's override bucket (e.g. `course.i18n.de`).
// Returns undefined when the bucket doesn't exist or doesn't override this
// particular field, so the caller can tell "not overridden" apart from "".
function readLocaleField(bucket, fieldKey) {
  if (!bucket || typeof bucket !== "object") return undefined;
  const raw = bucket[fieldKey];
  if (raw === undefined || raw === null) return undefined;
  return fieldKey === "tags" ? joinTags(raw) : String(raw);
}

// course -> flat search document. Locale-independent: this must return the
// identical object whichever language the UI is currently displaying, so it
// never calls getLocale() or reads any module-level locale state — it only
// ever looks at the `course` object passed in.
//
// Language resolution:
//   - The base fields (`name`, `tags`, `desc`, `assessment`,
//     `expectedKnowledge`) are the ENGLISH text. Prefer `course.i18n.en.<field>`
//     when the course carries one (the shape a later change adds — see
//     docs/course-search-plan.md §5); otherwise fall back to the field read
//     straight off the course row via FIELD_MANIFEST, which is what today's
//     catalogues (both TUM and TU Delft) already carry as English.
//   - Every OTHER locale key actually present on `course.i18n` (plus the
//     guaranteed "de" slot above) becomes its own `<field>_<locale>` key,
//     read directly from that locale's override bucket. There is no side-map
//     fallback for non-English text — the offline fallback data in src/data/
//     is English-only.
// This loop never special-cases a hardcoded locale name beyond the "de"
// baseline slot: a tenant-three course with `i18n.fr` gets `name_fr`,
// `desc_fr`, etc. for free.
export function extractSearchDoc(course) {
  const c = course || {};
  const doc = { id: c.code || "" };
  for (const { key, get } of FIELD_MANIFEST) {
    doc[key] = get(c);
  }

  const i18n = c.i18n && typeof c.i18n === "object" ? c.i18n : {};
  const localesPresent = new Set(Object.keys(i18n));

  if (localesPresent.has("en")) {
    for (const key of LOCALIZABLE_FIELDS) {
      const enValue = readLocaleField(i18n.en, key);
      if (enValue !== undefined) doc[key] = enValue;
    }
  }

  const localesToEmit = new Set(GUARANTEED_LOCALES);
  for (const loc of localesPresent) {
    if (loc !== "en") localesToEmit.add(loc);
  }
  for (const loc of localesToEmit) {
    const bucket = i18n[loc];
    for (const key of LOCALIZABLE_FIELDS) {
      doc[`${key}_${loc}`] = readLocaleField(bucket, key) ?? "";
    }
  }

  return doc;
}

// §6.1 defaults. A description mention must never outrank a title match, and
// a curated tag is stronger evidence than free prose — hence the ordering. A
// lecturer's surname is strong evidence too, but must never outrank a title
// (06-spec §5.2): below `tags`, above `desc`.
export const DEFAULT_SEARCH_WEIGHTS = Object.freeze({
  code: 10,
  name: 6,
  tags: 4,
  lecturers: 3,
  desc: 1.5,
  assessment: 1,
  expectedKnowledge: 0.5,
});

// There is deliberately no exported DEFAULT_SEARCH_CONFIG constant — the way to
// get one is `resolveSearchConfig(undefined)`, so there is exactly one path that
// produces a config object and no second definition to drift from it.

// block -> merged config. Takes the config block as a plain argument and
// never reaches for `_hydratedRulesConfig` itself — the one caller that reads
// tenant config is responsible for handing the block in, which is what keeps
// this function (and everything it feeds) testable with no hydration step.
// A partial override merges into the defaults field-by-field; an unknown key
// under `weights` (or at the top level) is silently ignored rather than
// thrown on, since a typo in a tenant config block must degrade to defaults,
// not break the page.
export function resolveSearchConfig(block) {
  const b = block && typeof block === "object" ? block : {};
  const weights = { ...DEFAULT_SEARCH_WEIGHTS };
  const overrides = b.weights && typeof b.weights === "object" ? b.weights : {};
  for (const key of Object.keys(DEFAULT_SEARCH_WEIGHTS)) {
    const v = overrides[key];
    if (typeof v === "number" && Number.isFinite(v)) weights[key] = v;
  }
  return {
    enabled: b.enabled === true,
    weights,
  };
}

const PARTS_SUFFIX = "Parts";
// 07 §5 S1.2's "~0.5x the base": tunable here, measured by `npm run eval:search`.
const DECOMPOUND_WEIGHT = 0.5;

// The index field holding what the acronym lexicon ADDED to a course's text
// ("Applied CFD" -> "computational fluid dynamic"), kept out of the field the
// course actually wrote (07 §5 S1.5). Before, an expansion scored like a title
// word, and "dynamics" ranked Applied CFD first. Weighted like a description
// word: evidence, but never title evidence.
export const EXPANSIONS_FIELD = "expansions";
const EXPANSIONS_WEIGHT = 1;

// A `<field>_<locale>` index field (e.g. "desc_de") carries the same signal
// as its base field in another language, so it inherits that field's weight
// rather than needing its own config row — otherwise every tenant language
// added after this one shipped would rank at 0 until someone remembered to
// add a weight entry for it.
export function weightForField(config, fieldKey) {
  const weights = config?.weights || DEFAULT_SEARCH_WEIGHTS;
  if (weights[fieldKey] !== undefined) return weights[fieldKey];
  const underscoreAt = fieldKey.indexOf("_");
  const baseKey = underscoreAt === -1 ? null : fieldKey.slice(0, underscoreAt);
  if (baseKey && weights[baseKey] !== undefined) return weights[baseKey];
  // "descParts_de" holds the decompounded parts of "desc_de" (engine.js,
  // 07 §5 S1.2) and scores at a fraction of it, so a split part never
  // outweighs a word the course actually wrote.
  if (baseKey?.endsWith(PARTS_SUFFIX)) {
    return (
      DECOMPOUND_WEIGHT * weightForField(config, baseKey.slice(0, -PARTS_SUFFIX.length) + fieldKey.slice(underscoreAt))
    );
  }
  if (fieldKey === EXPANSIONS_FIELD) return EXPANSIONS_WEIGHT;
  return 0;
}
