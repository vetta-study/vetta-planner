// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Extracted business-logic layer for api/agent.js — pure(ish) helper functions
// the route handler calls in sequence. Split out (behavior-preserving, no
// response-shape change) so api/agent.js's handler is a thin orchestrator:
// validate request -> resolve plan/tenant -> probe cache -> build prompt +
// run the agent loop -> verify/repair -> persist + respond. Every function
// here keeps the exact logic/comments from the original inline handler; only
// the variable threading (parameters in, plain object out) changed.

import { isInRankingPool, poolOptionsFrom } from "../../src/lib/coursePool.js";
import { getCourseAcceptanceRates } from "./affinity.js";
import { runAgent } from "./agentLoop.js";
import {
  MAX_ADDS_CEILING,
  MAX_MESSAGE_TOKENS,
  MAX_SOFT_EXCLUDE_CODES,
  MODE_CONFIG,
  MODE_HARD_CEIL,
  OUTPUT_INSTRUCTION,
  OUTPUT_INSTRUCTION_REQUESTED_SWAP,
  SUGGEST_CACHE_VERSION,
} from "./agentModeConfig.js";
import { sendSseEvent, verifyAndRepairAgentSuggestions } from "./agentRepair.js";
import { pickTools } from "./agentTools.js";
import { computeAiRemaining, estimateTokens, logCacheHitEvent } from "./aiRequestGuard.js";
import { cheapSuggestCacheKey, getCached as getSuggestCached } from "./aiResponseCache.js";
import { buildSuggestionResponseFormat, SUGGESTION_RESPONSE_FORMAT } from "./aiSchemas.js";
import {
  assembleContext,
  buildAgentCandidateBlock,
  buildAgentTaskMessage,
  buildCoachPersona,
  buildFewShotBlock,
  buildRetrievalQueryText,
  buildStructureRulesBlock,
  buildSuggestionPrelude,
  computeCourseAllowance,
  computeLightQuarters,
  computeSuggestionEcTarget,
  contextToPromptBlocks,
  PROMPT_VERSION,
} from "./assembleContext.js";
import { scoreCoursesForContext } from "./courseRetrieval.js";
import { getDismissedCourseCodes } from "./dismissedCourses.js";
import { hydrateLivePlanForAgent, hydratePlanForAgent } from "./hydratePlan.js";
import { deficientColumnCourses, findRequestedSwaps } from "./promptBlocks.js";
import { persistSuggestion } from "./suggestionPipeline.js";
import { deriveEcTarget, deriveMaxTokens, verifySuggestions } from "./suggestionVerifier.js";

// MODE_CONFIG, OUTPUT_INSTRUCTION, the cache version and the request limits
// live in agentModeConfig.js; re-exported so importers of this module keep working.
// The verify/corrective-retry/repair step and the SSE writer live in agentRepair.js.
export {
  MAX_MESSAGE_TOKENS,
  MAX_SOFT_EXCLUDE_CODES,
  MODE_CONFIG,
  OUTPUT_INSTRUCTION,
  SUGGEST_CACHE_VERSION,
  sendSseEvent,
  verifyAndRepairAgentSuggestions,
};

// Same shape api/ai-feedback.js enforces before a code reaches the DB. Applied
// here too: these codes are echoed into prompt text and into retrieval
// scoring, so a malformed entry is prompt noise at best.
const SOFT_EXCLUDE_CODE_RE = /^[A-Za-z0-9._-]{2,64}$/;

/**
 * Sanitize a client-supplied list of course codes: strings only, code-shaped,
 * de-duplicated, newest-last order preserved, capped at `max`.
 * @param {unknown} raw
 * @param {number} max
 * @returns {string[]}
 */
export function sanitizeCodeList(raw, max) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const value of raw) {
    if (typeof value !== "string") continue;
    const code = value.trim();
    if (!SOFT_EXCLUDE_CODE_RE.test(code) || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
  }
  // Keep the TAIL, not the head: the client appends the most recently shown
  // codes, and those are the ones the student most recently declined to take.
  return out.length > max ? out.slice(out.length - max) : out;
}

/**
 * Union of every "don't push this course again" list, de-duplicated. Three
 * call sites used to spell this out as an inline `[...new Set([...a, ...b])]`
 * with subtly different members, which is how `softExcludeCodes` could have
 * reached the cache key but not the verifier.
 * @param {...(string[]|Set<string>|null|undefined)} lists
 * @returns {string[]}
 */
export function mergeExclusions(...lists) {
  const out = new Set();
  for (const list of lists) {
    if (!list) continue;
    for (const code of list) if (typeof code === "string" && code) out.add(code);
  }
  return [...out];
}

/**
 * The request's full exclusion set: dismissals + Plan B codes + the soft
 * "shown before, not taken" memory — except that a soft exclusion never
 * outranks a blocking requirement. A course that closes an under-minimum
 * module column is lifted back in: TUM has only 6 Propulsion electives, so a
 * few rounds of skipped cards could exclude all of them (even from the
 * deterministic repair) and the plan filled to 120 EC with column_low as its
 * only blocking finding. Explicit dismissals (✕) and Plan B codes stay out.
 * @param {Awaited<ReturnType<typeof assembleContext>>} assembled
 * @param {string[]} excludeCodes
 * @param {string[]} softExcludeCodes
 * @returns {string[]}
 */
