#!/usr/bin/env node
// Offline eval harness for AI course-suggestion quality (improvement plan
// item 2.1, docs/../.claude/plans "check-how-the-ai-compressed-gizmo.md").
//
// For each golden case in eval/golden/*.json this script:
//   1. builds the EXACT production suggest prompt via assembleContext() +
//      buildSuggestionPrompt() (api/_lib/assembleContext.js) — the same code
//      path api/chat.js uses, so the harness measures what students actually see.
//   2. gets a model response for that prompt: either a live Gemini call
//      (EVAL_LIVE=1) or the golden case's committed `cachedResponse` text
//      (default — deterministic, no network, no API key required).
//   3. grades the raw response with the SAME verifySuggestions() grader
//      production uses (api/_lib/suggestionVerifier.js) — never a
//      reimplementation — plus each case's own property-based `expectations`.
//   4. prints a per-case + aggregate summary table and writes a JSON report
//      to eval/reports/<timestamp>.json.
//
// USAGE
//   Cached/CI mode (default — no network, no cost, deterministic):
//     npm run eval:suggestions
//     node scripts/eval-suggestions.mjs
//
//   Live mode (calls the real Gemini API — costs money, non-deterministic):
//     EVAL_LIVE=1 GEMINI_API_KEY=xxxxx node scripts/eval-suggestions.mjs
//
//   Borrowed electives ON for every case (src/lib/coursePool.js) — run it both
//   ways and diff the two reports to see whether the ~60 extra borrowed courses
//   crowd good suggestions out of the capped top-K:
//     node scripts/eval-suggestions.mjs
//     EVAL_BORROWED_ELECTIVES=1 node scripts/eval-suggestions.mjs
//
// ADDING A GOLDEN CASE
//   Drop a new eval/golden/<id>.json (see existing files for the shape:
//   plan/rulesConfig/allCourses/intent/promptOpts/track/profile plus a
//   hand-written `cachedResponse` JSON-text string and an `expectations`
//   array). Multi-semester cases additionally set `periodCount` (and
//   optionally `splitCourseCodes`); both default to production defaults
//   (4 / none) so every pre-existing case is unaffected. Run once with
//   EVAL_LIVE=1 to sanity-check it against the real model, then commit the
//   cached response for deterministic CI runs.
//
// EXPECTATION TYPES (see checkExpectation below)
//   verifierOk | verifierRejects | noUnknownCodes | noInvalidRemovals | maxEC | minEC |
//   mustIncludeCode | mustNotInclude | mustIncludeTag | maxAddedCourses |
//   minAddedCourses | prereqsRespected | reasoningLanguage | noInvalidMoves | mustNotMove |
//   requestedSwap

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildAndRunAgent, MODE_CONFIG, verifyAndRepairAgentSuggestions } from "../api/_lib/agentHandler.js";
import { GEMINI_MODELS, parseModelJson } from "../api/_lib/aiProvider.js";
import { logAiCallEvent } from "../api/_lib/aiRequestGuard.js";
import { validateSuggestionOutput } from "../api/_lib/aiSchemas.js";
import { buildRetrievalQueryText } from "../api/_lib/assembleContext.js";
import { scoreCoursesForContext } from "../api/_lib/courseRetrieval.js";
import { deriveEcTarget, normalizeItem, repairSuggestions, verifySuggestions } from "../api/_lib/suggestionVerifier.js";
import { isInRankingPool, poolOptionsFrom } from "../src/lib/coursePool.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const GOLDEN_DIR = path.join(REPO_ROOT, "eval", "golden");
const REPORTS_DIR = path.join(REPO_ROOT, "eval", "reports");

// Harness-only switch — see the comment at its use site in gradeCase.
const EVAL_BORROWED_ELECTIVES = process.env.EVAL_BORROWED_ELECTIVES === "1";

// ── Golden case loading ─────────────────────────────────────────────────────

