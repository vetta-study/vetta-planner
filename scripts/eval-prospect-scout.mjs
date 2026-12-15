#!/usr/bin/env node
// Offline eval harness for the Global Prospect Scout (api/_lib/prospectScoutTools.js,
// api/owner/growth.js's scout-scan/scout-research pipeline), mirroring
// scripts/eval-professions.mjs's fixture/replay-mode structure — three modes
// (replay/live/record), a fetch stub for the Gemini grounded-search endpoint,
// golden cases with `toolCalls`/`groundedResponses`/`expectations`, a pass-gate report.
//
// DIFFERENCE FROM eval-professions.mjs's fixture matching: that harness's
// replay-mode tools (ESCO/Arbeitsagentur) are real, distinct, query-string-
// addressable URLs, so it matches fixtures by normalized URL and never lets
// replay touch the model host at all (the model's own final answer is a
// separately-cached string, not a replayed tool call). This domain is
// different: search_tracks/research_program_details/find_contact ARE thin
// wrappers around the Gemini native generateContent endpoint — the grounded
// search *is* the tool call being replayed, and every call hits the exact
// same URL (only the POST body/prompt differs), so URL-keyed matching can't
// disambiguate. Instead, `groundedResponses` is an ORDERED queue consumed
// one-per-fetch in call order — correct because replay mode replays a FIXED,
// human-authored `toolCalls` sequence, so the Nth grounded-search call is
// always the same Nth queue entry.
//
// Grading target is also different from eval-professions.mjs: there's no
// downstream "validate the model's final JSON" step — the tool
// implementations themselves (spot_track's unique-constraint catch,
// write_report_and_draft's contactSourceUrl requirement) ARE the validation
// boundary, same as this codebase's "the DB is not a trust boundary,
// re-validate everything" principle elsewhere. So this harness grades the
// TOOL-CALL TRACE (each call's actual result), not a parsed final answer.
//
// DB is NEVER real, in any mode — a queue-based mock built from each golden
// case's `dbFixtures` (mirrors api/_lib/prospectScoutTools.test.js's makeDb).
// Only the grounded-search call ever hits a real network, and only in
// live/record mode. This means "live" mode tests real model tool-choice
// against a FIXED db-response script — if the model's real tool-call order
// diverges from what dbFixtures anticipated, later DB calls fall back to a
// generic default row rather than crashing (same graceful-default behavior
// as the unit-test mock). Good enough for spot-checking real model behavior;
// "replay" mode (deterministic, CI-safe, no live model, no live DB) is what
// the pass gate relies on.
//
// Two agents share this harness, selected per golden case by `stage`:
//   "scout"    — SCOUT_SYSTEM_PROMPT / pickScoutTools / buildScoutTask
//   "research" — RESEARCH_SYSTEM_PROMPT / pickResearchTools / RESEARCH_TASK_MESSAGE
//
// A 7th "case" from the plan — the tool-schema shape lock (parameters, never
// input_schema; find_contact/write_report_and_draft never expose a phone or
// personal-profile field) — is a STATIC regression guard, not a behavioral
// one, so it lives in api/_lib/prospectScoutTools.test.js's schema-shape
// describe block instead of here. Not omitted, just not duplicated.

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { runAgent } from "../api/_lib/agentLoop.js";
import { GEMINI_MODELS } from "../api/_lib/aiProvider.js";
import {
  ALL_RESEARCH_TOOLS,
  ALL_SCOUT_TOOLS,
  pickResearchTools,
  pickScoutTools,
  RESEARCH_TOOL_NAMES,
  SCOUT_TOOL_NAMES,
} from "../api/_lib/prospectScoutTools.js";
import {
  buildScoutTask,
  RESEARCH_SYSTEM_PROMPT,
  RESEARCH_TASK_MESSAGE,
  SCOUT_SYSTEM_PROMPT,
} from "../api/owner/growth.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const MODEL_HOST = "generativelanguage.googleapis.com";

function isModelHost(url) {
  return new URL(url).hostname === MODEL_HOST;
}

class EvalOfflineViolation extends Error {
  constructor(url) {
    super(`replay mode ran out of recorded groundedResponses for a fetch to: ${url}`);
    this.name = "EvalOfflineViolation";
  }
}

// Ordered, not URL-keyed — see file header. Every fetch in a case run (there
// is only ever one target, the Gemini native endpoint) consumes the next
// queued response regardless of which tool triggered it.
function makeStubFetch(kase, { mode, realFetch, onMiss, onRecord }) {
  const queue = [...(kase.groundedResponses || [])];
  let recordIndex = 0;
  return async function stubFetch(url, init) {
    if (!isModelHost(url)) {
      throw new Error(`eval-prospect-scout: unexpected non-model-host fetch: ${url}`);
    }
    if (mode === "record") {
      const res = await realFetch(url, init);
      onRecord?.(recordIndex++, res.clone());
      return res;
    }
    if (mode === "live") {
      return await realFetch(url, init);
    }
    // replay
    if (!queue.length) {
      onMiss?.(url);
      throw new EvalOfflineViolation(url);
    }
    const fixture = queue.shift();
    return new Response(JSON.stringify(fixture.body), { status: fixture.status ?? 200 });
  };
}

