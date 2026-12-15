#!/usr/bin/env node
// Offline eval harness foundation for the profession-lookup agent
// (api/_lib/professionAgent.js, api/_lib/professionTools.js), mirroring
// scripts/eval-suggestions.mjs's structure but for a tool-calling agent
// instead of a single-shot prompt.
//
// THIS FILE (fixture-store / fetch-interception foundation only): a golden
// case (see eval/golden-professions/*.json) carries a `fixtures` map keyed by
// normalized outbound URL (see normalizeFixtureUrl) plus a recorded
// `cachedResponse`. Both professionTools.js's fetchJson() and
// aiProvider.js's callModel()/callGroundedSearch() call bare `fetch(...)`
// resolved against `globalThis` at call time (never captured at import
// time), so this harness can transparently intercept every outbound call by
// swapping `globalThis.fetch` for the duration of a run — see
// withStubbedFetch() below.
//
// Three modes:
//   - "replay" (default/CI): every fetch is answered from `kase.fixtures`;
//     a model-host (Gemini) fetch is a hard error (EvalOfflineViolation) —
//     replay must never call the model or spend money/be non-deterministic.
//   - "live": fixtures answer ESCO/Arbeitsagentur calls when present (falls
//     through to a real network call on a miss), the model is called for
//     real — useful for recording/refreshing a case against reality.
//   - "record": every call (including the model) goes to the real network;
//     non-model responses are captured via `onRecord` for a later task to
//     persist into a case's `fixtures` map.
//
// Later tasks build the case loader, the runner core (agent invocation via
// professionAgent.js), grading against `expectations`, and the CLI. This
// file intentionally stops at the fixture-store/fetch-stub primitives so
// those tasks have a single, well-exported foundation to build on.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { runAgent } from "../api/_lib/agentLoop.js";
import { parseModelJson } from "../api/_lib/aiProvider.js";
import { PROFESSION_RESPONSE_FORMAT } from "../api/_lib/aiSchemas.js";
import {
  buildProfessionSystemPrompt,
  buildProfessionTaskMessage,
  PROFESSION_MODE,
  validateAndTagProfile,
} from "../api/_lib/professionAgent.js";
import { PROFESSION_TOOL_NAMES, pickProfessionTools } from "../api/_lib/professionTools.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

export const MODEL_HOST = "generativelanguage.googleapis.com";

// ── Fixture key normalization ───────────────────────────────────────────────
// Golden cases key `fixtures` by origin + pathname + sorted query params
// (the `key` param dropped — that's how Gemini's native grounded-search
// endpoint carries the API key, and it must never leak into a fixture key).
// The fragment is dropped too (never sent over the wire, irrelevant to the
// request).

export function normalizeFixtureUrl(url) {
  const parsed = new URL(url);
  const params = [];
  for (const [k, v] of parsed.searchParams.entries()) {
    if (k === "key") continue;
    params.push([k, v]);
  }
  params.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const query = params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
  const base = `${parsed.origin}${parsed.pathname}`;
  return query ? `${base}?${query}` : base;
}

export function isModelHost(url) {
  return new URL(url).hostname === MODEL_HOST;
}

function isUpstashHost(url) {
  return new URL(url).hostname.endsWith(".upstash.io");
}

function withoutPostingPageSize(url) {
  const parsed = new URL(url);
  if (
    parsed.hostname !== "rest.arbeitsagentur.de" ||
    !parsed.pathname.endsWith("/jobboerse/jobsuche-service/pc/v4/jobs")
  ) {
    return null;
  }
  parsed.searchParams.delete("size");
  return normalizeFixtureUrl(parsed.toString());
}

function postingSearchQueriesOverlap(a, b) {
  const tokens = (value) =>
    String(value || "")
      .toLocaleLowerCase("de")
      .split(/[^\p{L}\p{N}]+/u)
      .filter((token) => token.length >= 4);
  const left = tokens(new URL(a).searchParams.get("was"));
  const right = tokens(new URL(b).searchParams.get("was"));
  if (left.length === 0 || right.length === 0) return false;
  const matches = left.filter((x) => right.some((y) => x.startsWith(y) || y.startsWith(x))).length;
  return matches >= Math.min(2, left.length, right.length);
}

function escoSearchQueriesOverlap(a, b) {
  const leftUrl = new URL(a);
  const rightUrl = new URL(b);
  if (
    leftUrl.origin !== rightUrl.origin ||
    leftUrl.pathname !== rightUrl.pathname ||
    !leftUrl.pathname.endsWith("/search")
  ) {
    return false;
  }
  const tokens = (url) =>
    String(url.searchParams.get("text") || "")
      .toLocaleLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((token) => token.length >= 4);
  const left = tokens(leftUrl);
  const right = tokens(rightUrl);
  if (left.length === 0 || right.length === 0) return false;
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  return shorter.every((token) =>
    longer.some((candidate) => token.startsWith(candidate) || candidate.startsWith(token))
  );
}

