// Shared core of the course-search evaluation (docs/studyguide/07 §5 S2, §6):
// tenant catalogue loaders, the golden-set loader, the per-query runner and
// the metrics. Used by scripts/eval-search.mjs (the report) and by
// src/lib/search/golden.test.js (the regression gate), so the two can never
// disagree about what a metric means.
//
// Deterministic and offline: catalogues come from checked-in files, the
// engine is the real src/lib/search pipeline, and nothing here touches the
// network or a database.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ASSESSMENTS as TUDELFT_ASSESSMENTS, EK as TUDELFT_EK, COURSES as TUDELFT_SEED } from "../../src/data/index.js";
import { isDiscontinued } from "../../src/lib/courseLifecycle.js";
import { getIndex } from "../../src/lib/search/engine.js";
import { searchPipeline } from "../../src/lib/search/pipeline.js";
import { loadTudelftDescriptions } from "../tudelft-descriptions.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const GOLDEN_DIR = `${ROOT}eval/golden-search`;

function readJson(relPath) {
  return JSON.parse(readFileSync(`${ROOT}${relPath}`, "utf8"));
}

// TU Delft AE lives in the DB only. The closest checked-in snapshot of what
// api/courses.js serves is what scripts/seed-tudelft.js writes: the seed rows
// of src/data/courses.js with `desc` replaced by the official study-guide text
// (scripts/catalogues/tudelft-descriptions.json, migration 0028), assessment
// and expected knowledge from the src/data side maps, and — where those are
// empty — the study-guide fields migration 0030 fills.
function tudelftSnapshot() {
  const official = loadTudelftDescriptions().courses;
  return TUDELFT_SEED.map((course) => {
    const sg = official[course.code];
    return {
      ...course,
      desc: sg?.desc || course.desc || "",
      assessment: TUDELFT_ASSESSMENTS[course.code] || sg?.assessment || "",
      expectedKnowledge: TUDELFT_EK[course.code] || sg?.expectedKnowledge || "",
    };
  });
}

function searchBlock(configPath) {
  const block = readJson(configPath)?.rulesConfig?.search;
  // Forced on: the eval measures the ranked engine. tudelft-ide has no search
  // block today, so its Browse runs the legacy substring scan in production;
  // its golden set measures what the ranked engine would do for it (and for
  // the studyguide, which uses the engine regardless).
  return { ...(block || {}), enabled: true };
}

export const TENANTS = Object.freeze({
  tum: () => ({
    courses: readJson("scripts/catalogues/tum.json").courses,
    config: searchBlock("scripts/catalogues/tum.config.json"),
  }),
  tudelft: () => ({ courses: tudelftSnapshot(), config: searchBlock("scripts/catalogues/tudelft.config.json") }),
  "tudelft-ide": () => ({
    courses: readJson("scripts/catalogues/tudelft-ide.json").courses,
    config: searchBlock("scripts/catalogues/tudelft-ide.config.json"),
  }),
});

export function loadTenant(slug) {
  const make = TENANTS[slug];
  if (!make) throw new Error(`unknown tenant ${slug}`);
  const { courses, config } = make();
  // What a student with an empty plan and no filter could be shown: the one
  // gate filterPredicate.js applies unconditionally (retired courses).
  const candidates = courses.filter((course) => !isDiscontinued(course));
  return { slug, courses, candidates, config: { ...config, filtered: candidates } };
}

export function loadGolden(slug) {
  return JSON.parse(readFileSync(`${GOLDEN_DIR}/${slug}/queries.json`, "utf8"));
}

export const QUERY_TYPES = Object.freeze([
  "exact",
  "title",
  "topic",
  "typo",
  "compound",
  "crosslingual",
  "nl",
  "constraint",
]);
const LANGS = new Set(["en", "de", "nl"]);

/**
 * Structural checks on a golden set against its catalogue: every judged code
 * exists and is not retired (a retired course can never be shown, so judging
 * it would only lower the ideal DCG), ids are unique, types and grades valid.
 * @returns {string[]} problems; empty when the set is sound
 */