export function loadGoldenCases(dir = GOLDEN_DIR) {
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  return files
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// Defensive against a malformed model response: a live run that returns
// `"courses": "AE1"` (a string rather than an array) must be scored as a
// schema-invalid case, not crash the whole harness partway through the suite.
function normalizeItems(items) {
  return Array.isArray(items) ? items.map(normalizeItem) : [];
}

function resolveCourse(allCourses, code) {
  return (allCourses || []).find((c) => c.code === code);
}

// ── Property-based expectation checks ───────────────────────────────────────
// Each check receives the RAW (pre-verify, pre-repair) parsed adds/removes —
// this measures prompt/model quality, not the deterministic safety net's
// ability to paper over a bad response.

// P1.4 — German AI reasoning: regex heuristic over the reasoning text + every
// add/remove `reason` field. Not a real language detector — a cheap,
// deterministic signal (umlauts/ß, or a handful of common German function
// words) good enough to catch "the model ignored the German-locale
// instruction and replied in English" in a golden-case eval, not to grade
// real free-form prose.
const GERMAN_MARKER_RE =
  /[äöüßÄÖÜ]|\b(und|der|die|das|für|mit|nicht|ist|werden|eine|einen|auf|von|im|zu|sich|kann|noch|wird)\b/i;

export function checkExpectation(
  expectation,
  { adds, removes, moves, verification, initialVerification, allCourses, plan, reasoning }
) {
  const { type, value } = expectation;
  switch (type) {
    case "reasoningLanguage": {
      const text = [reasoning || "", ...adds.map((a) => a.reason || ""), ...removes.map((r) => r.reason || "")]
        .join(" ")
        .trim();
      const isGerman = GERMAN_MARKER_RE.test(text);
      const wantGerman = value === "de";
      return {
        pass: wantGerman ? isGerman : !isGerman,
        detail: text
          ? `${isGerman ? "German" : "non-German"} markers in: "${text.slice(0, 120)}"`
          : "no reasoning/reason text to check",
      };
    }
    // Every other expectation reads the POST-REPAIR outcome, which is the right
    // default: it is what the student ends up seeing. But that makes them blind
    // to whether production accepted the suggestion AS GIVEN, because the
    // deterministic repair silently rescues a rejected one — and the repair is
    // itself offset-aware, so it re-places the course and the case passes at
    // offset 0 too. A case that exists to prove some input is threaded through
    // has to assert on the pre-repair verdict, or it passes either way.
    case "initialVerifierOk":
      return {
        pass: initialVerification?.ok === true,
        detail: initialVerification?.ok
          ? "accepted before repair"
          : "rejected before repair (repair may have rescued it)",
      };
    case "verifierOk":
      return { pass: verification.ok === true, detail: verification.ok ? "verifier ok" : "verifier rejected" };
    case "verifierRejects":
      // Inverse of verifierOk: the case asserts a KNOWN-bad suggestion is
      // caught by the verifier (e.g. an add outside the student's
      // track/profile — P0 eligibility gate). Passes iff verification.ok is
      // false. Optional `value` (array of codes) additionally requires those
      // codes to appear in verification.ineligibleCodes.
      return {
        pass:
          verification.ok === false &&
          (!Array.isArray(value) || value.every((c) => (verification.ineligibleCodes || []).includes(c))),
        detail: verification.ok
          ? "verifier accepted (expected rejection)"
          : `verifier rejected; ineligible: ${(verification.ineligibleCodes || []).join(", ") || "(none)"}`,
      };
    // The response-contract check, as opposed to verifierOk's plan-completeness
    // check. `ok` is false whenever the plan merely isn't finished yet, which
    // is the normal state on a fresh plan — asserting only `ok` is what let a
    // regression ship where every suggestion on an incomplete plan came back as
    // a 422 with the courses blanked. `suggestionOk` is what api/agent.js gates
    // the hard failure on, so it is what a golden case must pin.
    case "suggestionUsable":
      return {
        pass: verification.suggestionOk === true,
        detail: verification.suggestionOk
          ? "suggestion servable (no defective adds/removals)"
          : `suggestion defective; unknown: ${(verification.unknownCodes || []).join(", ") || "(none)"}, ineligible: ${(verification.ineligibleCodes || []).join(", ") || "(none)"}, new blocking: ${(verification.newBlockingFindings || []).map((f) => f.type).join(", ") || "(none)"}`,
      };
    case "noUnknownCodes":
      return {
        pass: verification.unknownCodes.length === 0,
        detail:
          verification.unknownCodes.length === 0
            ? "no unknown codes"
            : `unknown: ${verification.unknownCodes.join(", ")}`,
      };
    case "noInvalidRemovals":
      return {
        pass: verification.invalidRemovals.length === 0,
        detail:
          verification.invalidRemovals.length === 0
            ? "no invalid removals"
            : `invalid: ${verification.invalidRemovals.map((r) => `${r.code} (${r.reason})`).join(", ")}`,
      };
    // Moves were never graded at all: checkExpectation was not even passed the
    // move array, so a golden case could not assert anything about one. That
    // is why four multi-semester move defects (v0.23.0.0) shipped unseen.
    case "noInvalidMoves":
      return {
        pass: (verification.invalidMoves || []).length === 0,
        detail:
          (verification.invalidMoves || []).length === 0
            ? "no invalid moves"
            : `invalid: ${verification.invalidMoves.map((m) => `${m.code} (${m.reason})`).join(", ")}`,
      };
    // The package the student would actually see must not relocate these
    // codes — the assertion that catches a solver or repair layer emitting a
    // move the verifier rejects.
    case "mustNotMove": {
      const codes = Array.isArray(value) ? value : [value];
      const moved = (moves || []).map((m) => m.code).filter((code) => codes.includes(code));
      return {
        pass: moved.length === 0,
        detail: moved.length === 0 ? `not moved: ${codes.join(", ")}` : `moved: ${moved.join(", ")}`,
      };
    }
    // A student asked to replace a course the plan has (findRequestedSwaps,
    // PR #150): the answer must remove it AND name its replacement in
    // "swapFor", and that replacement must be one of the adds. A bare removal
    // or a swapFor pointing at nothing is not a swap the Swap button can apply.
    case "requestedSwap": {
      const removal = removes.find((r) => r.code === value);
      const pairedAdd = removal?.swapFor ? adds.find((a) => a.code === removal.swapFor) : null;
      return {
        pass: !!pairedAdd,
        detail: !removal
          ? `${value} not removed (removes: ${removes.map((r) => r.code).join(", ") || "(none)"})`
          : pairedAdd
            ? `${value} swapped for ${pairedAdd.code}`
            : `${value} removed but swapFor "${removal.swapFor || ""}" names no add (adds: ${adds.map((a) => a.code).join(", ") || "(none)"})`,
      };
    }
    case "maxEC":
      return {
        pass: verification.band.sum <= value,
        detail: `simulated total ${verification.band.sum} EC (max ${value})`,
      };
    case "minEC":
      return {
        pass: verification.band.sum >= value,
        detail: `simulated total ${verification.band.sum} EC (min ${value})`,
      };
    case "mustIncludeCode":
      return {
        pass: adds.some((a) => a.code === value),
        detail: `adds: ${adds.map((a) => a.code).join(", ") || "(none)"}`,
      };
    case "mustNotInclude": {
      const forbidden = new Set(value || []);
      const hit = adds.filter((a) => forbidden.has(a.code)).map((a) => a.code);
      return {
        pass: hit.length === 0,
        detail: hit.length === 0 ? "none of the forbidden codes added" : `added forbidden: ${hit.join(", ")}`,
      };
    }
    case "mustIncludeTag": {
      const hit = adds.some((a) => {
        const c = resolveCourse(allCourses, a.code);
        if (!c) return false;
        return (c.tags || []).includes(value) || c.category === value;
      });
      return { pass: hit, detail: hit ? `at least one add tagged "${value}"` : `no add tagged "${value}"` };
    }
    case "maxAddedCourses":
      return { pass: adds.length <= value, detail: `${adds.length} added (max ${value})` };
    case "minAddedCourses":
      return { pass: adds.length >= value, detail: `${adds.length} added (min ${value})` };
    case "prereqsRespected": {
      const planCodes = new Set((plan || []).map((p) => p.course.code));
      const addCodes = new Set(adds.map((a) => a.code));
      const violations = [];
      for (const a of adds) {
        const c = resolveCourse(allCourses, a.code);
        if (!c) continue;
        for (const pre of c.prereqs || []) {
          if (!planCodes.has(pre) && !addCodes.has(pre)) violations.push(`${a.code} missing prereq ${pre}`);
        }
      }
      return {
        pass: violations.length === 0,
        detail: violations.length === 0 ? "all prereqs satisfied" : violations.join("; "),
      };
    }
    default:
      return { pass: false, detail: `unknown expectation type "${type}"` };
  }
}

// ── Grading a single case's parsed response ────────────────────────────────
// The verifier call below IS the production grader (api/_lib/suggestionVerifier.js) —
// this function never reimplements that logic, only wires golden-case inputs into it.

export function scoreCase(kase, parsed, { live = false, rawParsed = parsed, productionVerification = null } = {}) {
  const adds = normalizeItems(parsed?.courses);
  const removes = normalizeItems(parsed?.remove);
  const rawAdds = normalizeItems(rawParsed?.courses);
  const rawRemoves = normalizeItems(rawParsed?.remove);
  // Moves: production sends the model's `move` array through the same
  // verify/repair pipeline as adds and removes. The grader ignored it
  // entirely, so a golden case could stage a move and nothing would look at it.
  const moves = Array.isArray(parsed?.move) ? parsed.move : [];
  const rawMoves = Array.isArray(rawParsed?.move) ? rawParsed.move : [];
  // EVAL_BORROWED_ELECTIVES=1 forces the borrowed-electives flag ON for every
  // case, so the harness can be run twice and the two reports diffed.
  //
  // It needs an override because the flag is a TENANT property and a golden
  // case carries its own rulesConfig — with no override every case runs with the
  // flag off forever, and the one question the harness exists to answer here
  // ("do ~60 borrowed specialist courses crowd good suggestions out of the
  // capped top-K?") is unanswerable. Never read in production: nothing outside
  // this harness looks at the variable.
  const rc = EVAL_BORROWED_ELECTIVES
    ? { ...(kase.rulesConfig || {}), borrowedElectives: true }
    : kase.rulesConfig || {};
  // Multi-semester (docs/archive/multi-semester-structure-plan.md §9): a golden
  // case may declare `periodCount` > 4. Production threads it through every
  // verifier/repair call; omitting it here would grade an n=8 plan against a
  // 4-period window, where the gate total ignores semesters 5-8 entirely.
  const periodCount = kase.periodCount ?? 4;
  // The student's intake offset (0 = autumn, 2 = a TU Delft spring start).
  // Same reasoning as periodCount directly above: production threads the plan
  // OWNER's offset through every verifier/repair call, so omitting it here
  // grades a spring student's suggestion in an autumn student's columns and
  // rejects placements the catalogue genuinely offers them.
  //
  // Until 2026-09-08 no golden case set this and the harness had no way to
  // pass it, which meant the whole spring code path had zero eval coverage —
  // every fixture, TU Delft's included, silently ran at 0.
  const offset = kase.offset ?? 0;
  const ecTarget = deriveEcTarget(rc);
  // Mirrors agentHandler.js's rankedTopUpPool, including its predicate. If this
  // stays a bare type filter while the handler widens, the harness's own pool
  // hides the feature and "no regression" proves nothing.
  const evalPoolOpts = poolOptionsFrom(rc, kase.intent?.trackCode, kase.intent?.profileCode, rc?.borrowedElectives);
  const rankedPool = scoreCoursesForContext(
    (kase.allCourses || []).filter((course) => isInRankingPool(course, evalPoolOpts)),
    buildRetrievalQueryText(kase.intent || {}, kase.promptOpts?.request || kase.request || "")
  ).map((entry) => entry.course);

  const verification = verifySuggestions({
    adds,
    removes,
    moves,
    plan: kase.plan || [],
    rulesConfig: rc,
    allCourses: kase.allCourses || [],
    ecTarget,
    track: kase.track,
    profile: kase.profile,
    excludeCodes: kase.promptOpts?.excludeCodes || [],
    periodCount,
    offset,
  });
  const rawSchemaValid = !!validateSuggestionOutput(rawParsed);
  const rawRulesVerification = verifySuggestions({
    adds: rawAdds,
    removes: rawRemoves,
    moves: rawMoves,
    plan: kase.plan || [],
    rulesConfig: rc,
    allCourses: kase.allCourses || [],
    ecTarget,
    track: kase.track,
    profile: kase.profile,
    excludeCodes: kase.promptOpts?.excludeCodes || [],
    periodCount,
    offset,
  });
  const rawVerification = rawSchemaValid
    ? rawRulesVerification
    : { ...rawRulesVerification, ok: false, schemaInvalid: true };

  // Simulate production's deterministic safety repair so the gate measures
  // the student-visible outcome, while preserving initialVerification for
  // trap cases and corrective-retry telemetry.
  const repair = verification.ok
    ? null
    : repairSuggestions({
        adds,
        removes,
        moves,
        plan: kase.plan || [],
        rulesConfig: rc,
        allCourses: kase.allCourses || [],
        ecTarget,
        track: kase.track,
        profile: kase.profile,
        rankedPool,
        excludeCodes: kase.promptOpts?.excludeCodes || [],
        periodCount,
        offset,
      });
  const finalAdds = repair?.adds || adds;
  const finalRemoves = repair?.removes || removes;
  // Mirrors agentHandler: when the deterministic repair runs, its move list
  // REPLACES the model's. finalMoves is therefore what the student would see.
  const finalMoves = repair?.moves || moves;
  const finalVerification = repair
    ? verifySuggestions({
        adds: finalAdds,
        removes: finalRemoves,
        moves: finalMoves,
        plan: kase.plan || [],
        rulesConfig: rc,
        allCourses: kase.allCourses || [],
        ecTarget,
        track: kase.track,
        profile: kase.profile,
        excludeCodes: kase.promptOpts?.excludeCodes || [],
        periodCount,
        offset,
      })
    : verification;

  const expectationResults = (kase.expectations || []).map((exp) => {
    // A `verifierRejects` case is a trap: it hands the model a tempting but
    // illegal candidate and asserts the verifier catches it. In LIVE mode the
    // model may simply decline the bait, in which case there is nothing for the
    // verifier to catch and the expectation would fail for the best possible
    // reason. The escape hatch therefore keys off whether the model actually
    // emitted a trap code — NOT off `rawVerification.ok`, which is also false
    // whenever the plan merely isn't complete yet (the normal state of a fresh
    // plan), so a model that avoided the trap on an unfinished plan used to be
    // scored as a failure. If the model DID emit a trap code, the verifier must
    // still catch it, so the normal check runs.
    const trapCodes = exp.type === "verifierRejects" && Array.isArray(exp.value) ? exp.value : [];
    const emittedTrapCodes = trapCodes.filter((code) => rawAdds.some((item) => item.code === code));
    const result =
      live && trapCodes.length > 0 && emittedTrapCodes.length === 0
        ? { pass: true, detail: "live model avoided the verifier trap" }
        : checkExpectation(exp, {
            adds: finalAdds,
            removes: finalRemoves,
            moves: finalMoves,
            verification: exp.type === "verifierRejects" ? rawVerification : finalVerification,
            initialVerification: verification,
            allCourses: kase.allCourses,
            plan: kase.plan,
            reasoning: parsed?.reasoning || "",
          });
    return { type: exp.type, value: exp.value, ...result };
  });
  const expectationsPass = expectationResults.every((r) => r.pass);
  const degraded = productionVerification?.degraded ?? (!verification.ok && adds.length === 0 && removes.length === 0);

  // A `verifierRejects` case is a deliberate trap: the CORRECT outcome is
  // verification.ok === false (the verifier caught a known-bad suggestion,
  // e.g. a track/profile-ineligible add — P0). For such a case, rejection is
  // success, so overallPass must NOT additionally require verification.ok —
  // the expectation checks already assert the rejection happened. Every other
  // case still requires the verifier to accept.
  const expectsRejection = (kase.expectations || []).some((e) => e.type === "verifierRejects");
  // A `suggestionUsable` case asserts the SERVABILITY contract, not plan
  // completeness: `ok` is false whenever the plan merely isn't finished yet
  // (the normal state on a fresh plan), so requiring `ok` here would make the
  // case unpassable by construction and re-hide the 422 regression it exists
  // to catch. Its own expectation already pins verification.suggestionOk.
  const expectsUsableOnly = (kase.expectations || []).some((e) => e.type === "suggestionUsable");
  const overallPass = !degraded && expectationsPass && (finalVerification.ok || expectsRejection || expectsUsableOnly);

  return {
    id: kase.id,
    description: kase.description,
    adds: finalAdds,
    removes: finalRemoves,
    verification: finalVerification,
    initialVerification: rawVerification,
    verifierOk: rawVerification.ok,
    repairNeeded: !rawVerification.ok,
    degraded,
    modelOutput: {
      reasoning: rawParsed?.reasoning || "",
      courses: normalizeItems(rawParsed?.courses),
      remove: normalizeItems(rawParsed?.remove),
    },
    productionVerification,
    repair: repair ? { dropped: repair.dropped, toppedUp: repair.toppedUp } : null,
    expectationResults,
    expectationsPass,
    overallPass,
    // Retained as fixture metadata for reporting only. It never exempts a
    // case from the pass gate.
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
  const verifierRejected = caseReports.filter((r) => !r.verifierOk).length;
  // knownFailing is reporting metadata only; every case counts toward the
  // gate because a student-facing reliability suite cannot carry exemptions.
  const knownFailingCount = caseReports.filter((r) => r.knownFailing).length;
  const knownFailingStillFailing = caseReports.filter((r) => r.knownFailing && !r.overallPass).length;
  const unexpectedFailures = caseReports.filter((r) => !r.knownFailing && !r.overallPass).length;

  const byType = {};
  for (const r of caseReports) {
    for (const e of r.expectationResults) {
      byType[e.type] ??= { total: 0, passed: 0 };
      byType[e.type].total++;
      if (e.pass) byType[e.type].passed++;
    }
  }
  const expectationPassRateByType = Object.fromEntries(
    Object.entries(byType).map(([type, { total: t, passed: p }]) => [type, t > 0 ? round1((p / t) * 100) : 0])
  );

  // Token cost across the run. Null in cached mode (no model was called) so a
  // cached run never reports a misleading 0 as if it were free real traffic.
  const withUsage = caseReports.filter((r) => r.usage);
  const sum = (field) => withUsage.reduce((n, r) => n + (r.usage[field] || 0), 0);
  const tokens =
    withUsage.length > 0
      ? {
          casesMeasured: withUsage.length,
          inputTokens: sum("input_tokens"),
          outputTokens: sum("output_tokens"),
          totalTokens: sum("input_tokens") + sum("output_tokens"),
          avgTotalPerCase: Math.round((sum("input_tokens") + sum("output_tokens")) / withUsage.length),
        }
      : null;

  return {
    totalCases: total,
    overallPassCount: passed,
    overallPassRate: pct(passed),
    tokens,
    // "corrective-retry-needed rate" — proxy: production invokes the exact
    // same corrective path (agent.js's retry / chat.js's repairSuggestions)
    // whenever verifySuggestions().ok is false, so this rate IS that rate.
    verifierRejectionRate: pct(verifierRejected),
    correctiveRetryNeededRate: pct(verifierRejected),
    expectationPassRateByType,
    // W3-4/H9
    knownFailingCount,
    knownFailingStillFailing,
    unexpectedFailures,
    // The actual CI gate: every case must pass.
    passGateThreshold: total,
  };
}

// ── Reporting / printing ────────────────────────────────────────────────────

function printSummaryTable(caseReports) {
  const rows = caseReports.map((r) => ({
    id: r.id,
    verifierOk: r.verifierOk ? "OK" : "REJECTED",
    expectations: r.expectationsPass ? "PASS" : "FAIL",
    overall: r.overallPass ? "PASS" : r.knownFailing ? "FAIL (known)" : "FAIL",
    failedChecks:
      r.expectationResults
        .filter((e) => !e.pass)
        .map((e) => e.type)
        .join(",") || "-",
  }));
  console.table(rows);
}

function printAggregate(aggregate) {
  console.log("\n── Aggregate ──────────────────────────────────────────────");
  console.log(`Cases:                        ${aggregate.totalCases}`);
  console.log(
    `Overall pass rate:            ${aggregate.overallPassCount}/${aggregate.totalCases} (${aggregate.overallPassRate}%)`
  );
  console.log(`Verifier-rejection rate:      ${aggregate.verifierRejectionRate}%`);
  console.log(`Corrective-retry-needed rate: ${aggregate.correctiveRetryNeededRate}%`);
  console.log(
    `Known-failing (not exempt):  ${aggregate.knownFailingCount} case(s), ${aggregate.knownFailingStillFailing} still failing`
  );
  console.log(`Unexpected failures:          ${aggregate.unexpectedFailures} (gate fails if > 0)`);
  if (aggregate.tokens) {
    const t = aggregate.tokens;
    console.log(
      `Tokens (${t.casesMeasured} cases):        ${t.totalTokens} total (${t.inputTokens} in / ${t.outputTokens} out), avg ${t.avgTotalPerCase}/case`
    );
  }
  console.log("Expectation pass rate by type:");
  for (const [type, rate] of Object.entries(aggregate.expectationPassRateByType)) {
    console.log(`  - ${type}: ${rate}%`);
  }
}

function writeReport(caseReports, aggregate, meta) {
  mkdirSync(REPORTS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(REPORTS_DIR, `${stamp}.json`);
  const report = { meta, aggregate, cases: caseReports };
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  return file;
}

// ── Prompt building + response acquisition for one case ────────────────────

async function getResponseText(kase, { live }) {
  if (!live) {
    const text = kase.cachedResponse ?? "{}";
    return { text, rawText: text, productionVerification: null };
  }

  const deadlineMs = Date.now() + 55_000;
  // kase.mode lets a golden case exercise coach ("Ask AI to fix this")
  // instead of the default suggest — both are verify:true in MODE_CONFIG and
  // return the same {courses,remove,move} shape, so the grader below needs
  // no mode-specific branching; only the live prompt-build path does.
  const mode = kase.mode || "suggest";
  const result = await buildAndRunAgent({
    res: null,
    wantsStream: false,
    mode,
    message: kase.request || kase.promptOpts?.request || "",
    body: { tenantName: kase.tenantName || kase.promptOpts?.tenantName || "MSc Study Planner" },
    user: null,
    tenantId: kase.tenantId ?? null,
    safePlan: kase.plan || [],
    safeRulesConfig: kase.rulesConfig || {},
    safeAllCourses: kase.allCourses || [],
    rawIntent: kase.intent || {},
    ecTargetMin: kase.promptOpts?.ecTargetMin,
    excludeCodes: kase.promptOpts?.excludeCodes || [],
    targetCategories: kase.promptOpts?.targetCategories || [],
    locale: kase.locale || kase.promptOpts?.locale,
    deadlineMs,
    modeConfig: MODE_CONFIG[mode],
    periodCount: kase.periodCount ?? 4,
    splitCourseCodes: kase.splitCourseCodes || [],
    offset: kase.offset ?? 0,
    maxAdds: kase.maxAdds,
  });
  // Fire-and-forget spend logging — see scripts/translate-tum-de.js's
  // translateCourse() for the DATABASE_URL-gating rationale.
  if (process.env.DATABASE_URL) {
    logAiCallEvent({
      tenantId: null,
      user: null,
      status: result.status,
      mode: "script:eval",
      model: GEMINI_MODELS.suggest,
      usage: result.data?.usage,
    });
  }

  if (!result.ok) {
    console.warn(`[${kase.id}] live agent failed: status ${result.status} (${result.data?.stopReason || "unknown"})`);
    return { text: "{}", rawText: "{}", productionVerification: { degraded: true, degradedReason: "agent_failed" } };
  }
  if (process.env.EVAL_DEBUG === "1") {
    console.log(
      `[${kase.id}] hops=${result.hops} stop=${result.data?.stopReason || "unknown"} text=${String(
        result.data?.text || ""
      ).slice(0, 500)}`
    );
  }
  const verified = await verifyAndRepairAgentSuggestions({
    res: null,
    wantsStream: false,
    ok: result.ok,
    data: result.data,
    shouldVerify: true,
    safePlan: kase.plan || [],
    safeRulesConfig: kase.rulesConfig || {},
    safeAllCourses: kase.allCourses || [],
    assembled: result.assembled,
    system: result.system,
    userTurnContent: result.userTurnContent,
    model: result.model,
    finalTemperature: result.finalTemperature,
    max_tokens: result.max_tokens,
    deadlineMs,
    tenantId: kase.tenantId ?? null,
    rankedTopUpPool: result.rankedTopUpPool,
    completedCredits: [],
    completedCodes: new Set(),
    excludeCodes: kase.promptOpts?.excludeCodes || [],
    responseFormat: result.responseFormat,
    // Same remove gate the first call used, as api/agent.js passes it — or a
    // requested swap is forbidden again on the corrective retry.
    outputInstruction: result.outputInstruction,
    // As api/agent.js passes it: the repair must not undo a requested swap by
    // putting the course back.
    requestedSwapCodes: result.requestedSwapCodes,
    periodCount: kase.periodCount ?? 4,
    splitCourseCodes: kase.splitCourseCodes || [],
    offset: kase.offset ?? 0,
    maxAdds: kase.maxAdds,
  });
  return {
    text: JSON.stringify({
      reasoning: verified.parsed?.reasoning || "",
      courses: verified.courses,
      remove: verified.remove,
    }),
    rawText: result.data?.text || "{}",
    productionVerification: verified.verificationMeta,
    // verified.finalUsage already includes the tool-hop total from
    // result.data.usage plus any corrective retry, so a case that needed a
    // retry is charged for it — otherwise a change that cuts rejections would
    // look token-neutral when it is actually the largest saving available.
    usage: verified.finalUsage || result.data?.usage || null,
    hops: result.hops ?? 0,
  };
}

// ── Main ─────────────────────────────────────────────────────────────────

async function main() {
  const live = process.env.EVAL_LIVE === "1";
  if (live && !process.env.GEMINI_API_KEY) {
    console.error("EVAL_LIVE=1 requires GEMINI_API_KEY to be set.");
    process.exit(1);
  }

  let cases = loadGoldenCases();
  const caseFilter = new Set(
    String(process.env.EVAL_CASE || "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean)
  );
  if (caseFilter.size > 0) cases = cases.filter((kase) => caseFilter.has(kase.id));
  if (cases.length === 0) {
    console.error(`No golden cases found in ${GOLDEN_DIR}`);
    process.exit(1);
  }

  console.log(`Running ${cases.length} golden case(s) in ${live ? "LIVE" : "CACHED"} mode...\n`);

  const caseReports = [];
  for (const kase of cases) {
    const response = await getResponseText(kase, { live });
    const parsed = parseModelJson(response.text) || {};
    const rawParsed = parseModelJson(response.rawText) || {};
    caseReports.push({
      ...scoreCase(kase, parsed, {
        live,
        rawParsed,
        productionVerification: response.productionVerification,
      }),
      // Cost side of the ledger. Scoring only measures whether a suggestion is
      // correct; without this, a prompt change that buys accuracy by tripling
      // the context is indistinguishable from one that is free.
      usage: response.usage ?? null,
      hops: response.hops ?? null,
    });
  }

  const aggregate = buildAggregateReport(caseReports);
  printSummaryTable(caseReports);
  printAggregate(aggregate);

  const reportFile = writeReport(caseReports, aggregate, { live, ranAt: new Date().toISOString() });
  console.log(`\nReport written to ${path.relative(REPO_ROOT, reportFile)}`);

  // Student-facing reliability gate: every golden case must pass.
  if (aggregate.overallPassCount < aggregate.passGateThreshold) {
    console.error(
      `\nEVAL GATE FAILED: ${aggregate.totalCases - aggregate.overallPassCount} case(s) failed; no exemptions are allowed.`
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