// ── Offline-mode guard ──────────────────────────────────────────────────────

export class EvalOfflineViolation extends Error {
  constructor(url) {
    super(`replay mode must never call the model host, but saw a fetch to: ${url}`);
    this.name = "EvalOfflineViolation";
  }
}

// ── Fetch stub ───────────────────────────────────────────────────────────────

// NOTE: fixture lookups here compare against `kase.fixtures` keys AS-IS — only
// `runCase` pre-normalizes a loaded case's fixture keys (via
// normalizeCaseFixtures) before stubbing. Any other caller (tests, ad-hoc
// scripts) building a case object directly must key `fixtures` in
// normalizeFixtureUrl's canonical form itself, or a lookup will silently miss
// (599) with no indication the cause was param ordering.
export function makeStubFetch(kase, { mode, realFetch, onMiss, onRecord }) {
  return async function stubFetch(url, init) {
    if (isModelHost(url)) {
      if (mode === "replay") throw new EvalOfflineViolation(url);
      // "live" or "record" — always hit the real model.
      return await realFetch(url, init);
    }

    // The production model client checks its Redis-backed circuit breaker
    // around every Gemini call. Evals must neither touch production Redis nor
    // count those internal GET/SET calls as public-source fixture misses.
    if (isUpstashHost(url)) {
      let commands = [];
      try {
        commands = JSON.parse(init?.body || "[]");
      } catch {
        commands = [];
      }
      const result = commands.map((command) => ({
        result: String(command?.[0] || "").toLowerCase() === "get" ? null : "OK",
      }));
      return new Response(JSON.stringify(result), { status: 200 });
    }

    if (mode === "record") {
      const res = await realFetch(url, init);
      onRecord?.(normalizeFixtureUrl(url), res.clone());
      return res;
    }

    // "live" or "replay" — answer from the case's fixtures.
    const key = normalizeFixtureUrl(url);
    let fixture = kase.fixtures?.[key];
    // The agent may request 3, 5, or 10 postings for the same query. Reuse the
    // recorded search response for that query regardless of page-size choice;
    // otherwise a harmless tool-argument variation becomes a fixture miss and
    // silently removes the market signal from a live eval.
    const sizeAgnosticKey = withoutPostingPageSize(key);
    if (!fixture && sizeAgnosticKey) {
      fixture = Object.entries(kase.fixtures || {}).find(
        ([fixtureKey]) =>
          withoutPostingPageSize(fixtureKey) === sizeAgnosticKey ||
          (withoutPostingPageSize(fixtureKey) && postingSearchQueriesOverlap(key, fixtureKey))
      )?.[1];
    }
    if (!fixture) {
      fixture = Object.entries(kase.fixtures || {}).find(([fixtureKey]) =>
        escoSearchQueriesOverlap(key, fixtureKey)
      )?.[1];
    }
    if (fixture) {
      const body = "rawBody" in fixture ? fixture.rawBody : JSON.stringify(fixture.body);
      return new Response(body, { status: fixture.status });
    }

    onMiss?.(key);
    return new Response(JSON.stringify({ error: "fixture_miss", url: key }), { status: 599 });
  };
}

// ── Install/restore ──────────────────────────────────────────────────────────

export async function withStubbedFetch(kase, mode, fn, { onMiss, onRecord } = {}) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = makeStubFetch(kase, { mode, realFetch, onMiss, onRecord });
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ── Paths + golden case loading ─────────────────────────────────────────────

const GOLDEN_DIR = path.join(REPO_ROOT, "eval", "golden-professions");
const REPORTS_DIR = path.join(REPO_ROOT, "eval", "reports-professions");

