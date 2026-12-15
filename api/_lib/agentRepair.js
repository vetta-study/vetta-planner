// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Verify / corrective-retry / deterministic-repair step of the api/agent.js
// pipeline, plus the SSE frame writer it shares with the rest of the handler.
// Moved verbatim out of api/_lib/agentHandler.js, which re-exports
// verifyAndRepairAgentSuggestions and sendSseEvent so existing importers keep
// working.

import { addUsage } from "./agentLoop.js";
import { OUTPUT_INSTRUCTION } from "./agentModeConfig.js";
import { callModelGuarded, noThinkEffort, parseModelJson } from "./aiProvider.js";
import { SUGGESTION_RESPONSE_FORMAT, validateSuggestionOutput } from "./aiSchemas.js";
import { filterAddsToAuthoritative, getAuthoritativeCodeSet } from "./authoritativeCourseCodes.js";
import { stampPlacementQuarters } from "./suggestionPipeline.js";
import { capSuggestionBatch, deriveEcTarget, repairSuggestions, verifySuggestions } from "./suggestionVerifier.js";

function describeFinding(f) {
  return `${f.type}${f.data ? ` ${JSON.stringify(f.data)}` : ""}`;
}

// Builds the one corrective feedback message sent back to the model after a
// failed verifySuggestions() check — summarizes exactly what was wrong so the
// model has a real chance of fixing it in a single retry.
function buildCorrectiveMessage(verification, verifiedFallbackAdds = [], outputInstruction = OUTPUT_INSTRUCTION) {
  const lines = [];
  if (verification.schemaInvalid) {
    lines.push("- The response did not match the required JSON schema.");
  }
  if (verification.unknownCodes.length > 0) {
    lines.push(`- Unknown course codes (not in the catalogue): ${verification.unknownCodes.join(", ")}.`);
  }
  if ((verification.excludedAddCodes || []).length > 0) {
    lines.push(`- Excluded course codes (do not suggest them): ${verification.excludedAddCodes.join(", ")}.`);
  }
  if ((verification.duplicateAddCodes || []).length > 0) {
    lines.push(`- Courses already in the plan (do not re-add them): ${verification.duplicateAddCodes.join(", ")}.`);
  }
  if (verification.invalidRemovals.length > 0) {
    lines.push(`- Invalid removals: ${verification.invalidRemovals.map((r) => `${r.code} (${r.reason})`).join(", ")}.`);
  }
  // Without this branch a suggestion whose ONLY defect was a move produced an
  // empty bullet list: the model was told "Your previous suggestion is
  // invalid:" with nothing under it and no reason not to repeat the move.
  if ((verification.invalidMoves || []).length > 0) {
    lines.push(`- Invalid moves: ${verification.invalidMoves.map((m) => `${m.code} (${m.reason})`).join(", ")}.`);
  }
  if (verification.findings.length > 0) {
    lines.push(`- Rule violations: ${verification.findings.map(describeFinding).join("; ")}.`);
  }
  if ((verification.ineligibleCodes || []).length > 0) {
    lines.push(
      `- Courses outside this student's track/profile (not eligible): ${verification.ineligibleCodes.join(", ")}.`
    );
  }
  const { sum, min, max } = verification.band;
  if (min != null && (sum < min || sum > max)) {
    lines.push(`- Total EC would be ${sum}, but must be between ${min} and ${max}.`);
  }
  if (verifiedFallbackAdds.length > 0) {
    lines.push(
      `- The rules engine verified these fallback additions as safe: ${verifiedFallbackAdds
        .map((course) => course.code)
        .join(
          ", "
        )}. Use enough of them to reach the mandatory EC minimum rather than returning an empty course list; among valid sets, still prioritise the student's request.`
    );
  }
  return (
    `Your previous suggestion is invalid:\n${lines.join("\n")}\n` +
    `Return a corrected suggestion that fixes all of the above.${outputInstruction}`
  );
}