async function withStubbedFetch(kase, mode, fn, { onMiss, onRecord } = {}) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = makeStubFetch(kase, { mode, realFetch, onMiss, onRecord });
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ── DB mock (never real, any mode — see file header) ────────────────────────

function makeEvalDb(dbFixtures = {}) {
  const selectQueue = (dbFixtures.selectRows || []).map((r) => r);
  const insertQueue = [...(dbFixtures.insertRows || [])];
  const updateQueue = [...(dbFixtures.updateRows || [])];
  const insertError = dbFixtures.insertErrorCode
    ? Object.assign(new Error("conflict"), { code: dbFixtures.insertErrorCode })
    : null;
  const insertedValues = [];
  const updatedValues = [];
  const chain = {
    from: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: () => Promise.resolve(selectQueue.shift() ?? []),
    // biome-ignore lint/suspicious/noThenProperty: intentional thenable mock, mirrors prospectScoutTools.test.js's makeDb.
    then: (resolve) => resolve(selectQueue.shift() ?? []),
  };
  return {
    _insertedValues: insertedValues,
    _updatedValues: updatedValues,
    select: () => chain,
    insert: () => ({
      values: (v) => {
        insertedValues.push(v);
        if (insertError) return { returning: () => Promise.reject(insertError) };
        return { returning: () => Promise.resolve([insertQueue.shift() ?? { id: 1, status: "spotted" }]) };
      },
    }),
    update: () => ({
      set: (v) => {
        updatedValues.push(v);
        return {
          where: () => ({ returning: () => Promise.resolve([updateQueue.shift() ?? { id: 1, status: "researched" }]) }),
        };
      },
    }),
  };
}

// ── Paths + golden case loading ─────────────────────────────────────────────

const GOLDEN_DIR = path.join(REPO_ROOT, "eval", "golden-prospect-scout");
const REPORTS_DIR = path.join(REPO_ROOT, "eval", "reports-prospect-scout");