export function resolveExcludeCodes(assembled, excludeCodes, softExcludeCodes = []) {
  const hardExcludeCodes = mergeExclusions(assembled.dismissedCodes, excludeCodes);
  const columnGapCodes = new Set(
    deficientColumnCourses(assembled, hardExcludeCodes).flatMap((g) => g.courses.map((c) => c.code))
  );
  return mergeExclusions(
    hardExcludeCodes,
    softExcludeCodes.filter((code) => !columnGapCodes.has(code))
  );
}

// Narrows an already-fetched acceptance-rate map to the codes actually
// suggested, matching what a direct getCourseAcceptanceRates(codes) call would
// have returned. Codes with no recorded stats are simply absent, same as from
// the query.
function pickStats(stats, codes) {
  if (!stats) return null;
  const picked = {};
  for (const code of codes) if (stats[code] != null) picked[code] = stats[code];
  return picked;
}

// ── (a) Request validation/parsing ─────────────────────────────────────────
// Pure — no DB/network calls. Returns {ok:false, status, error} on the first
// failed check (order matters — mirrors the original inline order exactly),
// or {ok:true, ...parsed fields} on success.
export function parseAgentRequest(req) {
  const body = req.body || {};
  const mode = MODE_CONFIG[body.mode] ? body.mode : null;
  if (!mode) {
    return { ok: false, status: 400, error: "Invalid mode (expected suggest or coach)" };
  }
  const message = typeof body.message === "string" ? body.message.trim() : "";
  // Coach mode's `message` IS the instruction (e.g. "fix this overloaded
  // plan") — always required. Suggest mode's `message` is now only an
  // optional free-text refine request (see userTurnContent below, which is
  // always server-built regardless); "" is valid and means "no specific
  // request, just suggest".
  if (!message && mode !== "suggest") {
    return { ok: false, status: 400, error: "Missing message" };
  }
  if (estimateTokens(message) > MAX_MESSAGE_TOKENS) {
    return { ok: false, status: 400, error: "Message too large" };
  }
  const planId = typeof body.planId === "string" && body.planId.trim() ? body.planId.trim() : null;
  // F5 — drop malformed plan entries (no non-empty string course.code): they
  // would crash verifySuggestions/persistAgentResult (both index the plan by
  // p.course.code) and turn a bad payload into a 500.
  const safePlan = (Array.isArray(body.plan) ? body.plan : []).filter(
    (p) => typeof p?.course?.code === "string" && p.course.code.trim() !== ""
  );
  const safeRulesConfig = body.rulesConfig && typeof body.rulesConfig === "object" ? body.rulesConfig : {};
  const safeAllCourses = Array.isArray(body.allCourses) ? body.allCourses : [];
  const rawIntent = body.intent && typeof body.intent === "object" ? body.intent : {};
  const ecTargetMinRaw = Number(body.ecTargetMin);
  const ecTargetMin = Number.isFinite(ecTargetMinRaw) ? Math.max(0, ecTargetMinRaw) : undefined;
  const wantsStream = body.stream === true || String(req.headers?.accept || "").includes("text/event-stream");
  // P1 — German AI reasoning: sanitize to exactly "de" or "en", never trust
  // the raw client value past this point.
  const locale = body?.locale === "de" ? "de" : "en";
  const excludeCodes = Array.isArray(body.excludeCodes) ? body.excludeCodes : [];
  // Declined-suggestion memory (docs/plans/2026-09-18-ai-declined-memory.md):
  // codes an earlier round already SHOWED this student and they neither added
  // nor dismissed. Semantically softer than excludeCodes (the client decays
  // each entry after N requests) but enforced identically for THIS request —
  // the decay lives entirely on the client, so nothing here is stateful.
  const softExcludeCodes = sanitizeCodeList(body.softExcludeCodes, MAX_SOFT_EXCLUDE_CODES);
  const targetCategories = Array.isArray(body.targetCategories) ? body.targetCategories : [];
  // "Suggest for me" shows at most this many cards at a time (usePlanAI.js
  // sends it for source "browse" only). Suggest mode only: Plan B, the column
  // suggestions and coach mode send nothing and get the whole package.
  const maxAddsRaw = Number(body.maxAdds);
  const maxAdds =
    mode === "suggest" && Number.isInteger(maxAddsRaw) && maxAddsRaw >= 1
      ? Math.min(maxAddsRaw, MAX_ADDS_CEILING)
      : undefined;
  // Multi-semester structure (docs/archive/multi-semester-structure-plan.md §2):
  // kept RAW here — sanitizing needs the tenant's rulesConfig.planStructure +
  // featureFlags.multiSemester, which aren't known until resolveAgentPlanAndTenant
  // hydrates the tenant below. rawSplitCourseCodes mirrors the same "don't
  // trust the client, but don't sanitize before you can" pattern.
  const rawPeriodCount = body.periodCount;
  const rawSplitCourseCodes = Array.isArray(body.splitCourseCodes)
    ? body.splitCourseCodes.filter((c) => typeof c === "string")
    : [];

  return {
    ok: true,
    body,
    mode,
    message,
    planId,
    safePlan,
    safeRulesConfig,
    safeAllCourses,
    rawIntent,
    ecTargetMin,
    maxAdds,
    wantsStream,
    locale,
    excludeCodes,
    softExcludeCodes,
    targetCategories,
    rawPeriodCount,
    rawSplitCourseCodes,
  };
}