// Normalizes repairSuggestions()'s {code,reason,assignedQ,provenance} items
// back into the {code,reason[,provenance]} shape the client/response schema
// expects for courses/remove. `provenance` ("ai" for a model-sourced add,
// "auto" for repairSuggestions' own top-up — see its doc comment) is carried
// through unchanged; add items don't have one to lose here.
//
// `assignedQ` is carried too: it is the period the solver placed the add in,
// and the re-verify and stampPlacementQuarters below both honour it. Dropped,
// they re-placed every add by their own heuristic, which can put a course
// before its own prerequisite and turn a valid repair into a 422 (TUM,
// 2026-09-27: MW0877 ahead of MW0007). stampPlacementQuarters reduces each add
// to {code, reason, q, provenance}, so it never reaches the response.
function toOutputItems(items) {
  return (items || []).map((i) => ({
    code: i.code,
    reason: i.reason || "",
    ...(Number.isFinite(i.assignedQ) ? { assignedQ: i.assignedQ } : {}),
    ...(i.provenance ? { provenance: i.provenance } : {}),
    ...(i.quality ? { quality: i.quality } : {}),
    // A removal paired with an add (removals become swaps — see
    // suggestionVerifier.js pairRepairRemovals); the client applies the two together.
    ...(i.swapFor ? { swapFor: i.swapFor } : {}),
  }));
}

// W2-1 (C5) provenance tagging: stamps "ai" on a raw model-returned
// courses/remove item (string or {code,reason}) — every course array this
// handler ever builds directly from parsed model JSON (the initial parse,
// and the corrective-retry reparse) is model-sourced, never a deterministic
// pick. repairSuggestions (suggestionVerifier.js) stamps its OWN "ai"/"auto"
// tags on whatever it returns, so this is never applied after that point.
function tagAiProvenance(items) {
  return (items || []).map((item) => ({ ...(typeof item === "string" ? { code: item } : item), provenance: "ai" }));
}

// Pull the final JSON object out of the model's last text block. Thin wrapper
// over the shared parseModelJson (api/_lib/aiProvider.js), which does the
// string-aware brace-balanced scan so trailing prose after the JSON doesn't
// break parsing and returns null (not a throw) on garbage — a parse failure
// here is a normal (if degraded) outcome to handle.
function parseFinalJson(data) {
  return validateSuggestionOutput(parseModelJson(data?.text ?? ""));
}