export function validateGolden(tenant, golden) {
  const problems = [];
  const live = new Set(tenant.candidates.map((course) => course.code));
  const all = new Set(tenant.courses.map((course) => course.code));
  const ids = new Set();
  for (const q of golden) {
    const at = q?.id || JSON.stringify(q).slice(0, 40);
    if (!q.id || ids.has(q.id)) problems.push(`${at}: missing or duplicate id`);
    ids.add(q.id);
    if (typeof q.query !== "string" || !q.query.trim()) problems.push(`${at}: empty query`);
    if (!QUERY_TYPES.includes(q.type)) problems.push(`${at}: unknown type ${q.type}`);
    if (!LANGS.has(q.lang)) problems.push(`${at}: unknown lang ${q.lang}`);
    for (const [code, grade] of Object.entries(q.judgements || {})) {
      if (!all.has(code)) problems.push(`${at}: ${code} is not in the catalogue`);
      else if (!live.has(code)) problems.push(`${at}: ${code} is discontinued and can never be shown`);
      if (![0, 1, 2, 3].includes(grade)) problems.push(`${at}: ${code} has grade ${grade}`);
    }
  }
  return problems;
}

export function loadBaseline() {
  return JSON.parse(readFileSync(`${GOLDEN_DIR}/baseline.json`, "utf8"));
}

// The list the student actually looks at: the ranked results, or — when the
// strict (and relaxed) pass matched nothing — the capped rescue list.
function shownCodes(out) {
  const list = out.results.length > 0 ? out.results : out.rescueResults;
  return list.map((course) => course.code);
}

// Exponential gain (2^g - 1) with a log2 discount — the common nDCG form.
function dcg(grades) {
  let sum = 0;
  grades.forEach((g, i) => {
    sum += (2 ** g - 1) / Math.log2(i + 2);
  });
  return sum;
}

function ndcgAt(ranked, judgements, k) {
  const gains = ranked.slice(0, k).map((code) => judgements[code] ?? 0);
  const ideal = Object.values(judgements)
    .sort((a, b) => b - a)
    .slice(0, k);
  const idcg = dcg(ideal);
  return idcg > 0 ? dcg(gains) / idcg : null;
}

function maxGrade(judgements) {
  return Math.max(0, ...Object.values(judgements));
}

const KNOWN_ITEM = new Set(["exact", "title", "typo"]);
const SUCCESS_TYPES = new Set(["exact", "title"]);
const GRADED = new Set(["topic", "compound", "crosslingual", "nl", "constraint"]);
const RECALL_TYPES = new Set(["topic", "compound", "crosslingual", "nl"]);
// "Relevant" for recall: a grade of 2 or 3. A 1 is a passing mention.
const RELEVANT_GRADE = 2;

/**
 * Run one golden query through the real pipeline and score it.
 * @returns {object} per-query record
 */
export function scoreQuery(tenant, q) {
  const started = performance.now();
  const out = searchPipeline(tenant.courses, q.query, tenant.config);
  const latencyMs = performance.now() - started;
  const ranked = shownCodes(out);
  const judgements = q.judgements || {};
  const top = maxGrade(judgements);
  const firstTargetAt = top > 0 ? ranked.findIndex((code) => (judgements[code] ?? 0) >= top) : -1;
  const firstRelevantAt = ranked.findIndex((code) => (judgements[code] ?? 0) >= 1);
  const relevant = Object.keys(judgements).filter((code) => judgements[code] >= RELEVANT_GRADE);

  const record = {
    id: q.id,
    type: q.type,
    lang: q.lang,
    query: q.query,
    mode: out.mode,
    shown: ranked.length,
    top10: ranked.slice(0, 10),
    firstRelevantRank: firstRelevantAt === -1 ? null : firstRelevantAt + 1,
    firstTargetRank: firstTargetAt === -1 ? null : firstTargetAt + 1,
    zeroResult: out.results.length === 0,
    empty: ranked.length === 0,
    latencyMs,
  };
  if (SUCCESS_TYPES.has(q.type)) record.successAt1 = firstTargetAt === 0 ? 1 : 0;
  if (KNOWN_ITEM.has(q.type)) record.rr10 = firstTargetAt >= 0 && firstTargetAt < 10 ? 1 / (firstTargetAt + 1) : 0;
  if (GRADED.has(q.type)) record.ndcg10 = ndcgAt(ranked, judgements, 10);
  if (RECALL_TYPES.has(q.type) && relevant.length > 0) {
    const top20 = new Set(ranked.slice(0, 20));
    record.recall20 = relevant.filter((code) => top20.has(code)).length / relevant.length;
  }
  // A code-shaped known-item query answered with some other course first is
  // the worst outcome search can produce (07 §2.4, `MW 0007`).
  if (q.type === "exact" && /\d/.test(q.query)) {
    record.codeQuery = true;
    record.wrongTop1 = ranked.length > 0 && (judgements[ranked[0]] ?? 0) < top ? 1 : 0;
  }
  return record;
}