// ── (b) Tenant + plan resolution (Mode A vs Mode B) ────────────────────────
export async function resolveAgentPlanAndTenant({
  req,
  user,
  planId,
  safePlan,
  rawIntent,
  rawPeriodCount,
  rawSplitCourseCodes,
}) {
  if (planId) {
    // Mode B — saved plan by id, instead of the client's live in-memory state.
    const hydrated = await hydratePlanForAgent({ req, user, planId });
    if (!hydrated.ok) {
      return { ok: false, status: hydrated.status, error: hydrated.error };
    }
    return {
      ok: true,
      tenantId: hydrated.tenantId,
      safePlan: hydrated.plan,
      safeRulesConfig: hydrated.rulesConfig,
      safeAllCourses: hydrated.allCourses,
      rawIntent: hydrated.intent,
      // Always empty since the grade import was removed (2026-09-23).
      completedCredits: hydrated.completedCredits,
      completedCodes: hydrated.completedCodes,
      // Multi-semester structure (docs/archive/multi-semester-structure-plan.md
      // §2) — hydratePlanRow already read + sanitized these off the saved
      // plan's `state` jsonb; a client-supplied periodCount is never
      // consulted in Mode B (the saved plan's own structure is authoritative).
      periodCount: hydrated.periodCount,
      splitCourseCodes: hydrated.splitCourseCodes,
      // The PLAN OWNER's intake offset, resolved per request by hydratePlan.js
      // — never re-derived here, and never the caller's own intake.
      offset: hydrated.offset,
    };
  }

  try {
    const hydrated = await hydrateLivePlanForAgent({
      req,
      user,
      plan: safePlan,
      intent: rawIntent,
      periodCount: rawPeriodCount,
      splitCourseCodes: rawSplitCourseCodes,
    });
    if (!hydrated.ok) return hydrated;
    return {
      ok: true,
      tenantId: hydrated.tenantId,
      safePlan: hydrated.plan,
      safeRulesConfig: hydrated.rulesConfig,
      safeAllCourses: hydrated.allCourses,
      rawIntent: hydrated.intent,
      completedCredits: hydrated.completedCredits,
      completedCodes: hydrated.completedCodes,
      periodCount: hydrated.periodCount,
      splitCourseCodes: hydrated.splitCourseCodes,
      offset: hydrated.offset,
    };
  } catch (e) {
    console.error("[agent] authoritative live hydration failed:", e.message);
    return { ok: false, status: 503, error: "Authoritative course data is temporarily unavailable" };
  }
}

