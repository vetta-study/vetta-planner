// Shared core of the Browse relevance evaluation (browse-relevance spec §5,
// P0.4). Used by scripts/eval-browse.mjs (the report) and by
// src/lib/browse/goldenBrowse.test.js (the structural check on the golden
// files), so the two can never disagree about how a profile is ranked.
//
// Two halves:
//   - QUERIES: the existing per-tenant golden query sets in
//     eval/golden-search/<tenant>/queries.json, run through the same
//     searchPipeline the search eval uses, scored here with precision@5 on
//     top of the search eval's own nDCG@10 and zero-result rate. One set of
//     query labels, two reports; never a second copy of the queries.
//   - PROFILES: eval/golden-browse/<tenant>.json, the "For me" ranking with
//     an empty search box — the default view Browse opens on. Built exactly
//     like src/App.jsx + BrowseElectives.jsx + useCourseSearch.js: typed
//     About-You lines, then the role's skills; preferenceTerms() with the
//     typed line count; one searchRescue OR pass; orderCoursesByPreference.
//
// Deterministic and offline: checked-in catalogues, the real engine, no
// network, no database. Role skills come from the static PROFESSIONS table;
// production may serve DB-backfilled skills for the same code
// (App.jsx findProfession), so a live profile can differ slightly.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PROFESSIONS } from "../../src/data/professions.js";
import {
  normalizedPreferenceScores,
  orderCoursesByPreference,
  preferenceQuery,
  preferenceTerms,
} from "../../src/lib/browse/preference.js";
import { getIndex } from "../../src/lib/search/engine.js";
import { resolveSearchConfig } from "../../src/lib/search/fields.js";
import { searchPipeline } from "../../src/lib/search/pipeline.js";
import { loadGolden, loadTenant } from "./search-eval.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

// Tenants with a profile file. tudelft-ide is left out on purpose: the
// profession list is aerospace-only, so an IDE "For me" profile would be
// measuring a mismatch, not the ranking.
export const BROWSE_TENANTS = Object.freeze(["tum", "tudelft"]);

// A grade of 2 or more is "relevant" for precision, matching the search
// eval's recall threshold (scripts/lib/search-eval.mjs RELEVANT_GRADE).
const RELEVANT_GRADE = 2;

export function loadProfiles(slug) {
  return JSON.parse(readFileSync(`${ROOT}eval/golden-browse/${slug}.json`, "utf8")).profiles;
}

/** The profile text and typed-line count, assembled like src/App.jsx. */
export function profileInput(profile) {
  const nonEmpty = (s) => typeof s === "string" && s.trim();
  const typedText = (profile.typed || []).filter(nonEmpty).join("\n");
  const typedLineCount = typedText.split(/\r?\n+/).filter(nonEmpty).length;
  const skills = PROFESSIONS.find((p) => p.code === profile.role)?.skills || [];
  const text = [typedText, ...skills].filter(nonEmpty).join("\n");
  return { text, typedLineCount };
}

/**
 * Structural checks: judged codes are live in the catalogue, ids unique,
 * grades valid, the role exists, at least one grade-3 course per profile.
 * @returns {string[]} problems; empty when the file is sound
 */
export function validateProfiles(tenant, profiles) {
  const problems = [];
  const live = new Set(tenant.candidates.map((c) => c.code));
  const ids = new Set();
  for (const p of profiles) {
    const at = p?.id || "(no id)";
    if (!p.id || ids.has(p.id)) problems.push(`${at}: missing or duplicate id`);
    ids.add(p.id);
    if (!PROFESSIONS.some((x) => x.code === p.role)) problems.push(`${at}: unknown role ${p.role}`);
    if (!Array.isArray(p.typed) || !p.typed.some((s) => typeof s === "string" && s.trim()))
      problems.push(`${at}: no typed line`);
    const grades = Object.entries(p.judgements || {});
    if (!grades.some(([, g]) => g === 3)) problems.push(`${at}: no grade-3 course`);
    for (const [code, g] of grades) {
      if (!live.has(code)) problems.push(`${at}: ${code} is not a live course`);
      if (![0, 1, 2, 3].includes(g)) problems.push(`${at}: ${code} has grade ${g}`);
    }
  }
  return problems;
}