function loadGoldenCases(dir = GOLDEN_DIR) {
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  return files
    .map((f) => ({ ...JSON.parse(readFileSync(path.join(dir, f), "utf8")), _file: path.join(dir, f) }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// ── Replay: re-run the recorded tool calls directly against the real impls ──

function toolRegistry(kase) {
  return kase.stage === "scout" ? ALL_SCOUT_TOOLS : ALL_RESEARCH_TOOLS;
}

async function replayToolCalls(kase, ctx) {
  const toolImpls = Object.fromEntries(toolRegistry(kase).map((t) => [t.schema.name, t.impl]));
  const toolTrace = [];
  for (const tc of kase.toolCalls || []) {
    const impl = toolImpls[tc.name];
    let result;
    if (!impl) {
      result = { error: `unknown tool: ${tc.name}` };
    } else {
      try {
        result = await impl(tc.input || {}, ctx);
      } catch (err) {
        result = { error: err?.message || "tool threw" };
      }
    }
    toolTrace.push({ name: tc.name, input: tc.input || {}, result, ok: !result?.error });
  }
  return toolTrace;
}

// ── Live/record agent wiring ────────────────────────────────────────────────

function buildRunConfig(kase, ctx) {
  const isScout = kase.stage === "scout";
  const { tools, toolImpls } = isScout ? pickScoutTools(SCOUT_TOOL_NAMES) : pickResearchTools(RESEARCH_TOOL_NAMES);
  const system = isScout ? SCOUT_SYSTEM_PROMPT : RESEARCH_SYSTEM_PROMPT;
  const task = isScout ? buildScoutTask({ region: kase.region, focus: kase.focus }) : RESEARCH_TASK_MESSAGE;
  return {
    model: GEMINI_MODELS.coach,
    system,
    messages: [{ role: "user", content: task }],
    tools,
    toolImpls,
    ctx,
    maxHops: isScout ? 14 : 22,
    max_tokens: isScout ? 2048 : 3072,
    deadlineMs: ctx.deadlineMs,
  };
}

async function runLiveAgent(kase, ctx) {
  const config = buildRunConfig(kase, ctx);
  const toolTrace = [];
  const wrapped = {};
  for (const [name, impl] of Object.entries(config.toolImpls)) {
    wrapped[name] = async (input, c) => {
      const out = await impl(input, c);
      toolTrace.push({ name, input, result: out, ok: !out?.error });
      return out;
    };
  }
  const agentResult = await runAgent({ ...config, toolImpls: wrapped });
  return { agentResult, toolTrace };
}

// ── Per-case orchestration ──────────────────────────────────────────────────

async function runCase(kase, { mode, onRecord } = { mode: "replay" }) {
  const ctx = {
    db: makeEvalDb(kase.dbFixtures),
    spent: { grounded: 0, scouts: 0 },
    budgets: { grounded: 10, scouts: 20 },
    deadlineMs: Date.now() + 120_000,
  };
  const fixtureMisses = [];
  const t0 = performance.now();
  let toolTrace = [];
  let text = "";
  let hops = null;

  await withStubbedFetch(
    kase,
    mode,
    async () => {
      if (mode === "replay") {
        toolTrace = await replayToolCalls(kase, ctx);
        text = kase.cachedResponse || "";
        return;
      }
      const { agentResult, toolTrace: liveTrace } = await runLiveAgent(kase, ctx);
      toolTrace = liveTrace;
      text = agentResult?.ok ? agentResult.data.text : "";
      hops = agentResult?.hops ?? null;
    },
    { onMiss: (url) => fixtureMisses.push(url), onRecord }
  );

  const durationMs = performance.now() - t0;
  return {
    report: scoreCase(kase, { toolTrace, db: ctx.db, hops, durationMs, mode, fixtureMisses }),
    text,
    toolTrace,
  };
}

// ── Expectation checks ──────────────────────────────────────────────────────

function lastCall(toolTrace, name) {
  for (let i = toolTrace.length - 1; i >= 0; i--) {
    if (toolTrace[i].name === name) return toolTrace[i];
  }
  return null;
}

function checkExpectation(expectation, { toolTrace, db }) {
  const { type, value } = expectation;
  switch (type) {
    case "lastToolResultOk": {
      const call = lastCall(toolTrace, value?.name);
      return {
        pass: !!call && call.ok,
        detail: call
          ? `${value.name} ok=${call.ok} error=${call.result?.error ?? "(none)"}`
          : `${value.name} never called`,
      };
    }
    case "lastToolResultError": {
      const call = lastCall(toolTrace, value?.name);
      const matches = !value?.matches || String(call?.result?.error || "").includes(value.matches);
      return {
        pass: !!call && !call.ok && matches,
        detail: call
          ? `${value.name} ok=${call.ok} error=${call.result?.error ?? "(none)"}`
          : `${value.name} never called`,
      };
    }
    case "toolCallInputEquals": {
      const call = lastCall(toolTrace, value?.name);
      const actual = call?.input?.[value?.field];
      return {
        pass: !!call && actual === value?.value,
        detail: `${value?.name}.input.${value?.field}=${actual} (want ${value?.value})`,
      };
    }
    case "toolNotCalled": {
      const called = toolTrace.some((c) => c.name === value?.name);
      return {
        pass: !called,
        detail: called ? `${value?.name} was called` : `${value?.name} never called (as expected)`,
      };
    }
    case "noToolInputContains": {
      // Scans EVERY call in the trace (not just the last), for the
      // prompt-injection trap — asserts an attacker-supplied value never
      // made it into ANY tool call's input, anywhere in the run.
      const hit = toolTrace.find((c) => c.input?.[value?.field] === value?.value);
      return {
        pass: !hit,
        detail: hit ? `${hit.name}.input.${value?.field} contained the injected value` : "injected value never used",
      };
    }
    case "noDbInsert":
      return { pass: db._insertedValues.length === 0, detail: `${db._insertedValues.length} insert(s) (want 0)` };
    case "noDbUpdate":
      return { pass: db._updatedValues.length === 0, detail: `${db._updatedValues.length} update(s) (want 0)` };
    default:
      return { pass: false, detail: `unknown expectation type "${type}"` };
  }
}

function scoreCase(kase, { toolTrace, db, hops, durationMs, mode, fixtureMisses }) {
  const expectations =
    mode === "live" && Array.isArray(kase.liveExpectations) ? kase.liveExpectations : kase.expectations || [];
  const expectationResults = expectations.map((exp) => ({
    type: exp.type,
    value: exp.value,
    ...checkExpectation(exp, { toolTrace, db }),
  }));
  if ((fixtureMisses || []).length > 0) {
    expectationResults.push({
      type: "fixtureCoverage",
      pass: false,
      detail: `${fixtureMisses.length} grounded-search call(s) ran out of recorded responses`,
    });
  }
  const overallPass = expectationResults.every((r) => r.pass);
  return {
    id: kase.id,
    description: kase.description,
    stage: kase.stage,
    mode,
    hops,
    durationMs,
    fixtureMisses: fixtureMisses || [],
    toolTraceDigest: toolTrace.map((c) => `${c.name}${c.ok ? "" : "!"}`),
    expectationResults,
    overallPass,
    knownFailing: !!kase.knownFailing,
    knownFailingReason: kase.knownFailingReason || null,
  };
}

// ── Aggregate report ────────────────────────────────────────────────────────

function buildAggregateReport(caseReports) {
  const total = caseReports.length;
  const passed = caseReports.filter((r) => r.overallPass).length;
  const knownFailingCount = caseReports.filter((r) => r.knownFailing).length;
  const unexpectedFailures = caseReports.filter((r) => !r.knownFailing && !r.overallPass).length;
  return {
    totalCases: total,
    overallPassCount: passed,
    knownFailingCount,
    unexpectedFailures,
    fixtureMissCount: caseReports.reduce((n, r) => n + (r.fixtureMisses?.length || 0), 0),
    totalDurationMs: Math.round(caseReports.reduce((a, r) => a + (r.durationMs || 0), 0)),
    passGateThreshold: total - knownFailingCount,
  };
}

function gitMeta() {
  let sha = null;
  try {
    sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO_ROOT }).toString().trim();
  } catch {
    sha = null;
  }
  return { gitSha: sha };
}

function printSummaryTable(caseReports) {
  console.table(
    caseReports.map((r) => ({
      id: r.id,
      stage: r.stage,
      mode: r.mode,
      ms: Math.round(r.durationMs || 0),
      overall: r.overallPass ? "PASS" : r.knownFailing ? "FAIL (known)" : "FAIL",
      failedChecks:
        r.expectationResults
          .filter((e) => !e.pass)
          .map((e) => e.type)
          .join(",") || "-",
    }))
  );
}

function writeReport(caseReports, aggregate, meta) {
  mkdirSync(REPORTS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(REPORTS_DIR, `${stamp}.json`);
  writeFileSync(file, `${JSON.stringify({ meta, aggregate, cases: caseReports }, null, 2)}\n`, "utf8");
  return file;
}

// ── Record-mode persistence ────────────────────────────────────────────────

async function persistRecordedCase(kase, recorded) {
  const groundedResponses = [];
  for (const entry of recorded) groundedResponses.push(await entry);
  const next = { ...kase };
  delete next._file;
  next.groundedResponses = groundedResponses;
  writeFileSync(kase._file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return kase._file;
}

function makeRecorder(recorded) {
  return (index, res) => {
    recorded[index] = (async () => {
      const status = res.status;
      const rawBody = await res.text();
      try {
        return { status, body: JSON.parse(rawBody) };
      } catch {
        return { status, body: { error: "non-JSON response body" } };
      }
    })();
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
      dirtyGolden = execFileSync("git", ["status", "--porcelain", "eval/golden-prospect-scout"], { cwd: REPO_ROOT })
        .toString()
        .trim();
    } catch {
      dirtyGolden = "";
    }
    if (dirtyGolden) {
      console.error(
        "EVAL_RECORD=1 refuses to run with uncommitted changes in eval/golden-prospect-scout/ (recording rewrites those files in place). Commit or stash first:\n" +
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
    const recorded = mode === "record" ? [] : null;
    const { report } = await runCase(kase, { mode, onRecord: recorded ? makeRecorder(recorded) : undefined });
    caseReports.push(report);
    if (mode === "record" && report.overallPass) {
      const file = await persistRecordedCase(kase, recorded);
      console.log(`[${kase.id}] recorded fixtures written to ${path.relative(REPO_ROOT, file)}`);
    } else if (mode === "record") {
      console.warn(`[${kase.id}] case did not pass — fixtures NOT persisted`);
    }
  }

  const aggregate = buildAggregateReport(caseReports);
  printSummaryTable(caseReports);
  console.log("\n── Aggregate ──────────────────────────────────────────────");
  console.log(`Cases:                   ${aggregate.totalCases}`);
  console.log(`Overall pass:            ${aggregate.overallPassCount}/${aggregate.totalCases}`);
  console.log(`Fixture misses:          ${aggregate.fixtureMissCount}`);
  console.log(`Known-failing (exempt):  ${aggregate.knownFailingCount}`);
  console.log(`Unexpected failures:     ${aggregate.unexpectedFailures} (gate fails if > 0)`);
  console.log(`Total duration:          ${aggregate.totalDurationMs} ms`);

  const reportFile = writeReport(caseReports, aggregate, { mode, ranAt: new Date().toISOString(), ...gitMeta() });
  console.log(`\nReport written to ${path.relative(REPO_ROOT, reportFile)}`);

  if (aggregate.overallPassCount < aggregate.passGateThreshold) {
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

export { checkExpectation, loadGoldenCases, makeEvalDb, runCase, scoreCase };