// ── (c) Suggest-mode early cache probe ──────────────────────────────────────
// W4-2 (M2) — BEFORE the expensive context assembly (top-K ranking +
// token-trim + parallel DB calls in assembleContext). Built from the raw
// structured request inputs — see cheapSuggestCacheKey's doc comment —
// rather than the fully-assembled prompt text, so a guaranteed cache hit
// never pays assembleContext's cost. Returns {hit:false, suggestKey} or
// {hit:true, cached, aiRemaining} — the handler decides how to send it
// (plain JSON vs SSE terminal frame).
export async function probeAgentSuggestCache({
  mode,
  tenantId,
  user,
  monthCount,
  body,
  safePlan,
  safeRulesConfig,
  safeAllCourses,
  rawIntent,
  message,
  ecTargetMin,
  maxAdds,
  excludeCodes,
  softExcludeCodes = [],
  targetCategories,
  locale,
  model,
  finalTemperature,
  completedCredits = [],
  completedCodes = new Set(),
  periodCount = 4,
  splitCourseCodes = [],
  offset = 0,
}) {
  if (mode !== "suggest") return { hit: false, suggestKey: null };

  // If this fetch fails, effectiveDismissedCodes below would silently
  // fall back to just excludeCodes while assembleContext's own (uncaught)
  // getDismissedCourseCodes call may still succeed moments later —
  // caching a real-dismissedCodes response under a wrong-dismissedCodes
  // key. dismissedFetchFailed skips the cache read/write for this
  // request entirely instead of risking that mismatch.
  let dismissedFetchFailed = false;
  const preDismissedCodes = tenantId
    ? await getDismissedCourseCodes(tenantId, user?.id || null).catch(() => {
        dismissedFetchFailed = true;
        return [];
      })
    : [];
  // v22 — softExcludeCodes joins the SAME union rather than becoming a new
  // cheapSuggestCacheKey parameter: it alters what the model is told, so it has
  // to discriminate the key, and `dismissedCodes` is already that component.
  const effectiveDismissedCodes = mergeExclusions(preDismissedCodes, excludeCodes, softExcludeCodes);
  const suggestKey = dismissedFetchFailed
    ? null
    : cheapSuggestCacheKey({
        tenantId,
        model,
        temperature: finalTemperature,
        mode,
        route: "agent",
        plan: safePlan,
        rulesConfig: safeRulesConfig,
        allCourses: safeAllCourses,
        intent: {
          trackCode: rawIntent.trackCode,
          profileCode: rawIntent.profileCode,
          interests: rawIntent.interests,
          ambitions: rawIntent.ambitions,
          skills: rawIntent.skills,
          trackName: rawIntent.trackName,
          profileName: rawIntent.profileName,
          ambitionDetail: rawIntent.ambitionDetail,
          profession: rawIntent.profession,
          tenantName: body.tenantName,
          request: message,
          excludeCodes: [...excludeCodes].sort(),
          targetCategories: [...targetCategories].sort(),
          ecTargetMin,
          // A client-supplied output-budget override caps the answer's length
          // (buildAndRunAgent's explicitMaxTokens), so it changes what comes
          // back. Without it in the key, a request that asked for a small
          // budget can populate the entry a later, larger-budget request is
          // served — handing that caller a truncated suggestion it explicitly
          // paid to avoid. The dynamic part of the budget needs no key
          // component: it is a pure function of plan/rulesConfig/
          // completedCredits, all of which are keyed already.
          maxTokensOverride: Number.isFinite(Number(body?.max_tokens)) ? Number(body.max_tokens) : null,
          // A capped request is served a different package than an uncapped
          // one for the same plan (Plan B / column suggestions send none).
          maxAdds: maxAdds ?? null,
        },
        dismissedCodes: effectiveDismissedCodes,
        completedCredits,
        completedCodes,
        locale,
        periodCount,
        splitCourseCodes,
        // Part of the key: a suggestion computed for an autumn student is a
        // wrong answer for a spring one, and both would otherwise share a row.
        offset,
        v: SUGGEST_CACHE_VERSION,
      });
  const cached = suggestKey ? await getSuggestCached(suggestKey, tenantId) : null;
  // F3 — a cache row with no usable suggestion and no reasoning is a stale
  // failure recorded before the write-side guard in persistAgentResult
  // existed (or from a genuinely bad model response) — treat it as a miss so
  // this request gets a fresh agent run instead of replaying the same dead
  // end. Mirrors chatHandler.js's cachedIsEmpty probe guard.
  const cachedCodes = (cached?.courses || []).map((c) => (typeof c === "string" ? c : c?.code)).filter(Boolean);
  const cachedIsEmpty = cached && cachedCodes.length === 0 && !String(cached.reasoning || "").trim();
  const cachedVerification =
    cached && !cachedIsEmpty
      ? verifySuggestions({
          adds: cached.courses || [],
          removes: cached.remove || [],
          moves: cached.move || [],
          plan: safePlan,
          rulesConfig: safeRulesConfig,
          allCourses: safeAllCourses,
          ecTarget: deriveEcTarget(safeRulesConfig),
          track: rawIntent.trackCode,
          profile: rawIntent.profileCode,
          completedCredits,
          completedCodes,
          periodCount,
          offset,
        })
      : null;
  // Gate on `suggestionOk`, not `ok`. `ok` additionally requires planComplete —
  // the resulting plan sitting inside the EC band with no blocking findings —
  // which is false for any student whose plan is not yet finished, i.e. the
  // normal state of every student the suggestion feature exists to help. Keying
  // the gate on `ok` therefore made this cache unservable in exactly the common
  // case: every repeat, retry, and double-submit paid for a full agent run.
  // `suggestionOk` is the right question here ("are these adds/removes still
  // safe against the plan as it stands now?"), and is the same predicate this
  // file's own repair path (verifyStatus below) and chatHandler.js's degraded
  // check already use. Re-verification against the CURRENT plan still happens
  // on every read, so a cached entry that has since become unsafe is still a miss.
  if (cached && !cachedIsEmpty && !cached?.verification?.degraded && cachedVerification?.suggestionOk) {
    await logCacheHitEvent({ tenantId, user, mode: `agent:${mode}` });
    const aiRemaining = computeAiRemaining({ user, monthCount });
    return { hit: true, cached, aiRemaining };
  }
  // On a miss, hand the already-fetched dismissal list back so assembleContext
  // doesn't repeat the identical query (same tenantId/userId pair, and
  // getDismissedCourseCodes short-circuits to [] without querying when either
  // is missing — so this is the same value either way). Withheld when the fetch
  // FAILED: `[]` there means "unknown", not "none", and assembleContext's own
  // attempt may still succeed.
  return { hit: false, suggestKey, preDismissedCodes: dismissedFetchFailed ? undefined : preDismissedCodes };
}