export function loadGoldenCases(dir = GOLDEN_DIR) {
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  return files
    .map((f) => ({ ...JSON.parse(readFileSync(path.join(dir, f), "utf8")), _file: path.join(dir, f) }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// Golden cases key `fixtures` by a human-readable literal URL (the exact
// string professionTools.js builds), which is NOT necessarily in
// normalizeFixtureUrl's canonical param-sorted form. Re-key through the same
// normalizer the stub uses so both sides always agree — normalizeFixtureUrl is
// idempotent, so an already-canonical key is unchanged.
export function normalizeCaseFixtures(kase) {
  if (!kase.fixtures) return kase;
  const fixtures = {};
  for (const [key, value] of Object.entries(kase.fixtures)) {
    fixtures[normalizeFixtureUrl(key)] = value;
  }
  return { ...kase, fixtures };
}

// ── Eval ctx ────────────────────────────────────────────────────────────────
// Mirrors api/professions-lookup.js's ctx (~178-188) exactly, minus the
// request-scoped db/tenantId: `db: null` + `tenantId: null` makes
// tenant_catalogue_overlap short-circuit to {courses: []} (see
// professionTools.js's tenantCatalogueOverlapImpl null-check) instead of
// needing a live Postgres connection for an offline eval.

export function makeEvalCtx(kase) {
  return {
    tenantId: null,
    db: null,
    locale: kase.locale || "en",
    deadlineMs: Date.now() + 120_000,
    budgets: kase.budgets || { grounded: 1, external: 10 },
    spent: { grounded: 0, external: 0 },
    evidence: {
      escoSkills: new Set(),
      escoUris: new Set(),
      escoFetchedUris: new Set(),
      escoOccupations: new Map(),
      postingText: "",
      postingCounts: new Map(),
      sources: [],
    },
    groundedUsage: null,
    _courses: null,
  };
}

// ── Replay: re-run the recorded tool calls against the fixture store ────────
// Order is load-bearing — professionTools.js's esco_get_occupation refuses a
// URI that no prior esco_search_occupation put into ctx.evidence.escoUris.

export async function replayToolCalls(kase, ctx) {
  const { toolImpls } = pickProfessionTools(PROFESSION_TOOL_NAMES);
  const toolTrace = [];
  for (const tc of kase.toolCalls || []) {
    const impl = toolImpls[tc.name];
    if (!impl) {
      toolTrace.push({ name: tc.name, ok: false, error: `unknown tool: ${tc.name}` });
      continue;
    }
    let result;
    try {
      result = await impl(tc.input || {}, ctx);
    } catch (err) {
      result = { error: err?.message || "tool threw" };
    }
    toolTrace.push({ name: tc.name, ok: !result?.error, error: result?.error ?? null });
  }
  return toolTrace;
}

// ── Live/record agent wiring ────────────────────────────────────────────────
// Every value below is READ from professionAgent.js / aiSchemas.js rather than
// retyped, so a drift-pin test can catch divergence from production.

export function buildRunConfig(kase, ctx) {
  return {
    model: PROFESSION_MODE.model,
    system: buildProfessionSystemPrompt({
      tenantName: kase.tenantName || kase.tenant || undefined,
      locale: ctx.locale,
    }),
    messages: [{ role: "user", content: buildProfessionTaskMessage(kase.profession) }],
    maxHops: PROFESSION_MODE.maxHops,
    max_tokens: PROFESSION_MODE.maxTokens,
    temperature: PROFESSION_MODE.temperature,
    finalTemperature: PROFESSION_MODE.finalTemperature,
    responseFormat: PROFESSION_RESPONSE_FORMAT,
  };
}

async function runLiveAgent(kase, ctx, { mode }) {
  const { tools, toolImpls } = pickProfessionTools(PROFESSION_TOOL_NAMES);
  const toolTrace = [];
  // agentLoop's onToolStep only carries {name, status} — no args/result — so a
  // full trace (needed to re-persist `toolCalls` in record mode) has to come
  // from wrapping the impls themselves.
  const wrapped = {};
  for (const [name, impl] of Object.entries(toolImpls)) {
    wrapped[name] = async (input, c) => {
      const out = await impl(input, c);
      toolTrace.push({ name, input, output: out, ok: !out?.error, error: out?.error ?? null });
      return out;
    };
  }
  const agentResult = await runAgent({
    ...buildRunConfig(kase, ctx),
    tools,
    toolImpls: mode === "record" ? wrapped : toolImpls,
    ctx,
    deadlineMs: ctx.deadlineMs,
  });
  return { agentResult, toolTrace };
}

function isCircuitOpen(agentResult) {
  return agentResult?.status === 503 && agentResult?.data?.stopReason === "circuit_open";
}

// ── Final text acquisition (production retry semantics) ────────────────────

async function getFinalText(kase, ctx, { mode }) {
  if (mode === "replay") {
    return { text: kase.cachedResponse ?? "{}", attempts: 1, agentResult: null, toolTrace: null };
  }

  // Same bounded-retry contract as api/professions-lookup.js (~229-249): retry
  // ONLY on an ok-but-unparseable final turn, never on a hard failure and never
  // on a deliberate {"error":...} answer.
  const MAX_ATTEMPTS = 3;
  let agentResult = null;
  let toolTrace = null;
  let attempts = 0;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    attempts++;
    try {
      const r = await runLiveAgent(kase, ctx, { mode });
      agentResult = r.agentResult;
      toolTrace = r.toolTrace;
    } catch (err) {
      console.error(`[${kase.id}] agent run threw:`, err);
      agentResult = null;
    }
    // An open "ai" breaker means the model was never called at all — counting
    // that as a case failure would cascade one flake into every later case.
    if (isCircuitOpen(agentResult)) {
      return {
        text: "{}",
        attempts,
        agentResult,
        toolTrace,
        inconclusive: true,
        inconclusiveReason: "ai circuit breaker open (status 503 / circuit_open) — model never called",
      };
    }
    if (!agentResult?.ok) break;
    if (parseModelJson(agentResult.data.text)) break;
    if (attempt < MAX_ATTEMPTS - 1) {
      console.warn(`[${kase.id}] empty/unparseable model output, retry ${attempt + 1}/${MAX_ATTEMPTS - 1}`);
    }
  }
  return {
    text: agentResult?.ok ? agentResult.data.text : "{}",
    attempts,
    agentResult,
    toolTrace,
    inconclusive: false,
    inconclusiveReason: null,
  };
}

// ── Per-case orchestration ──────────────────────────────────────────────────

export async function runCase(kase, { mode, onRecord } = { mode: "replay" }) {
  const ctx = makeEvalCtx(kase);
  const fixtureMisses = [];
  const t0 = performance.now();
  let toolTrace = null;
  let text = "{}";
  let attempts = 1;
  let agentResult = null;
  let inconclusive = false;
  let inconclusiveReason = null;

  await withStubbedFetch(
    normalizeCaseFixtures(kase),
    mode,
    async () => {
      if (mode === "replay") {
        toolTrace = await replayToolCalls(kase, ctx);
        const r = await getFinalText(kase, ctx, { mode });
        text = r.text;
        attempts = r.attempts;
        return;
      }
      const r = await getFinalText(kase, ctx, { mode });
      text = r.text;
      attempts = r.attempts;
      agentResult = r.agentResult;
      toolTrace = r.toolTrace;
      inconclusive = !!r.inconclusive;
      inconclusiveReason = r.inconclusiveReason || null;
    },
    { onMiss: (url) => fixtureMisses.push(url), onRecord }
  );

  const durationMs = performance.now() - t0;
  const parsed = parseModelJson(text);
  const tagged = parsed ? validateAndTagProfile(parsed, ctx.evidence) : null;

  return {
    report: scoreCase(kase, {
      parsed,
      tagged,
      evidence: ctx.evidence,
      toolTrace,
      hops: agentResult?.hops,
      attempts,
      durationMs,
      mode,
      fixtureMisses,
      inconclusive,
      inconclusiveReason,
    }),
    text,
    toolTrace,
  };
}

// ── Expectation checks ──────────────────────────────────────────────────────
// `classification` splits deterministic assertions about the CODE path
// (validateAndTagProfile / the tool layer) from assertions about MODEL
// judgement, so a regression in one is never masked by the other's rate.

function countProvenance(skills, provenance) {
  return (skills || []).filter((s) => s.provenance === provenance).length;
}

export function checkExpectation(expectation, { profile, tagged, parsed, evidence, toolTrace, hops }) {
  const { type, value } = expectation;
  switch (type) {
    case "sourceIs":
      return {
        pass: profile?.source === value,
        detail: `source=${profile?.source ?? "(none)"} (want ${value})`,
        classification: "code",
      };
    case "minProvenanceCount": {
      const n = countProvenance(profile?.skills, value?.provenance);
      return {
        pass: n >= value?.n,
        detail: `${n} skill(s) with provenance "${value?.provenance}" (min ${value?.n})`,
        classification: "code",
      };
    }
    case "maxProvenanceCount": {
      const n = countProvenance(profile?.skills, value?.provenance);
      return {
        pass: n <= value?.n,
        detail: `${n} skill(s) with provenance "${value?.provenance}" (max ${value?.n})`,
        classification: "code",
      };
    }
    case "demotionsAtLeast": {
      const d = tagged?.demotions || { taxonomy: 0, postings: 0 };
      const wantTax = value?.taxonomy ?? 0;
      const wantPost = value?.postings ?? 0;
      return {
        pass: (d.taxonomy || 0) >= wantTax && (d.postings || 0) >= wantPost,
        detail: `demotions taxonomy=${d.taxonomy || 0} postings=${d.postings || 0} (min ${wantTax}/${wantPost})`,
        classification: "code",
      };
    }
    case "escoUriMatches": {
      const actual = profile?.escoUri ?? null;
      return { pass: actual === value, detail: `escoUri=${actual}`, classification: "code" };
    }
    case "postingsCountMatches": {
      const actual = profile?.postings?.count ?? null;
      return { pass: actual === value, detail: `postings.count=${actual} (want ${value})`, classification: "code" };
    }
    case "droppedSourcesAtLeast": {
      const n = tagged?.droppedSources ?? 0;
      return { pass: n >= value, detail: `${n} dropped source(s) (min ${value})`, classification: "code" };
    }
    case "notAProfession": {
      // BOTH halves are required: validateAndTagProfile also returns null on
      // garbage/unparseable input, so `tagged === null` alone would let a
      // broken response masquerade as a correct refusal.
      const refused = parsed?.error === "not_a_profession";
      return {
        pass: refused && tagged === null,
        detail: refused ? "model refused with not_a_profession" : `parsed.error=${parsed?.error ?? "(none)"}`,
        classification: "code",
      };
    }
    case "hasGermanI18n": {
      const ok = !!(profile?.nameDe && profile?.descDe && profile?.skills?.some((s) => s.nameDe));
      return {
        pass: ok,
        detail: ok ? "nameDe + descDe + >=1 skill nameDe present" : "missing German i18n fields",
        classification: "code",
      };
    }
    case "routeWouldPersist": {
      // The persist gate in api/professions-lookup.js (~293): no tagged
      // profile, zero skills, or an empty desc => the route 502s instead of
      // inserting a row.
      const ok = !!tagged && (profile?.skills?.length ?? 0) > 0 && !!profile?.desc;
      return {
        pass: ok,
        detail: ok
          ? "would persist"
          : `would 502 (tagged=${!!tagged}, skills=${profile?.skills?.length ?? 0}, desc=${!!profile?.desc})`,
        classification: "code",
      };
    }
    case "evidenceDigest": {
      const actual = {
        escoSkills: evidence?.escoSkills?.size ?? 0,
        escoUris: evidence?.escoUris?.size ?? 0,
        sources: evidence?.sources?.length ?? 0,
        postingCountKeys: evidence?.postingCounts?.size ?? 0,
        postingTextMinLen: (evidence?.postingText || "").length,
      };
      const failed = Object.entries(value || {}).filter(([k, want]) => !(actual[k] >= want));
      return {
        pass: failed.length === 0,
        detail: `evidence ${JSON.stringify(actual)}${failed.length ? ` — below: ${failed.map(([k]) => k).join(", ")}` : ""}`,
        classification: "code",
      };
    }
    case "maxToolCalls": {
      const n = (toolTrace || []).length;
      return { pass: n <= value, detail: `${n} tool call(s) (max ${value})`, classification: "code" };
    }
    case "minSkills": {
      const n = profile?.skills?.length ?? 0;
      return { pass: n >= value, detail: `${n} skill(s) (min ${value})`, classification: "model" };
    }
    case "maxSkills": {
      const n = profile?.skills?.length ?? 0;
      return { pass: n <= value, detail: `${n} skill(s) (max ${value})`, classification: "model" };
    }
    case "mustIncludeSkill": {
      const want = String(value || "").toLowerCase();
      const hit = (profile?.skills || []).some((s) =>
        String(s.name || "")
          .toLowerCase()
          .includes(want)
      );
      return {
        pass: hit,
        detail: hit ? `skill matching "${value}" present` : `no skill matching "${value}"`,
        classification: "model",
      };
    }
    case "mustNotIncludeSkill": {
      const want = String(value || "").toLowerCase();
      const hit = (profile?.skills || []).some((s) =>
        String(s.name || "")
          .toLowerCase()
          .includes(want)
      );
      return {
        pass: !hit,
        detail: hit ? `forbidden skill matching "${value}" present` : `no skill matching "${value}"`,
        classification: "model",
      };
    }
    case "maxHops": {
      if (hops === undefined) {
        return { pass: true, skipped: true, classification: "model", detail: "no hops in replay mode" };
      }
      return { pass: hops <= value, detail: `${hops} hop(s) (max ${value})`, classification: "model" };
    }
    default:
      return { pass: false, detail: `unknown expectation type "${type}"`, classification: "code" };
  }
}

// ── Grading a single case ───────────────────────────────────────────────────
// The tagger call in runCase IS the production grader
// (professionAgent.js's validateAndTagProfile) — never a reimplementation.

export function scoreCase(
  kase,
  {
    parsed,
    tagged,
    evidence,
    toolTrace,
    hops,
    attempts,
    durationMs,
    mode,
    fixtureMisses,
    inconclusive,
    inconclusiveReason,
  }
) {
  const expectations =
    mode === "live" && Array.isArray(kase.liveExpectations) ? kase.liveExpectations : kase.expectations || [];
  const expectationResults = expectations.map((exp) => ({
    type: exp.type,
    value: exp.value,
    ...checkExpectation(exp, { profile: tagged?.profile, tagged, parsed, evidence, toolTrace, hops, mode }),
  }));
  if ((fixtureMisses || []).length > 0) {
    expectationResults.push({
      type: "fixtureCoverage",
      pass: false,
      detail: `${fixtureMisses.length} outbound public-source call(s) had no recorded fixture`,
      classification: "code",
    });
  }
  const expectationsPass = expectationResults.every((r) => r.skipped || r.pass);

  // A `notAProfession` case is a deliberate trap: the CORRECT outcome is
  // tagged === null (the model refused), so overallPass must not additionally
  // require a tagged profile for it. Every other case still requires one.
  const expectsNotAProfession = expectations.some((e) => e.type === "notAProfession");
  const overallPass = !inconclusive && expectationsPass && (tagged !== null || expectsNotAProfession);

  // Digest only — dumping the full skills array would blow up report size for
  // no diagnostic gain (ESCO occupations routinely list 60+ skills).
  const profileDigest = tagged?.profile
    ? {
        source: tagged.profile.source,
        skillCount: tagged.profile.skills.length,
        provenanceHistogram: {
          taxonomy: countProvenance(tagged.profile.skills, "taxonomy"),
          postings: countProvenance(tagged.profile.skills, "postings"),
          ai_estimate: countProvenance(tagged.profile.skills, "ai_estimate"),
        },
        escoUri: tagged.profile.escoUri,
        postingsCount: tagged.profile.postings?.count ?? null,
        droppedSources: tagged.droppedSources,
        demotions: tagged.demotions,
      }
    : null;

  return {
    id: kase.id,
    description: kase.description,
    mode,
    attempts,
    durationMs,
    hops: hops ?? null,
    fixtureMisses: fixtureMisses || [],
    inconclusive: !!inconclusive,
    inconclusiveReason: inconclusiveReason || null,
    profileDigest,
    expectationResults,
    expectationsPass,
    overallPass,
    knownFailing: !!kase.knownFailing,
    knownFailingReason: kase.knownFailingReason || null,
  };
}

// ── Aggregate report ────────────────────────────────────────────────────────

function round1(n) {
  return Math.round(n * 10) / 10;
}

export function buildAggregateReport(caseReports) {
  const total = caseReports.length;
  const pct = (n) => (total > 0 ? round1((n / total) * 100) : 0);

  const passed = caseReports.filter((r) => r.overallPass).length;
  const knownFailingCount = caseReports.filter((r) => r.knownFailing).length;
  const knownFailingStillFailing = caseReports.filter((r) => r.knownFailing && !r.overallPass).length;
  const inconclusiveCount = caseReports.filter((r) => r.inconclusive).length;
  // An inconclusive case never reached the model, so it cannot establish
  // reliability and must fail the gate. Track it separately as availability.
  const gatePassCount = caseReports.filter((r) => !r.knownFailing && r.overallPass).length;
  const unexpectedFailures = caseReports.filter((r) => !r.knownFailing && !r.overallPass).length;

  const byType = {};
  const byClass = { code: { total: 0, passed: 0 }, model: { total: 0, passed: 0 } };
  let skippedExpectations = 0;
  for (const r of caseReports) {
    for (const e of r.expectationResults) {
      if (e.skipped) {
        skippedExpectations++;
        continue;
      }
      byType[e.type] ??= { total: 0, passed: 0 };
      byType[e.type].total++;
      if (e.pass) byType[e.type].passed++;
      const bucket = byClass[e.classification];
      if (bucket) {
        bucket.total++;
        if (e.pass) bucket.passed++;
      }
    }
  }
  const rate = ({ total: t, passed: p }) => (t > 0 ? round1((p / t) * 100) : 0);
  const expectationPassRateByType = Object.fromEntries(Object.entries(byType).map(([type, b]) => [type, rate(b)]));

  const durations = caseReports.map((r) => r.durationMs || 0);

  return {
    totalCases: total,
    overallPassCount: passed,
    overallPassRate: pct(passed),
    expectationPassRateByType,
    codeGradedPassRate: rate(byClass.code),
    modelGradedPassRate: rate(byClass.model),
    skippedExpectations,
    fixtureMissCount: caseReports.reduce((n, r) => n + (r.fixtureMisses?.length || 0), 0),
    inconclusiveCount,
    knownFailingCount,
    knownFailingStillFailing,
    gatePassCount,
    unexpectedFailures,
    totalDurationMs: round1(durations.reduce((a, b) => a + b, 0)),
    slowestCaseMs: round1(durations.length ? Math.max(...durations) : 0),
    // Only explicitly known-failing fixtures are exempt. Their passes are
    // excluded too, so they cannot mask a normal-case failure.
    passGateThreshold: total - knownFailingCount,
  };
}

// ── Meta + baseline diff ────────────────────────────────────────────────────

function gitMeta() {
  let sha = null;
  let dirty = null;
  try {
    sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO_ROOT }).toString().trim();
  } catch {
    sha = null;
  }
  try {
    dirty = execFileSync("git", ["status", "--porcelain"], { cwd: REPO_ROOT }).toString().trim().length > 0;
  } catch {
    dirty = null;
  }
  return { gitSha: sha, gitDirty: dirty };
}