// Writes one SSE frame. `res` is the raw Node response Vercel Functions give
// us (http.ServerResponse, augmented with .status/.json) — .write/.end work
// the same as any Node server once headers are sent.
export function sendSseEvent(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

// Which of verifySuggestions' suggestionOk checks a failed repair tripped, for
// the ai_call event (repair_incomplete used to log only droppedCodes, so the
// failing check was invisible). Counts and finding-type enums only: the
// verifier's `reason` strings can name courses, so none of them is copied.
function summarizeRepairDefects(v) {
  const count = (list) => (Array.isArray(list) ? list.length : 0);
  const types = (list) => [...new Set((list || []).map((f) => f?.type).filter((t) => typeof t === "string"))];
  return {
    unknownCount: count(v.unknownCodes),
    excludedCount: count(v.excludedAddCodes),
    duplicateAddCount: count(v.duplicateAddCodes),
    duplicateRemovalCount: count(v.duplicateRemovalCodes),
    invalidRemovalCount: count(v.invalidRemovals),
    invalidMoveCount: count(v.invalidMoves),
    prereqViolationCount: count(v.prereqViolatingCodes),
    ineligibleCount: count(v.ineligibleCodes),
    applyGuardTypes: types(v.applyGuardFindings),
    newBlockingTypes: types(v.newBlockingFindings),
  };
}

// "Suggest for me" shows maxAdds cards at a time (capSuggestionBatch). The
// capped package is re-verified: kept while its own adds stay valid, retried
// without removals/moves (a move can exist only to make room for a cut add),
// and otherwise null, so the caller serves the uncapped package as before.
// planIncomplete is recomputed on the capped plan, so the student's "still N
// EC short, add more courses" notice counts what the 5 cards leave open. The
// cut courses are not "dropped": nothing is wrong with them, they come back on
// the next click.
function capVerifiedPackage({ courses, remove, move, verifyStatus, verificationMeta, verifyParams, maxAdds }) {
  const capped = capSuggestionBatch({
    ...verifyParams,
    adds: courses,
    removes: remove,
    moves: move,
    limit: maxAdds,
  });
  const addsOnly = { ...capped, removes: [], moves: [] };
  for (const candidate of [capped, addsOnly]) {
    const check = verifySuggestions({
      ...verifyParams,
      adds: candidate.adds,
      removes: candidate.removes,
      moves: candidate.moves,
    });
    if (!check.suggestionOk) continue;
    const { planIncomplete: _uncapped, ...meta } = verificationMeta;
    // droppedSwaps tells the student which removal or replacement they get
    // instead of the swap the reasoning announced. Once every removal is cut,
    // none of those sentences is true any more.
    if (candidate === addsOnly) delete meta.droppedSwaps;
    // The capped package passed its own check, so the UNCAPPED package's
    // failure verdict no longer describes what is served. Left in place it made
    // api/agent.js 422 a valid package (TUM, 8-11 Oct 2026). Only
    // "no_model_output" survives: it is about provenance, not a defect.
    if (meta.degradedReason === "repair_incomplete" || meta.degradedReason === "plan_incomplete") {
      delete meta.degradedReason;
      meta.degraded = false;
    }
    return {
      courses: candidate.adds,
      remove: candidate.removes,
      move: candidate.moves,
      // Same value the uncapped success path uses (reVerify.suggestionOk).
      verifyStatus: verifyStatus === "failed" ? "repaired" : verifyStatus,
      verificationMeta: check.planComplete
        ? meta
        : {
            ...meta,
            planIncomplete: {
              band: check.band,
              findings: check.findings.map((f) => f.type),
              newFindingTypes: check.newBlockingFindings.map((f) => f.type),
            },
          },
    };
  }
  return null;
}

// ── (c continued) Verify / corrective-retry / deterministic repair ────────
// Modes with verify:true (suggest, coach — see MODE_CONFIG): check the
// model's adds/removes against the real rules engine before trusting them.
// On a failed check, give the model exactly one corrective retry with a
// summary of what's wrong; if that still doesn't verify (or errors), fall
// back to the deterministic repair. Coach powers "Ask AI to fix this" —
// without this, a broken plan could come back still broken (still-invalid
// EC total / rule violations), since coach's own tool loop isn't guaranteed
// to converge to a valid plan on its own.
export async function verifyAndRepairAgentSuggestions({
  res,
  wantsStream,
  ok,
  data,
  shouldVerify,
  safePlan,
  safeRulesConfig,
  safeAllCourses,
  assembled,
  system,
  userTurnContent,
  model,
  finalTemperature,
  max_tokens,
  deadlineMs,
  tenantId,
  rankedTopUpPool,
  completedCredits = [],
  completedCodes = new Set(),
  excludeCodes = [],
  periodCount = 4,
  offset = 0,
  // Same headroom-capped format the first call used (buildAndRunAgent returns
  // it): a retry allowed to emit more courses than the plan can hold would just
  // re-trigger the repair this retry exists to avoid.
  responseFormat = SUGGESTION_RESPONSE_FORMAT,
  // The remove gate the first call used (buildAndRunAgent) — the REQUESTED
  // SWAP variant when the student asked to replace a plan course.
  outputInstruction = OUTPUT_INSTRUCTION,
  // Plan courses the student asked to replace (buildAndRunAgent's
  // requestedSwaps, swappable ones) — see repairSuggestions' matching param.
  requestedSwapCodes = [],
  // At most this many adds in the final package (capSuggestionBatch). Set only
  // for "Suggest for me" (api/agent.js parseMaxAdds); undefined = uncapped, as
  // Plan B, the column suggestions and coach mode need the whole package.
  maxAdds,
  // Request locale — the language of the solver's reason strings in a repair.
  locale = "en",
}) {
  const parsedOutput = parseFinalJson(data);
  let parsed = parsedOutput || {};
  // W2-1 (C5) — tag every model-sourced add "ai" right where it's parsed,
  // before anything else touches it. See tagAiProvenance's doc comment.
  let courses = tagAiProvenance(Array.isArray(parsed.courses) ? parsed.courses : []);
  let remove = Array.isArray(parsed.remove) ? parsed.remove : [];
  // Re-placements the model asked for. The deterministic repair below owns the
  // final set — it adds the ones needed to unload a packed period — but a model
  // that already worked out where a course should sit gets to keep its answer.
  let move = Array.isArray(parsed.move) ? parsed.move : [];
  let finalUsage = data?.usage;

  let verifyStatus = "ok";
  let verificationMeta = { repaired: false, droppedCodes: [], adjustedRemovals: [] };
  // Telemetry only (the ai_call event) — kept OUT of verificationMeta, which
  // is sent to the client and cached.
  let repairDefects = null;

  if (ok && shouldVerify) {
    const ecTarget = deriveEcTarget(safeRulesConfig);
    const verifyParams = {
      plan: safePlan,
      rulesConfig: safeRulesConfig,
      allCourses: safeAllCourses,
      ecTarget,
      track: assembled.intent.trackCode,
      profile: assembled.intent.profileCode,
      // Imported-progress reader (§8 amendment 3/5) — completedCredits keeps
      // the EC band check from overshooting; completedCodes (verifySuggestions
      // ignores it, repairSuggestions' top-up pool uses it) keeps a passed
      // course from being re-offered.
      completedCredits,
      completedCodes,
      excludeCodes,
      // Multi-semester structure (docs/archive/multi-semester-structure-plan.md
      // §2) — spread into every verifySuggestions/repairSuggestions call below.
      periodCount,
      // Same: the plan owner's intake offset, so the server apply-guard uses
      // the exact predicate the client one does.
      offset,
    };

    let verification = verifySuggestions({ ...verifyParams, adds: courses, removes: remove, moves: move });
    if (!parsedOutput) verification = { ...verification, ok: false, schemaInvalid: true };

    if (!verification.ok) {
      // W3-1/H6 — the ORIGINAL add/remove set survives here unless the
      // corrective retry below earns adoption; captured before the retry
      // touches anything so an empty/garbage corrective response can never
      // silently erase a valid original suggestion (the bug this guards
      // against: the old code overwrote `courses`/`remove` unconditionally
      // the moment the corrective call merely returned `ok:true`, with no
      // check that its content was any good).
      const originalHadContent = courses.length > 0 || remove.length > 0;
      // If the model returned nothing, ask the deterministic verifier for a
      // safe shortlist before the corrective retry. This gives the agent
      // concrete, rule-checked alternatives to reconsider instead of letting
      // it stop after the first attractive candidate has an unmet prerequisite.
      // Reuse this computation as the fallback when the retry is also empty.
      const emptyOutputRepair = originalHadContent
        ? null
        : repairSuggestions({
            ...verifyParams,
            adds: courses,
            removes: remove,
            moves: move,
            rankedPool: rankedTopUpPool,
            requestedSwapCodes,
            locale,
          });
      let correctiveVerified = false;
      let correctiveHadContent = false;
      try {
        // W3-3/H7 — this call sits OUTSIDE runAgent's own deadline
        // accounting (it only fires after the run already returned), so it
        // needs its own budget check against the same shared deadline:
        // skip it outright once too little of the 55s remains to safely
        // start another model round-trip, rather than let Vercel kill the
        // function mid-retry with no terminal frame. Falls straight through
        // to the deterministic repair below, same as any other corrective
        // failure.
        const remainingMs = deadlineMs - Date.now() - 2_000;
        if (remainingMs < 3_000) throw new Error("deadline budget exhausted before corrective retry");
        const correctiveResult = await callModelGuarded({
          model,
          system,
          messages: [
            { role: "user", content: userTurnContent + outputInstruction },
            { role: "assistant", content: data.text || "" },
            {
              role: "user",
              content: buildCorrectiveMessage(verification, emptyOutputRepair?.adds || [], outputInstruction),
            },
          ],
          tools: [],
          max_tokens,
          // W2-5/H8 — this retry only ever produces the final JSON answer
          // (tools:[]), so it uses finalTemperature, not the loop's
          // general tool-hop temperature — same reasoning as
          // agentLoop.js's own forced-final call.
          temperature: finalTemperature,
          // C2 — tools:[] here too, so the same JSON-enforced response
          // format is safe to pass on this retry.
          responseFormat,
          // Formatting call, not a reasoning call — same rationale as
          // agentLoop.js's forced-final. See callModel's reasoningEffort doc.
          // noThinkEffort, not a hardcoded "none": this retry path is shared
          // by both suggest (gemini-2.5-flash-lite) and coach
          // (gemini-3.6-flash) requests, and gemini-3.x 400s on "none".
          reasoningEffort: noThinkEffort(model),
          timeoutMs: Math.min(55_000, remainingMs),
        });
        finalUsage = addUsage(finalUsage, correctiveResult.usage);
        if (correctiveResult.ok) {
          const correctiveParsed = parseFinalJson(correctiveResult);
          if (correctiveParsed) {
            // Same "ai" tagging as the first parse above — this is still a
            // model-sourced add, just from the one corrective retry.
            const correctiveCourses = tagAiProvenance(
              Array.isArray(correctiveParsed.courses) ? correctiveParsed.courses : []
            );
            const correctiveRemove = Array.isArray(correctiveParsed.remove) ? correctiveParsed.remove : [];
            const correctiveMove = Array.isArray(correctiveParsed.move) ? correctiveParsed.move : [];
            correctiveHadContent = correctiveCourses.length > 0 || correctiveRemove.length > 0;
            const correctiveVerification = verifySuggestions({
              ...verifyParams,
              adds: correctiveCourses,
              removes: correctiveRemove,
              moves: correctiveMove,
            });
            // W3-1/H6 — only adopt the corrective call's output when it
            // parsed AND (it verifies OR it contributed at least one
            // course/removal). An empty/unverified corrective response
            // (e.g. the model just apologized in prose, or returned
            // `{courses:[],remove:[]}`) is worse than the original attempt
            // and must not overwrite it — repair the ORIGINAL adds below
            // instead.
            if (correctiveVerification.ok || correctiveHadContent) {
              verification = correctiveVerification;
              parsed = correctiveParsed;
              courses = correctiveCourses;
              remove = correctiveRemove;
              move = correctiveMove;
              correctiveVerified = verification.ok;
            }
          }
        }
      } catch {
        // Corrective call itself errored (network/timeout/deadline) —
        // degrade gracefully into the deterministic repair below rather
        // than failing the whole request. `courses`/`remove` are still
        // whatever the ORIGINAL attempt produced, per the guard above.
      }

      // W3-1/H6 — explicit degraded signal: the model contributed nothing
      // usable on EITHER attempt (not "returned something that failed
      // verification" — genuinely empty/unparseable both times). Without
      // this, an all-empty response silently became the deterministic
      // repair's own top-up with `reasoning:""`, presented to the student
      // as an ordinary (if auto-tagged) result with no signal that the AI
      // itself produced nothing. Response-shape note: `verification.degraded`
      // is a new client-visible field (see verificationMeta below) —
      // flagged in this batch's PR/report per the "no new response fields"
      // assumption this Wave otherwise holds to.
      const degraded = !originalHadContent && !correctiveHadContent;

      if (!correctiveVerified) {
        const repaired =
          emptyOutputRepair && !correctiveHadContent
            ? emptyOutputRepair
            : repairSuggestions({
                ...verifyParams,
                adds: courses,
                removes: remove,
                moves: move,
                rankedPool: rankedTopUpPool,
                requestedSwapCodes,
                locale,
              });
        const adjustedRemovals = verification.invalidRemovals.map((r) => r.code);
        courses = toOutputItems(repaired.adds);
        remove = toOutputItems(repaired.removes);
        move = repaired.moves || [];
        const reVerify = verifySuggestions({ ...verifyParams, adds: courses, removes: remove, moves: move });
        verifyStatus = reVerify.suggestionOk ? "repaired" : "failed";
        // Degraded also when the repair left a defect in the SUGGESTION itself
        // (an add that doesn't exist / isn't eligible / violates a prereq, a
        // removal that can't apply). It must NOT key off reVerify.ok, which is
        // also false whenever the plan merely isn't finished yet: a fresh plan
        // is 12/60 EC after two valid adds, and one pass is not expected to
        // complete a degree. Keying the hard failure off `ok` made every
        // suggestion on an incomplete or already-invalid plan return a 422 with
        // the courses blanked — i.e. the two most common real cases.
        // Structural WHY alongside the boolean: "no_model_output" (the
        // model contributed nothing on either attempt) vs
        // "repair_incomplete" (model contributed, but even the
        // deterministic repair couldn't produce a valid suggestion) vs
        // "plan_incomplete" (see repairEmptyIncomplete below).
        // Additive optional field — clients previously inferred this split
        // from empty-vs-non-empty reasoning text, which breaks if a model
        // ever returns content with blank reasoning.
        //
        // TWO DIFFERENT reasons a repair can end up "not usable" — conflated
        // under one `repairFailed`/"repair_incomplete" until the
        // 2026-08-07/2026-09-07 tudelft incidents traced a dead-end 422 ("The
        // AI could not produce a fully verified repair. Manual review is
        // required.") back to this line:
        //   - repairDefective — the repair's OWN adds/removes are individually
        //     bad (unknown/duplicate/ineligible/prereq-violating, or a NEW
        //     blocking finding they introduce). reVerify.suggestionOk already
        //     excludes PRE-EXISTING blocking findings via its own baseline
        //     diff (newBlockingFindings), so this is genuinely about THIS
        //     repair's own output. Serving it would put a misleading plan in
        //     front of the student, so it stays a hard failure —
        //     api/agent.js's verificationBlocked keys off exactly this via
        //     degradedReason "repair_incomplete".
        //   - repairEmptyIncomplete — the repair changed NOTHING (no adds, no
        //     removes, no moves) and the plan is still incomplete. Since
        //     nothing changed, whatever keeps it incomplete (an EC band it was
        //     already outside of, a category/column deficiency, or any other
        //     blocking finding) was ALREADY true before this call — the repair
        //     did not fail, it correctly found nothing left to safely add.
        //     Sharing "repair_incomplete" with the genuinely-defective case
        //     meant a student whose plan was stuck on something the AI had no
        //     way to fix (nothing to add/remove/move could have changed it)
        //     got the exact same hard "manual review required" dead end as a
        //     broken suggestion would. Still flagged `degraded` below — the
        //     plan genuinely isn't finished — but with its OWN reason, so
        //     api/agent.js's hard-block gate (which checks specifically for
        //     "repair_incomplete") no longer catches it; the client shows the
        //     model's own reasoning plus the "needs manual attention" notice
        //     instead of a dead end.
        const nothingToOffer = courses.length === 0 && remove.length === 0 && move.length === 0;
        const repairDefective = !reVerify.suggestionOk;
        const repairEmptyIncomplete = nothingToOffer && !reVerify.planComplete;
        const repairFailed = repairDefective || repairEmptyIncomplete;
        if (repairDefective) repairDefects = summarizeRepairDefects(reVerify);
        verificationMeta = {
          repaired: true,
          droppedCodes: repaired.dropped,
          adjustedRemovals,
          // A swap the model's reasoning announces but the package does not
          // make as announced (applySuggestions.js says so ahead of the reasoning).
          ...(repaired.droppedSwaps?.length > 0 ? { droppedSwaps: repaired.droppedSwaps } : {}),
          degraded: degraded || repairFailed,
          ...(degraded
            ? { degradedReason: "no_model_output" }
            : repairDefective
              ? { degradedReason: "repair_incomplete" }
              : repairEmptyIncomplete
                ? { degradedReason: "plan_incomplete" }
                : {}),
          // Advisory, never blocking: the suggestions are valid but the plan
          // still isn't inside the EC band / still has blocking findings. Lets
          // the UI say "still 48 EC short" instead of erroring. `newFindingTypes`
          // are findings THIS round's adds/removes introduced or failed to
          // clear (reVerify's own baseline-diffed newBlockingFindings, the
          // same set suggestionOk relies on) — every other type in `findings`
          // was already true of the plan before this call touched it. This
          // pre-existing/new split is exactly what was missing when
          // reconstructing the tudelft incidents from the DB alone.
          ...(reVerify.suggestionOk && !reVerify.planComplete
            ? {
                planIncomplete: {
                  band: reVerify.band,
                  findings: reVerify.findings.map((f) => f.type),
                  newFindingTypes: reVerify.newBlockingFindings.map((f) => f.type),
                },
              }
            : {}),
        };
      } else {
        verificationMeta = { ...verificationMeta, degraded };
      }
    }

    // Defence-in-depth final gate: safeAllCourses is already server-hydrated,
    // but independently re-check final adds against the tenant's DB codes.
    // Covers model output, corrective retry, and deterministic repair.
    const authoritativeCodes = await getAuthoritativeCodeSet(tenantId);
    const authFiltered = filterAddsToAuthoritative(courses, authoritativeCodes);
    if (authFiltered.dropped.length > 0) {
      courses = authFiltered.adds;
      verifyStatus = "repaired";
      verificationMeta = {
        ...verificationMeta,
        repaired: true,
        droppedCodes: [...(verificationMeta.droppedCodes || []), ...authFiltered.dropped],
      };
    }

    if (Number.isInteger(maxAdds) && courses.length > maxAdds) {
      const capped = capVerifiedPackage({
        courses,
        remove,
        move,
        verifyStatus,
        verificationMeta,
        verifyParams,
        maxAdds,
      });
      if (capped) {
        ({ courses, remove, move, verifyStatus, verificationMeta } = capped);
        repairDefects = null; // described the uncapped package, not what is served
      }
    }

    // Stamp a rules-recommended placement quarter onto each final add so
    // the client can pre-select the suggestion card's quarter chip instead
    // of defaulting to the course's first offered quarter (see docs on the
    // "Popular among" / semester-placement fix). Runs after the
    // verify/corrective/repair paths above have all settled on `courses`.
    courses = stampPlacementQuarters({
      plan: safePlan,
      adds: courses,
      removes: remove,
      moves: move,
      rulesConfig: safeRulesConfig,
      allCourses: safeAllCourses,
      periodCount,
      offset,
    });

    if (wantsStream) {
      sendSseEvent(res, { type: "tool", name: "verify_plan", status: verifyStatus });
    }
  }

  return { parsed, courses, remove, move, finalUsage, verifyStatus, verificationMeta, repairDefects };
}