// ── (c) Prompt assembly + AI loop invocation ───────────────────────────────
// Builds the system/user-turn prompt (shared with api/chat.js via
// assembleContext.js), then runs the tool-calling agent loop. `res`/`wantsStream`
// are only used for the onToolStep SSE callback — no response is otherwise
// written here.
export async function buildAndRunAgent({
  res,
  wantsStream,
  mode,
  message,
  body,
  user,
  tenantId,
  safePlan,
  safeRulesConfig,
  safeAllCourses,
  rawIntent,
  ecTargetMin,
  maxAdds,
  excludeCodes,
  softExcludeCodes = [],
  targetCategories,
  locale,
  deadlineMs,
  modeConfig,
  completedCredits = [],
  completedCodes = new Set(),
  preDismissedCodes,
  periodCount = 4,
  splitCourseCodes = [],
  offset = 0,
}) {
  const { model, temperature, finalTemperature, toolNames, maxHops, maxTokens: modeMaxTokens } = modeConfig;

  // Same unified context Phase 1 built for api/chat.js — becomes both the
  // `system` prompt AND (via ctx.intent, which carries the derived
  // `keywords`) the context the tool impls read from.
  const assembled = await assembleContext({
    tenantId,
    plan: safePlan,
    rulesConfig: safeRulesConfig,
    allCourses: safeAllCourses,
    intent: rawIntent,
    isAdvisor: false,
    userId: user?.id || null,
    completedCredits,
    completedCodes,
    // Already fetched by the cache probe on this same request (see
    // probeAgentSuggestCache) — undefined on the coach path and whenever that
    // fetch failed, in which case assembleContext fetches it itself.
    dismissedCodes: preDismissedCodes,
    // Multi-semester structure (docs/archive/multi-semester-structure-plan.md
    // §2) — already sanitized against the tenant's config by
    // resolveAgentPlanAndTenant/hydratePlan.js before this call.
    periodCount,
    // The plan owner's intake offset — assembleContext translates every
    // offering into the student's own column numbers with it, so the model
    // never learns that intake exists.
    offset,
  });
  // Suggest mode: fold the intro/track/profile/ambitions/skills/EC-status
  // framing (previously hand-built prose in src/hooks/usePlanAI.js's
  // `_agentMessage`) into the system prompt via the same shared prelude
  // api/chat.js's one-shot path uses, so it's assembled exactly once from
  // structured fields instead of duplicated per caller. Coach mode is left
  // untouched — its `message` IS the specific coaching request (e.g. "fix
  // this overloaded plan"), not a request layered on a generic ask, so
  // rebuilding it here would silently drop the caller's actual instruction.
  // W2-5/H8 — "AE" (TU Delft) or "MW" (TUM), matching the prefix
  // buildSuggestionPrompt/buildFewShotBlock already use elsewhere, so the
  // few-shot examples below use codes that look plausible for this tenant.
  // IDE spec S10: a tenant's own prefix via rulesConfig.aiHeuristics.codePrefix
  // (tudelft-ide: "IDEM"); unset elsewhere, so TU Delft keeps "AE".
  const codePrefix =
    assembled.rulesConfig?.quarterLabel === "Sem" ? "MW" : assembled.rulesConfig?.aiHeuristics?.codePrefix || "AE";
  // W2-5/H8 — both modes go through the same tool-calling runAgent loop
  // and the same OUTPUT_INSTRUCTION JSON contract, so both get the
  // tool-aware few-shot block (see buildFewShotBlock's doc comment for why
  // it's NOT the exact one-shot-path block). Coach additionally gets a
  // persona/scope block suggest mode already had via buildSuggestionPrelude's
  // "You are a study advisor for..." opening line — coach previously had
  // none at all, just the bare HARD CONSTRAINTS bullets.
  // Suggest mode's system prompt and user turn must quote the SAME EC band.
  // buildAgentTaskMessage derives its band from computeSuggestionEcTarget
  // (which widens the floor for a light period / deficient category / deficient
  // module column), so the system prompt has to be built from that same widened
  // minimum rather than the raw client-sent ecTargetMin — otherwise the two
  // halves of one prompt state different targets and the model follows whichever
  // it read last. See computeSuggestionEcTarget's doc comment in
  // assembleContext.js for the TUM case this fixes.
  const suggestEcTarget =
    mode === "suggest" ? computeSuggestionEcTarget(assembled, { targetCategories, overrideMin: ecTargetMin }) : null;
  // Declined-suggestion memory — the ONE union every downstream consumer reads:
  // the candidate block's retrieval penalty/hard-exclude, the prompt's
  // "DO NOT SUGGEST" line, search_courses via agentCtx.dismissedCodes, and
  // (returned below, applied in api/agent.js) the verifier's hard post-filter
  // plus the deterministic top-up's exclude set. Computed once so those five
  // can never disagree about what "don't push this again" means.
  const effectiveExcludeCodes = resolveExcludeCodes(assembled, excludeCodes, softExcludeCodes);
  // Ranked candidate shortlist seeded into the system prompt so the model is
  // never asked to name a course code with no catalogue in front of it — see
  // buildAgentCandidateBlock's doc comment for the hallucination this closes.
  // Also scopes the COMMUNITY SIGNAL block to the courses actually on offer,
  // the same way the one-shot path does.
  const candidates =
    mode === "suggest"
      ? buildAgentCandidateBlock(assembled, { targetCategories, request: message, excludeCodes: effectiveExcludeCodes })
      : { block: "", pool: null };
  // "Replace X with …" on a plan course (findRequestedSwaps). Suggest mode
  // only — coach's message is a fix instruction, not a student's request.
  // Empty for every other request, which keeps their prompt byte-identical.
  const requestedSwaps = mode === "suggest" ? findRequestedSwaps(assembled, message) : [];
  const swapCount = requestedSwaps.filter((s) => s.swappable).length;
  const outputInstruction = swapCount > 0 ? OUTPUT_INSTRUCTION_REQUESTED_SWAP : OUTPUT_INSTRUCTION;
  const promptBlockOpts = {
    overrideMin: suggestEcTarget ? suggestEcTarget.min : ecTargetMin,
    excludeCodes: effectiveExcludeCodes,
    ...(candidates.pool && candidates.pool.length > 0 ? { candidatePool: candidates.pool } : {}),
    ...(requestedSwaps.length > 0 ? { requestedSwaps } : {}),
  };
  const system =
    mode === "suggest"
      ? buildSuggestionPrelude(assembled, {
          tenantName: body.tenantName,
          trackName: rawIntent.trackName,
          profileName: rawIntent.profileName,
          request: message,
          excludeCodes,
          // v22 — stated in the prompt, not only enforced after the fact, so
          // the model spends its picks on courses that can actually survive
          // the verifier's hard post-filter.
          avoidCodes: effectiveExcludeCodes,
          locale,
          // No full catalogue in this prompt — only the shortlist below plus
          // whatever search_courses returns — so state the constraint explicitly.
          toolSourced: true,
        }) +
        contextToPromptBlocks(assembled, promptBlockOpts) +
        buildStructureRulesBlock(assembled) +
        candidates.block +
        buildFewShotBlock(codePrefix, { toolAware: true, rulesConfig: assembled.rulesConfig })
      : buildCoachPersona(body.tenantName, locale, assembled.rulesConfig) +
        contextToPromptBlocks(assembled, promptBlockOpts) +
        buildStructureRulesBlock(assembled) +
        buildFewShotBlock(codePrefix, { toolAware: true, rulesConfig: assembled.rulesConfig });

  // The actual user-turn content: for suggest mode this is now just the
  // closing tool-use instruction (buildAgentTaskMessage) — the request/
  // track/profile/etc. above already went into `system`. Coach mode keeps
  // sending its own `message` verbatim, unchanged.
  const userTurnContent =
    mode === "suggest"
      ? buildAgentTaskMessage(assembled, {
          targetCategories,
          overrideMin: ecTargetMin,
          // Same pool the system block sees, so the "room for AT MOST N more
          // course(s)" hint can never differ between the two halves of the prompt.
          ...(candidates.pool && candidates.pool.length > 0 ? { candidatePool: candidates.pool } : {}),
          ...(requestedSwaps.length > 0 ? { requestedSwaps } : {}),
        })
      : message;

  // Cap `courses` at what the plan's headroom can actually hold. Under
  // AI_STRUCTURED_OUTPUT=1 this is enforced by the decoder rather than merely
  // asked for in prose — see buildSuggestionResponseFormat's doc comment for
  // the live case where the model restated the prose cap and broke it anyway.
  // Only for suggest: coach's forced-final answers a different question.
  // A requested swap's add is paid for by its removal, so it gets its own slot
  // on top of the headroom allowance.
  const courseAllowance = mode === "suggest" ? computeCourseAllowance(suggestEcTarget, candidates.pool) : null;
  const responseFormat =
    mode === "suggest"
      ? buildSuggestionResponseFormat({
          maxCourses:
            courseAllowance == null
              ? courseAllowance
              : (Number.isInteger(maxAdds) ? Math.min(courseAllowance, maxAdds) : courseAllowance) + swapCount,
        })
      : SUGGESTION_RESPONSE_FORMAT;

  const { tools, toolImpls } = pickTools(toolNames);

  // Scale the output token budget to the plan's actual EC deficit rather
  // than a fixed per-mode ceiling — a small gap stays at the mode's usual
  // floor, a large one (e.g. a badly broken TUM plan) gets enough room to
  // return a full, untruncated suggestion set. `modeMaxTokens` (the old
  // fixed cap) is now the floor; MODE_HARD_CEIL is the new ceiling reached
  // only when the deficit demands it. An explicit body.max_tokens still
  // wins as a client-requested upper bound.
  const dynamicMaxTokens = deriveMaxTokens(
    safePlan,
    safeRulesConfig,
    { floor: modeMaxTokens, hardCeil: MODE_HARD_CEIL },
    completedCredits,
    periodCount
  );
  const explicitMaxTokens = Number(body.max_tokens);
  const max_tokens =
    Number.isFinite(explicitMaxTokens) && explicitMaxTokens > 0
      ? Math.min(explicitMaxTokens, dynamicMaxTokens)
      : dynamicMaxTokens;

  // ctx is what tool impls receive — tenantId/plan/rulesConfig/allCourses
  // are fixed here, server-side, BEFORE the model is called. The model's
  // tool-call `input` can never override them (api/_lib/agentTools.js).
  const agentCtx = {
    tenantId,
    plan: safePlan,
    rulesConfig: safeRulesConfig,
    allCourses: safeAllCourses,
    intent: assembled.intent,
    // Imported-progress reader (docs/archive/imported-progress-reader-scope.md §8) —
    // assembleContext already receives both, and every number in the HARD
    // CONSTRAINTS block is computed WITH them. Without them here, the tools
    // recomputed the same quantities from the plan alone and reported a
    // different EC total, a different set of prerequisite-blocked electives,
    // and a candidate pool still containing courses the student had already
    // passed — i.e. the system prompt and the tools contradicted each other
    // inside one context window. (No source feeds them since the grade
    // import was removed on 2026-09-23; they stay empty.)
    completedCredits,
    completedCodes,
    // Multi-semester structure (docs/archive/multi-semester-structure-plan.md
    // §2) — read by agentTools.js's compute_constraints/validate_plan
    // (computePlanConstraints/runValidation) and search_courses' period
    // filter (catalogueSlotOf).
    periodCount,
    splitCourseCodes,
    // Read by search_courses' period filter (agentTools.js) — the offset is a
    // per-request value on this context object, never module state.
    offset,
    // The periods that still need EC (assembleContext narrows its own candidate
    // pool to these). search_courses uses it as the default quarter filter so
    // the agent path offers the same courses the one-shot path does.
    lightQuarters: computeLightQuarters(assembled.constraints, safeRulesConfig),
    // Community accept/reject stats assembleContext already computed for
    // this tenant's candidate electives — lets search_courses' ranking
    // (api/_lib/courseRetrieval.js) apply the same small accept-rate boost
    // the one-shot suggest prompt's ranking uses.
    aiCourseStats: assembled.aiCourseStats,
    // H5 — this student's server-recorded dismissals, union the Plan B
    // excludeCodes and (v22) the codes an earlier round already showed them —
    // mirrors assembleContext.js's buildSuggestionPrompt effectiveDismissedCodes
    // so search_courses (the agent's own catalogue lookup) applies the exact
    // same retrieval penalty/hard-exclude the one-shot path uses.
    dismissedCodes: effectiveExcludeCodes,
    // W3-2/H4b — accumulates every course code a course-returning tool
    // (search_courses, get_peer_recommendations, get_affinity_recommendations,
    // check_prerequisites — see api/_lib/agentTools.js) actually surfaced to
    // the model during this run. Mutated in place by those tool impls (same
    // ctx reference runAgent passes them); read below, after the run
    // completes, purely as a poolMiss instrumentation signal — see the
    // doc comment where it's read for why this doesn't yet hard-narrow
    // verifySuggestions' catalogue pool.
    surfacedCodes: new Set(),
  };

  // W3-2/H4a — interest-ranked top-up pool for repairSuggestions' EC
  // undershoot backstop (see suggestionVerifier.js's repairSuggestions
  // `rankedPool` param / pickDeterministicFixCourses in validation.js): the
  // same relevance ranking assembleContext.js's buildSuggestionPrompt uses
  // for the rendered "Available electives" listing, applied here so a
  // deterministic top-up prefers a course this student's ambitions/skills/
  // request actually relate to over arbitrary catalogue order when several
  // candidates tie on EC/category/column fit. Computed once per request
  // (cheap — pure/in-memory) rather than only when a repair actually fires,
  // so it's ready regardless of which of the two repairSuggestions call
  // sites below (verify-failed, or the top-up itself) ends up needing it.
  // isInRankingPool, not isInElectivePool: this pool has never carried an
  // eligibility gate (the verifier applies one downstream), so adding one here
  // would narrow it for every tenant, borrowed-electives switched off included.
  const topUpPoolOpts = poolOptionsFrom(
    safeRulesConfig,
    assembled.intent?.trackCode,
    assembled.intent?.profileCode,
    safeRulesConfig?.borrowedElectives
  );
  const rankedTopUpPool = scoreCoursesForContext(
    safeAllCourses.filter((c) => isInRankingPool(c, topUpPoolOpts)),
    buildRetrievalQueryText(assembled.intent, message),
    { aiCourseStats: assembled.aiCourseStats, dismissedCodes: agentCtx.dismissedCodes }
  ).map((r) => r.course);

  const { ok, status, data, hops } = await runAgent({
    model,
    system,
    messages: [{ role: "user", content: userTurnContent + outputInstruction }],
    tools,
    toolImpls,
    ctx: agentCtx,
    maxHops,
    max_tokens,
    temperature,
    // W2-5/H8 — only reaches agentLoop.js's forced-final call, same
    // scoping as responseFormat below; every tool-hop call keeps using
    // `temperature` (0.7 for coach, unchanged).
    finalTemperature,
    // C2 — only reaches agentLoop.js's forced-final call (tools:[]); every
    // tool-hop call in the loop is unaffected. See api/_lib/aiSchemas.js.
    responseFormat,
    onToolStep: wantsStream ? (step) => sendSseEvent(res, { type: "tool", ...step }) : undefined,
    // W3-3/H7 — see deadlineMs's doc comment near the top of the handler.
    deadlineMs,
  });

  return {
    ok,
    status,
    data,
    hops,
    assembled,
    agentCtx,
    // The single "don't push this again" union (dismissals ∪ Plan-B codes ∪
    // already-shown codes). api/agent.js hands it straight to the verifier so
    // the hard post-filter enforces exactly what the prompt asked for.
    effectiveExcludeCodes,
    rankedTopUpPool,
    model,
    finalTemperature,
    max_tokens,
    system,
    userTurnContent,
    // The corrective retry must repeat the same remove gate the first call
    // used, or a requested swap is forbidden again on the retry.
    outputInstruction,
    // The repair must not undo a swap the student asked for by putting the
    // course straight back (suggestionVerifier.js repairSuggestions).
    requestedSwapCodes: requestedSwaps.filter((s) => s.swappable).map((s) => s.code),
    responseFormat,
  };
}