// Exponential gain with a log2 discount — the same form as the search eval.
function dcg(grades) {
  return grades.reduce((sum, g, i) => sum + (2 ** g - 1) / Math.log2(i + 2), 0);
}

export function ndcgAt(ranked, judgements, k) {
  const gains = ranked.slice(0, k).map((code) => judgements[code] ?? 0);
  const ideal = Object.values(judgements)
    .sort((a, b) => b - a)
    .slice(0, k);
  const idcg = dcg(ideal);
  return idcg > 0 ? dcg(gains) / idcg : null;
}

export function precisionAt(ranked, judgements, k) {
  const top = ranked.slice(0, k);
  if (!top.length) return null;
  return top.filter((code) => (judgements[code] ?? 0) >= RELEVANT_GRADE).length / k;
}

const round = (v) => (v === null || v === undefined ? null : Math.round(v * 1e4) / 1e4);

function mean(values) {
  const xs = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

/** The order an empty Browse box shows for one profile, plus its terms. */
export function rankProfile(tenant, index, searchConfig, profile) {
  const { text, typedLineCount } = profileInput(profile);
  const terms = preferenceTerms(text, { typedLineCount });
  const pass = index.searchRescue(preferenceQuery(terms), { config: searchConfig });
  const scores = normalizedPreferenceScores(pass?.hits || []);
  const ordered = orderCoursesByPreference(tenant.candidates, scores);
  return { terms, matched: scores.size, ranked: ordered.map((c) => c.code) };
}

/** Every profile and every golden query for one tenant, scored. */
export async function evaluateBrowse(slug) {
  const tenant = loadTenant(slug);
  const searchConfig = resolveSearchConfig(tenant.config);
  const index = getIndex(tenant.candidates);
  await index.whenReady();
  if (index.buildError) throw index.buildError;
  // searchPipeline memoises its index on the array it is given.
  await getIndex(tenant.courses).whenReady();

  const profiles = loadProfiles(slug).map((p) => {
    const { terms, matched, ranked } = rankProfile(tenant, index, searchConfig, p);
    return {
      id: p.id,
      terms,
      matched,
      top10: ranked.slice(0, 10),
      precision5: round(precisionAt(ranked, p.judgements, 5)),
      ndcg10: round(ndcgAt(ranked, p.judgements, 10)),
    };
  });

  const queries = loadGolden(slug).map((q) => {
    const out = searchPipeline(tenant.courses, q.query, tenant.config);
    const list = out.results.length > 0 ? out.results : out.rescueResults;
    const ranked = list.map((c) => c.code);
    const judgements = q.judgements || {};
    const graded = Object.keys(judgements).length > 0;
    return {
      id: q.id,
      type: q.type,
      zeroResult: out.results.length === 0,
      precision5: graded ? round(precisionAt(ranked, judgements, 5)) : null,
      ndcg10: graded ? round(ndcgAt(ranked, judgements, 10)) : null,
    };
  });

  const conversational = queries.filter((q) => q.type === "nl");
  return {
    tenant: slug,
    courses: tenant.candidates.length,
    summary: {
      profiles: profiles.length,
      profilePrecision5: round(mean(profiles.map((p) => p.precision5))),
      profileNdcg10: round(mean(profiles.map((p) => p.ndcg10))),
      queries: queries.length,
      queryPrecision5: round(mean(queries.map((q) => q.precision5))),
      queryNdcg10: round(mean(queries.map((q) => q.ndcg10))),
      zeroResults: queries.filter((q) => q.zeroResult).length,
      conversationalNdcg10: round(mean(conversational.map((q) => q.ndcg10))),
    },
    profiles,
    queries,
  };
}