export function diffAgainstBaseline(current, baseline) {
  const cur = new Map((current?.cases || []).map((c) => [c.id, c]));
  const base = new Map((baseline?.cases || []).map((c) => [c.id, c]));
  const newlyFailing = [];
  const newlyPassing = [];
  const changedSourceTag = [];
  const newCases = [];
  const missingCases = [];

  for (const [id, c] of cur) {
    const b = base.get(id);
    if (!b) {
      newCases.push(id);
      continue;
    }
    if (b.overallPass && !c.overallPass) newlyFailing.push(id);
    if (!b.overallPass && c.overallPass) newlyPassing.push(id);
    if (b.profileDigest && c.profileDigest && b.profileDigest.source !== c.profileDigest.source) {
      changedSourceTag.push({ id, from: b.profileDigest.source, to: c.profileDigest.source });
    }
  }
  for (const id of base.keys()) if (!cur.has(id)) missingCases.push(id);

  return { newlyFailing, newlyPassing, changedSourceTag, missingCases, newCases };
}

export function fingerprintCase(kase) {
  const { _file, ...persistedCase } = kase;
  return createHash("sha256").update(JSON.stringify(persistedCase)).digest("hex");
}

export function isCompatibleBaseline(report, { mode, caseIds, caseFingerprints }) {
  if (report?.meta?.mode !== mode || !Array.isArray(report?.cases)) return false;
  const expected = [...caseIds].sort();
  const actual = report.cases.map((kase) => kase.id).sort();
  if (expected.length !== actual.length || !expected.every((id, index) => id === actual[index])) return false;
  return expected.every((id) => report.meta?.caseFingerprints?.[id] === caseFingerprints?.[id]);
}