// ── (d) DB persistence + response caching ──────────────────────────────────
// Logs the suggestion batch, fetches community acceptance stats, writes the
// short-TTL suggest cache, and logs the ai_call analytics event. Returns the
// data the handler needs to build its own JSON/SSE response.
export async function persistAgentResult({
  ok,
  status,
  hops,
  courses,
  remove,
  move = [],
  courseQuality = {},
  parsed,
  finalUsage,
  verifyStatus,
  verificationMeta,
  // ai_call telemetry only (agentRepair.js summarizeRepairDefects) — never
  // part of the cached or client-facing body.
  repairDefects = null,
  shouldVerify,
  mode,
  tenantId,
  user,
  model,
  startedAt,
  // The plan owner's intake offset this run was computed at. Written into the
  // cached body so a replay carries the same `_offset` a fresh run would —
  // the cache key already includes the offset, so the two can never disagree,
  // but a cached body missing the field would read to the client as "server
  // too old to tell us" and silently disable the stale-tab check.
  offset = 0,
  suggestKey,
  safePlan,
  safeAllCourses,
  assembled,
  agentCtx,
}) {
  const suggestedCodes = courses.map((c) => (typeof c === "string" ? c : c?.code)).filter(Boolean);

  // W3-2/H4b — pool-narrowing decision: count how many of the FINAL
  // suggested codes were never actually surfaced to the model via a tool
  // call this run (agentCtx.surfacedCodes) and aren't otherwise explained
  // by already being in the plan or a compulsory course. This is
  // deliberately instrumentation-only, NOT a hard-narrowing of
  // verifySuggestions' `allCourses` pool to `union(surfacedCodes, planCodes,
  // mandatoryCodes)` as the plan's stretch goal describes: the eval harness
  // (scripts/eval-suggestions.mjs) only ever exercises the one-shot
  // buildSuggestionPrompt path, never this endpoint's tool-calling loop, so
  // there is no way this session to observe whether hard-narrowing would
  // cause real false-rejections (a legitimately-surfaced code the tracking
  // missed, e.g. one the model recalled from an earlier hop's result
  // without calling a tool again). Shipping the counter now, watching it in
  // production/logs, and revisiting the hard-narrowing decision once there's
  // real signal is the explicit fallback the plan itself calls for.
  let poolMissCount = 0;
  if (ok && shouldVerify && suggestedCodes.length > 0) {
    const planCodes = new Set(safePlan.map((p) => p.course.code));
    const mandatoryCodes = new Set(
      safeAllCourses.filter((c) => c.type === "core" || c.type === "profile").map((c) => c.code)
    );
    const knownPool = new Set([...agentCtx.surfacedCodes, ...planCodes, ...mandatoryCodes]);
    poolMissCount = suggestedCodes.filter((code) => !knownPool.has(code)).length;
  }

  const qualityScores = Object.values(courseQuality)
    .map((quality) => Number(quality?.score))
    .filter(Number.isFinite);

  return persistSuggestion({
    tenantId,
    user,
    suggestedCodes,
    logBatch: ok,
    trackCode: assembled.intent.trackCode,
    profileCode: assembled.intent.profileCode,
    keywords: assembled.intent.keywords || [],
    // assembleContext already fetched acceptance rates for the whole elective
    // pool (assembleContext.js's aiCourseStats, keyed on availableElectives) —
    // and every suggested code normally comes from that pool, so re-querying is
    // a second serialized DB round-trip on the response path for data already
    // in memory. A missing key is ambiguous (never fetched vs. fetched with no
    // rows), so coverage is tested against the pool that was queried, not
    // against which keys came back.
    getCourseStats: () => {
      const statsPool = new Set((assembled.availableElectives || []).map((c) => c.code));
      const uncoveredCodes = suggestedCodes.filter((code) => !statsPool.has(code));
      return uncoveredCodes.length === 0
        ? pickStats(assembled.aiCourseStats, suggestedCodes)
        : getCourseAcceptanceRates(tenantId, suggestedCodes).catch(() => null);
    },
    // Cache successful suggest responses for the short-TTL deduplication
    // window — only AFTER verification/repair, so a cache "hit" can never
    // replay a raw unverified model response.
    cacheKey: suggestKey,
    shouldCache: ok,
    cacheBody: () => ({
      reasoning: parsed.reasoning || "",
      courses,
      remove,
      move,
      _courseQuality: courseQuality,
      _hops: hops,
      _offset: offset,
      promptVersion: PROMPT_VERSION,
      ...(shouldVerify ? { verification: verificationMeta } : {}),
    }),
    // One agent run == one ai_call event, however many tool hops happened
    // inside it — the 50/month budget means "50 agent runs", matching the
    // chat.js semantics students already know. usage totals every model call
    // this run actually made, including the corrective verification retry.
    aiCallEvent: () => ({
      tenantId,
      user,
      status: verificationMeta?.degraded ? 422 : status,
      mode: `agent:${mode}`,
      model,
      usage: finalUsage,
      extra: {
        hops,
        verifyStatus,
        repaired: verificationMeta?.repaired ?? null,
        droppedCount: verificationMeta?.droppedCodes?.length ?? 0,
        durationMs: Date.now() - startedAt,
        promptVersion: PROMPT_VERSION,
        averageQuality:
          qualityScores.length > 0
            ? Math.round(qualityScores.reduce((sum, score) => sum + score, 0) / qualityScores.length)
            : null,
        strongMatchCount: Object.values(courseQuality).filter((quality) => quality?.label === "strong_match").length,
        // W3-1/H6 — the model produced nothing usable on either attempt (see
        // verificationMeta.degraded's doc comment above).
        degraded: verificationMeta?.degraded ?? false,
        // Diagnosing a degraded/repaired run used to mean reconstructing the
        // story from `git log -L` archaeology — this function already computes
        // all of it, `persistAgentResult`'s payload just never forwarded it
        // (2026-08-07/2026-09-07 tudelft incidents). Read-only: no new
        // computation, just surfacing what verificationMeta already carries.
        // Capped at 10 with a `*Truncated` count, matching the existing
        // `{items, truncated}` convention (api/_lib/admin/institution.js:136).
        degradedReason: verificationMeta?.degradedReason ?? null,
        droppedCodes: (verificationMeta?.droppedCodes || []).slice(0, 10),
        droppedCodesTruncated: Math.max(0, (verificationMeta?.droppedCodes?.length || 0) - 10),
        adjustedRemovals: (verificationMeta?.adjustedRemovals || []).slice(0, 10),
        planIncompleteFindings: verificationMeta?.planIncomplete?.findings || [],
        // Pre-existing vs new split (verificationMeta.planIncomplete.newFindingTypes
        // — see repairEmptyIncomplete's doc comment above): every type in
        // planIncompleteFindings NOT in this list was already true of the plan
        // before this call touched it. Diagnosing which is which used to
        // require reconstructing the story from `git log -L` archaeology.
        planIncompleteNewFindings: verificationMeta?.planIncomplete?.newFindingTypes || [],
        // Which suggestionOk check a repair_incomplete failed — counts and
        // finding types only (agentRepair.js summarizeRepairDefects).
        repairDefects,
        // W3-2/H4b — instrumentation only, see poolMissCount's doc comment.
        poolMissCount,
      },
    }),
  });
}