function mean(values) {
  const xs = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

function percentile(values, p) {
  const xs = values.slice().sort((a, b) => a - b);
  if (!xs.length) return null;
  return xs[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)];
}

const round = (v) => (v === null ? null : Math.round(v * 1e4) / 1e4);

function summarise(records) {
  const out = { queries: records.length };
  const pick = (key) => records.map((r) => r[key]).filter((v) => v !== undefined);
  const s1 = pick("successAt1");
  if (s1.length) out.successAt1 = round(mean(s1));
  const rr = pick("rr10");
  if (rr.length) out.mrr10 = round(mean(rr));
  const nd = pick("ndcg10").filter((v) => v !== null);
  if (nd.length) out.ndcg10 = round(mean(nd));
  const rc = pick("recall20");
  if (rc.length) out.recall20 = round(mean(rc));
  out.zeroResultRate = round(mean(records.map((r) => (r.zeroResult ? 1 : 0))));
  const wrong = pick("wrongTop1");
  if (wrong.length) out.wrongTop1Code = wrong.reduce((a, b) => a + b, 0);
  return out;
}

/**
 * Every golden query for one tenant, scored, plus per-bucket (query type) and
 * overall summaries.
 */
export async function evaluateTenant(slug) {
  const tenant = loadTenant(slug);
  const handle = getIndex(tenant.courses);
  const buildStarted = performance.now();
  await handle.whenReady();
  const buildMs = performance.now() - buildStarted;
  if (handle.buildError) throw handle.buildError;

  const golden = loadGolden(slug);
  // One warm-up pass so the first query does not carry minisearch's JIT
  // warm-up into the latency numbers.
  for (const q of golden) searchPipeline(tenant.courses, q.query, tenant.config);
  const records = golden.map((q) => scoreQuery(tenant, q));

  const buckets = {};
  for (const type of new Set(records.map((r) => r.type))) {
    buckets[type] = summarise(records.filter((r) => r.type === type));
  }
  const all = summarise(records);
  all.latencyP95Ms = round(
    percentile(
      records.map((r) => r.latencyMs),
      95
    )
  );
  return { tenant: slug, courses: tenant.courses.length, indexBuildMs: round(buildMs), buckets, all, records };
}

// Metrics where a higher number is better, and the ones where lower is.
const HIGHER_IS_BETTER = ["successAt1", "mrr10", "ndcg10", "recall20"];
const LOWER_IS_BETTER = ["zeroResultRate", "wrongTop1Code"];
// The gate: no ratio metric may move against us by more than this versus the
// committed baseline (07 §6: "no stage may lower [nDCG] by >0.02"), and the
// count of wrong code answers may never grow.
export const TOLERANCE = 0.02;
// Constraint queries ("propulsion 5 EC") need the S4a facet parser, which is
// out of scope; they are reported for information and never gate.
const UNGATED_BUCKETS = new Set(["constraint"]);

/**
 * Compare one tenant's summaries with the committed baseline. Returns a list
 * of human-readable regressions; empty means the gate passes.
 */
export function regressionsAgainst(baselineTenant, result) {
  const problems = [];
  const sections = { ...result.buckets, all: result.all };
  for (const [bucket, base] of Object.entries(baselineTenant || {})) {
    if (UNGATED_BUCKETS.has(bucket)) continue;
    const now = sections[bucket];
    if (!now) {
      problems.push(`${result.tenant}/${bucket}: bucket missing from this run`);
      continue;
    }
    for (const key of HIGHER_IS_BETTER) {
      if (typeof base[key] !== "number") continue;
      if (typeof now[key] !== "number" || now[key] < base[key] - TOLERANCE - 1e-9) {
        problems.push(`${result.tenant}/${bucket}.${key}: ${now[key]} < baseline ${base[key]} - ${TOLERANCE}`);
      }
    }
    for (const key of LOWER_IS_BETTER) {
      if (typeof base[key] !== "number") continue;
      const slack = key === "wrongTop1Code" ? 0 : TOLERANCE;
      if (typeof now[key] !== "number" || now[key] > base[key] + slack + 1e-9) {
        problems.push(`${result.tenant}/${bucket}.${key}: ${now[key]} > baseline ${base[key]} + ${slack}`);
      }
    }
  }
  return problems;
}

/** The summaries a baseline file stores: per bucket plus `all`, no latency. */
export function baselineEntry(result) {
  const entry = {};
  for (const [bucket, summary] of Object.entries({ ...result.buckets, all: result.all })) {
    const { latencyP95Ms: _latency, ...rest } = summary;
    entry[bucket] = rest;
  }
  return entry;
}