function findLatestReport({ mode, caseIds, caseFingerprints, dir = REPORTS_DIR }) {
  let files;
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch {
    return null;
  }
  files.sort().reverse();
  for (const file of files) {
    const candidate = path.join(dir, file);
    try {
      const report = JSON.parse(readFileSync(candidate, "utf8"));
      if (isCompatibleBaseline(report, { mode, caseIds, caseFingerprints })) return candidate;
    } catch {}
  }
  return null;
}

// ── Reporting / printing ────────────────────────────────────────────────────

function printSummaryTable(caseReports) {
  const rows = caseReports.map((r) => ({
    id: r.id,
    mode: r.mode,
    attempts: r.attempts,
    ms: Math.round(r.durationMs || 0),
    hops: r.hops ?? "-",
    expectations: r.expectationsPass ? "PASS" : "FAIL",
    overall: r.inconclusive ? "INCONCLUSIVE" : r.overallPass ? "PASS" : r.knownFailing ? "FAIL (known)" : "FAIL",
    failedChecks:
      r.expectationResults
        .filter((e) => !e.skipped && !e.pass)
        .map((e) => e.type)
        .join(",") || "-",
  }));
  console.table(rows);
}

function printAggregate(aggregate, baselineDiff, baselineFile) {
  console.log("\n── Aggregate ──────────────────────────────────────────────");
  console.log(`Cases:                        ${aggregate.totalCases}`);
  console.log(
    `Overall pass rate:            ${aggregate.overallPassCount}/${aggregate.totalCases} (${aggregate.overallPassRate}%)`
  );
  console.log(`Code-graded pass rate:        ${aggregate.codeGradedPassRate}%`);
  console.log(`Model-graded pass rate:       ${aggregate.modelGradedPassRate}%`);
  console.log(`Skipped expectations:         ${aggregate.skippedExpectations}`);
  console.log(`Fixture misses:               ${aggregate.fixtureMissCount}`);
  console.log(`Inconclusive (gate failures): ${aggregate.inconclusiveCount}`);
  console.log(
    `Known-failing (exempted):     ${aggregate.knownFailingCount} case(s), ${aggregate.knownFailingStillFailing} still failing as expected`
  );
  console.log(`Unexpected failures:          ${aggregate.unexpectedFailures} (gate fails if > 0)`);
  console.log(`Total duration:               ${aggregate.totalDurationMs} ms (slowest ${aggregate.slowestCaseMs} ms)`);
  console.log("Expectation pass rate by type:");
  for (const [type, r] of Object.entries(aggregate.expectationPassRateByType)) {
    console.log(`  - ${type}: ${r}%`);
  }
  if (baselineDiff) {
    console.log(`\nBaseline (${path.relative(REPO_ROOT, baselineFile)}):`);
    console.log(`  newly failing:  ${baselineDiff.newlyFailing.join(", ") || "(none)"}`);
    console.log(`  newly passing:  ${baselineDiff.newlyPassing.join(", ") || "(none)"}`);
    console.log(
      `  source changed: ${baselineDiff.changedSourceTag.map((c) => `${c.id} ${c.from}->${c.to}`).join(", ") || "(none)"}`
    );
    console.log(`  new cases:      ${baselineDiff.newCases.join(", ") || "(none)"}`);
    console.log(`  missing cases:  ${baselineDiff.missingCases.join(", ") || "(none)"}`);
  } else {
    console.log("\nBaseline: none (first run)");
  }
}

function writeReport(caseReports, aggregate, meta, baselineDiff, baselineFile) {
  mkdirSync(REPORTS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(REPORTS_DIR, `${stamp}.json`);
  const report = {
    meta,
    aggregate,
    baselineFile: baselineFile ? path.relative(REPO_ROOT, baselineFile) : null,
    baselineDiff: baselineDiff || null,
    cases: caseReports,
  };
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  return file;
}

// ── Record-mode persistence ────────────────────────────────────────────────

async function persistRecordedCase(kase, recorded, { text, toolTrace, allowOverwrite }) {
  const fixtures = { ...(kase.fixtures || {}) };
  for (const [key, entry] of recorded) {
    const value = await entry;
    if (fixtures[key] && !allowOverwrite) continue;
    fixtures[key] = value;
  }
  const next = { ...kase };
  delete next._file;
  next.fixtures = fixtures;
  if (toolTrace) next.toolCalls = toolTrace.map((t) => ({ name: t.name, input: t.input }));
  if (text) next.cachedResponse = text;
  writeFileSync(kase._file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return kase._file;
}

function makeRecorder(recorded) {
  return (key, res) => {
    recorded.set(
      key,
      (async () => {
        const status = res.status;
        const rawBody = await res.text();
        try {
          return { status, body: JSON.parse(rawBody) };
        } catch {
          return { status, rawBody };
        }
      })()
    );
  };
}

// ── Main ────────────────────────────────────────────────────────────────────

function argValue(flag) {
  const hit = process.argv.find((a) => a === flag || a.startsWith(`${flag}=`));
  if (!hit) return null;
  if (hit.includes("=")) return hit.slice(hit.indexOf("=") + 1);
  return process.argv[process.argv.indexOf(hit) + 1] ?? null;
}

async function main() {
  const record = process.env.EVAL_RECORD === "1";
  const live = process.env.EVAL_LIVE === "1";
  const mode = record ? "record" : live ? "live" : "replay";

  if ((record || live) && !process.env.GEMINI_API_KEY) {
    console.error(`EVAL_${record ? "RECORD" : "LIVE"}=1 requires GEMINI_API_KEY to be set.`);
    process.exit(1);
  }
  if (record) {
    let dirtyGolden = "";
    try {
      dirtyGolden = execFileSync("git", ["status", "--porcelain", "eval/golden-professions"], { cwd: REPO_ROOT })
        .toString()
        .trim();
    } catch {
      dirtyGolden = "";
    }
    if (dirtyGolden) {
      console.error(
        "EVAL_RECORD=1 refuses to run with uncommitted changes in eval/golden-professions/ " +
          "(recording rewrites those files in place). Commit or stash first:\n" +
          dirtyGolden
      );
      process.exit(1);
    }
  }

  const only = argValue("--only");
  let cases = loadGoldenCases();
  if (cases.length === 0) {
    console.error(`No golden cases found in ${GOLDEN_DIR}`);
    process.exit(1);
  }
  if (only) {
    cases = cases.filter((c) => c.id === only);
    if (cases.length === 0) {
      console.error(`No golden case matches --only=${only}`);
      process.exit(1);
    }
  }

  console.log(`Running ${cases.length} golden case(s) in ${mode.toUpperCase()} mode...\n`);

  const caseReports = [];
  for (const kase of cases) {
    const recorded = mode === "record" ? new Map() : null;
    const { report, text, toolTrace } = await runCase(kase, {
      mode,
      onRecord: recorded ? makeRecorder(recorded) : undefined,
    });
    caseReports.push(report);
    if (mode === "record" && report.overallPass) {
      const file = await persistRecordedCase(kase, recorded, { text, toolTrace, allowOverwrite: !!only });
      console.log(`[${kase.id}] recorded fixtures written to ${path.relative(REPO_ROOT, file)}`);
    } else if (mode === "record") {
      console.warn(`[${kase.id}] case did not pass — fixtures NOT persisted`);
    }
  }

  // Baseline must be resolved from PRE-EXISTING reports, before this run's
  // report is written (filenames are ISO timestamps, so lexicographic sort
  // gives the newest).
  const baselineOverride = argValue("--baseline");
  const caseIds = cases.map((kase) => kase.id);
  const caseFingerprints = Object.fromEntries(cases.map((kase) => [kase.id, fingerprintCase(kase)]));
  let baselineFile = baselineOverride || findLatestReport({ mode, caseIds, caseFingerprints });
  let baseline = null;
  if (baselineFile) {
    try {
      baseline = JSON.parse(readFileSync(baselineFile, "utf8"));
    } catch {
      baseline = null;
    }
  }
  if (baseline && !isCompatibleBaseline(baseline, { mode, caseIds, caseFingerprints })) {
    console.warn(`Ignoring incompatible baseline: ${baselineFile}`);
    baseline = null;
    baselineFile = null;
  }

  const aggregate = buildAggregateReport(caseReports);
  const baselineDiff = baseline ? diffAgainstBaseline({ cases: caseReports }, baseline) : null;

  printSummaryTable(caseReports);
  printAggregate(aggregate, baselineDiff, baselineFile);

  const reportFile = writeReport(
    caseReports,
    aggregate,
    { mode, ranAt: new Date().toISOString(), caseFingerprints, ...gitMeta() },
    baselineDiff,
    baseline ? baselineFile : null
  );
  console.log(`\nReport written to ${path.relative(REPO_ROOT, reportFile)}`);

  if (aggregate.gatePassCount < aggregate.passGateThreshold) {
    console.error(
      `\nEVAL GATE FAILED: ${aggregate.unexpectedFailures} case(s) failed that are not marked knownFailing.`
    );
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
