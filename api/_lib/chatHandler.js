// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Extracted business-logic layer for api/chat.js — pure(ish) helper functions
// the route handler calls in sequence. Split out (behavior-preserving, no
// response-shape change) so api/chat.js's handler is a thin orchestrator:
// validate request -> resolve tenant/budget -> build the suggest-mode prompt
// (or pass messages through) + call the model -> verify/repair -> persist +
// respond. Every function here keeps the exact logic/comments from the
// original inline handler; only the variable threading (parameters in,
// plain object out) changed.

import { eq } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";
import { sanitizePeriodCount } from "../../src/lib/planStructure.js";
import { getCourseAcceptanceRates } from "./affinity.js";
import { callModelGuarded, GEMINI_MODELS, GEMINI_TEMPERATURES, noThinkEffort, parseModelJson } from "./aiProvider.js";
import {
  computeAiRemaining,
  estimateTokens,
  guardTenantBudget,
  logCacheHitEvent,
  logRateLimitedEvent,
  resolveTenantId,
  SUGGEST_CONTENT_TOKEN_BUDGET,
} from "./aiRequestGuard.js";
import { cheapSuggestCacheKey, getCached as getSuggestCached } from "./aiResponseCache.js";
import { SUGGESTION_RESPONSE_FORMAT } from "./aiSchemas.js";
import { assembleContext, buildSuggestionPrompt, PROMPT_VERSION } from "./assembleContext.js";
import { filterAddsToAuthoritative, getAuthoritativeCodeSet } from "./authoritativeCourseCodes.js";
import { getDismissedCourseCodes } from "./dismissedCourses.js";
import { resolveOwnerOffset } from "./hydratePlan.js";
import { extractKeywords } from "./keywords.js";
import { logServerEvent } from "./logServerEvent.js";
import { persistSuggestion, stampPlacementQuarters } from "./suggestionPipeline.js";
import { deriveEcTarget, deriveMaxTokens, repairSuggestions, verifySuggestions } from "./suggestionVerifier.js";
import { resolveTenantCourses } from "./tenantCatalogueCache.js";

// Pull only the user-content text out of the messages array so we can extract
// the student's interests/ambitions/skills for the affinity lookup. The chat
// proxy is generic, so we sniff for the standard prompt shape (one user msg
// containing "Interests: …\nAmbitions: …\nSkills: …").
function extractUserContext(messages) {
  try {
    const userMsg = (messages || []).find((m) => m.role === "user");
    if (!userMsg?.content) return { text: "", isSuggestionRequest: false };
    const t = String(userMsg.content);
    const isSuggestionRequest = /Available electives:/i.test(t) && /JSON only/i.test(t);
    return { text: t, isSuggestionRequest };
  } catch {
    return { text: "", isSuggestionRequest: false };
  }
}

// Parse the structured fields out of the suggestion prompt so we can mine
// keywords. Falls back gracefully if format changes.
function extractFieldsFromPrompt(text) {
  const grab = (label) => {
    const m = text.match(new RegExp(`${label}:\\s*([^\\n]*)`, "i"));
    return m ? m[1].trim() : "";
  };
  return {
    interests: grab("Interests"),
    ambitions: grab("Ambitions"),
    skills: grab("Skills"),
    trackCode: grab("(?:Track|Pillar)"),
    profileCode: grab("(?:Profile|Focus area)"),
  };
}

// Explicit mode field (preferred) → model/temperature selection. The old
// behavior — sniffing the message content for "Available electives:" +
// "JSON only" — is fragile: any prompt wording change silently reroutes to
// the wrong model with no JSON enforcement. Clients are expected to send
// `mode` now (see src/hooks/usePlanAI.js); the regex sniff below is kept
// ONLY as a fallback for callers that haven't been updated yet, and is
// planned for removal after one release.
const CHAT_MODES = new Set(["suggest", "coach", "planCheck"]);

// W4-2 (M2) — suggest-mode cache version for chat.js's cheap pre-assembly
// cache key (see cheapSuggestCacheKey). Before this batch, the cache key was
// derived from the fully-assembled system/message text, so any change to the
// prompt template automatically invalidated old entries for free. The cheap
// key derives from raw inputs instead and does NOT automatically change when
// assembleContext.js's rendered prompt text changes — this constant must be
// bumped by hand whenever buildSuggestionPrompt/contextToPromptBlocks'
// output changes, mirroring api/agent.js's SUGGEST_CACHE_VERSION. v1: this
// batch's own cache-key redesign, alongside W4-3's COMMUNITY SIGNAL block
// merge (which also changed buildSuggestionPrompt's rendered text).
// v2: P0 — track/profile elective eligibility gate (assembleContext.js's
// availableElectives now excludes courses tagged to a track/profile the
// student isn't on); a stale cache hit would replay a suggestion built from
// the un-filtered pool.
// v3: the key gained an explicit `route` discriminator (aiResponseCache.js), so
// v2 entries map to different hashes and must not be replayed.
// v4: multi-semester structure (docs/archive/multi-semester-structure-plan.md)
// — periodCount now flows into assembleContext/verifySuggestions/
// repairSuggestions, same as api/agent.js's SUGGEST_CACHE_VERSION v18 bump.
// v5: assembleContext.js's renderElectiveEntries/contextToPromptBlocks now
// surface `expectedKnowledge` (recommended, non-blocking prior knowledge) per
// candidate elective, same as api/agent.js's SUGGEST_CACHE_VERSION v19 bump.
// v6: autumn/spring intake changed assembleContext, so entries cached by the
// pre-branch code must not be served — that is what this bump is for. Note it
// was NOT parity with api/agent.js's v20: at v6 this handler still called
// assembleContext with no `offset`, so every chat request rendered at offset 0
// no matter who asked. Harmless only because no file under src/ posts here.
// v7: that gap is closed — buildChatPrompt now resolves the caller's own
// intake (resolveOwnerOffset, the same function api/_lib/hydratePlan.js uses)
// and threads it into assembleContext, the cache key and the verifier. The
// cache key gained `offset` as a component too, so no v6 row can be replayed
// for a spring caller regardless of this bump; the bump covers the prompt-text
// change itself, which is what this constant exists for.
// v8: borrowed electives, same reason as api/agent.js's SUGGEST_CACHE_VERSION
// v21 bump. This route needs its own: its key hashes req.body.rulesConfig,
// which cannot carry a server-derived flag, so the key would not otherwise
// change when the flag flips.
// v9: removals become swaps, same reason as api/agent.js's SUGGEST_CACHE_VERSION
// v24 bump — the one-shot prompt's REMOVAL CANDIDATES block and JSON template
// now carry "swap"/swapFor, and the verifier/repair output changed with them.
// v10: tudelft-ide prompt changes (code prefix, EC band, pitfalls cap, two-year
// PLAN STRUCTURE block) and the not_open_to_track finding, same reason as
// api/_lib/agentModeConfig.js SUGGEST_CACHE_VERSION v25.
// v11 (skips v10, which open PR #147 uses): lone-removal parity, same reason
// as api/agent.js's SUGGEST_CACHE_VERSION v26 bump — the verifier/repair output
// for unpaired removals changed.
// v12 (this branch, on top of main's v11): merging PR #147's tudelft-ide
// prompt changes (v10 above) with main's lone-removal parity (v11 above),
// same reason as api/_lib/agentModeConfig.js SUGGEST_CACHE_VERSION v27.
// v13: same reason as api/_lib/agentModeConfig.js SUGGEST_CACHE_VERSION v33 —
// the shared tokenizer folds diacritics, so retrieval-ranked prompt context changed.
// v14: same reason as api/_lib/agentModeConfig.js SUGGEST_CACHE_VERSION v34 —
// courseRetrieval now scores course descriptions (`desc`), so retrieval-ranked
// prompt context changed.
// v15: same reason as api/_lib/agentModeConfig.js SUGGEST_CACHE_VERSION v35 —
// module-column gaps now shape the shortlist, the elective payload and the gap line.
// v16: same reason as api/_lib/agentModeConfig.js SUGGEST_CACHE_VERSION v36 —
// second-person, course-named, non-overclaiming reasoning in the shared prelude
// and few-shot block, plus locale-aware solver reasons in the repair.
// v17: same reason as api/_lib/agentModeConfig.js SUGGEST_CACHE_VERSION v37 —
// tenant period vocabulary, categoryLabel on electives, and "you only suggest"
// in the shared prelude and few-shot block.
const CHAT_SUGGEST_CACHE_VERSION = "v17";

// Resolves which mode this request is for model/temperature selection.
// Prefers the explicit `mode` field; falls back to the legacy content-sniff
// (isSuggestionRequest) when `mode` is missing/invalid, logging a warning so
// the fallback path stays visible in Vercel logs.
function resolveChatMode(bodyMode, isSuggestionRequest) {
  if (CHAT_MODES.has(bodyMode)) return bodyMode;
  console.warn(`[chat] missing/invalid mode field ("${bodyMode}"), falling back to content-sniffing regex`);
  return isSuggestionRequest ? "suggest" : "planCheck";
}

// Register OPEN-32: every flow except the structured suggest flow forwarded
// the caller's own `messages` to Gemini with no system prompt — a free
// general-purpose chatbot on our key. No file under src/ calls this route, so
// the only flow kept is the one whose prompt the server builds itself
// (buildChatPrompt's isSuggestFlow: mode resolves to "suggest" AND a `plan`
// array is sent). Same mode resolution as resolveChatMode, without its warning.
function isServerBuiltSuggestFlow(body, messages) {
  const mode = CHAT_MODES.has(body?.mode)
    ? body.mode
    : extractUserContext(messages).isSuggestionRequest
      ? "suggest"
      : null;
  return mode === "suggest" && Array.isArray(body?.plan);
}

function parseSuggestionJson(data) {
  const raw = data?.text ?? (data?.content || []).map((b) => b.text || "").join("");
  return parseModelJson(raw);
}

// Parse the AI response text and pull out the course codes the AI
// suggested. The prompt asks for `{"courses":[{"code":"AE…","reason":"…"}]}`.
function extractSuggestedCodes(data) {
  const parsed = parseSuggestionJson(data);
  return (parsed?.courses || []).map((c) => (typeof c === "string" ? c : c?.code)).filter(Boolean);
}

function extractSuggestionReasoning(data) {
  return (parseSuggestionJson(data)?.reasoning || "").trim();
}

// Build the 200-JSON response for a cached suggestion (exact repeat request,
// or the "ai" breaker is open and a cache entry happens to match) — shared so
// both call sites stay in sync. `degraded:true` is only added on the breaker
// fallback path, so the frontend's plain-200-is-success check keeps treating
// this as a normal response (see src/lib/api.js's quality_api_error check).
export async function respondWithCachedSuggestion(res, cached, { tenantId, user, monthCount, degraded }) {
  const aiRemaining = computeAiRemaining({ user, monthCount });
  const cachedCodes = extractSuggestedCodes(cached);
  let courseStats = null;
  if (cachedCodes.length > 0) {
    courseStats = await getCourseAcceptanceRates(tenantId, cachedCodes).catch(() => null);
  }
  return res.status(200).json({
    ...cached,
    ...(degraded ? { degraded: true } : {}),
    _aiRemaining: aiRemaining,
    _courseStats: courseStats ?? undefined,
  });
}

// ── (a) Request validation/parsing ─────────────────────────────────────────
// Pure — no DB/network calls. Returns {ok:false, status, error} on the first
// failed check (order matters — mirrors the original inline order exactly),
// or {ok:true, messages, rawMaxTokens} on success.
export function validateChatRequest(req) {
  const { messages, max_tokens: rawMaxTokens = 1500 } = req.body || {};
  if (!messages || !Array.isArray(messages)) {
    return { ok: false, status: 400, error: "Invalid request body" };
  }
  // An empty array passed the isArray check and went all the way to the
  // provider: extractUserContext finds no user message, isSuggestFlow is false
  // (no req.body.plan), so the model was handed a zero-message conversation and
  // billed for the round trip. Confirmed live in production — a
  // POST with `messages: []` came back carrying Gemini's own INVALID_ARGUMENT
  // error, which only happens if the outbound call was made. Rejecting locally
  // costs the caller a 400 instead of an ai_call, and is the counterpart of the
  // "Too many messages" ceiling immediately below.
  if (messages.length === 0) {
    return { ok: false, status: 400, error: "Missing message content" };
  }
  // Hard caps to prevent API cost abuse. Token-estimate-based (improvement
  // plan item 2.4) rather than a raw char cap — estimateTokens is a rough
  // ~4 chars/token heuristic (see aiRequestGuard.js), but token-denominated
  // is closer to what actually drives Gemini cost than a char count is.
  const MAX_MESSAGES = 10;
  if (messages.length > MAX_MESSAGES) {
    return { ok: false, status: 400, error: "Too many messages" };
  }
  const totalContentTokens = estimateTokens(messages.map((m) => String(m?.content || "")).join(""));
  if (totalContentTokens > SUGGEST_CONTENT_TOKEN_BUDGET) {
    return { ok: false, status: 400, error: "Message content too large" };
  }
  // Suggestion-mode courses list is now assembled server-side (see
  // isSuggestFlow below) from req.body.allCourses, which is no longer
  // bounded by MAX_CONTENT_CHARS above (the client sends only a short
  // free-text request, not the rendered catalogue). Cap the input list
  // itself instead, so a malicious/broken caller can't force an
  // unbounded prompt via an oversized allCourses array.
  const MAX_CATALOGUE_COURSES = 3000;
  if (Array.isArray(req.body?.allCourses) && req.body.allCourses.length > MAX_CATALOGUE_COURSES) {
    return { ok: false, status: 400, error: "Course catalogue too large" };
  }
  if (!isServerBuiltSuggestFlow(req.body, messages)) {
    return {
      ok: false,
      status: 400,
      error: 'Unsupported request: /api/chat only serves mode "suggest" with a plan',
    };
  }
  return { ok: true, messages, rawMaxTokens };
}

// ── (b) Tenant resolution + tenant token-budget guard ───────────────────────
export async function resolveChatTenantAndBudget({ req, user }) {
  // Resolve tenant once — reused below for affinity/pitfalls injection AND
  // analytics logging, so the two can never disagree about which tenant
  // this call belongs to. Best-effort: a DB hiccup here must not turn into
  // a 500 for the whole AI call (tenantId is optional below).
  let tenantId = null;
  try {
    tenantId = await resolveTenantId(req, user);
  } catch (e) {
    console.warn("[chat] tenant resolution failed, refusing the request:", e.message);
  }

  // FAIL CLOSED (this used to proceed tenant-less). resolveTenantId returns null
  // for exactly the cases that must not reach the model: no signed-in caller,
  // an unknown/malformed slug, or no tenant at all. Continuing meant a client-supplied `tenant` field
  // put the call outside every tenant-scoped control at once — guardTenantBudget
  // and checkTenantTokenBudget both short-circuit to "allowed" on a null
  // tenantId, so the tenant spend cap was disabled by simply naming a tenant we
  // deliberately refuse to resolve, and the resulting ai_call event was written
  // with tenant_id NULL so it accrued against nobody's budget.
  //
  // api/agent.js has always answered this case with 404 "Unknown tenant"
  // (api/_lib/hydratePlan.js's hydrateLivePlanForAgent); the two AI routes now
  // agree, same status and same string. A DB blip inside resolveTenantId lands
  // here too and is likewise refused: a transient 404 beats an unmetered model
  // call. Measured blast radius before changing this — /api/chat took 4 calls
  // total in the two weeks to 2026-08-09, all signed out, and no file under src/
  // has ever called it (the frontend uses /api/agent).
  if (!tenantId) {
    return { ok: false, status: 404, error: "Unknown tenant" };
  }

  const budgetBlock = await guardTenantBudget(tenantId);
  if (budgetBlock) {
    await logRateLimitedEvent({
      tenantId,
      userId: user?.id || null,
      reason: budgetBlock.reason || "tenant_token_budget",
      mode: null,
      authed: !!user,
    });
    return { ok: false, status: budgetBlock.status, error: budgetBlock.error };
  }
  return { ok: true, tenantId };
}

// ── (c) Suggest-mode prompt assembly (incl. its own early cache probe) ─────
// Mirrors api/agent.js's cache-probe-then-assemble shape, except chat.js's
// probe sits after intent extraction (unchanged from the original inline
// order). Returns {cacheHit:true, cached} when an exact repeat is already
// cached, otherwise the built system/messages/pools the handler needs to
// call the model and later verify its output.
export async function buildChatPrompt({ req, messages, rawMaxTokens, tenantId, user, locale }) {
  const { text: promptText, isSuggestionRequest } = extractUserContext(messages);

  // Server-side model selection — client cannot override which mode maps to
  // which model, only assert which mode this request is (validated against
  // CHAT_MODES above; an invalid/missing value falls back to content-sniffing,
  // which is itself server-derived and so can't be spoofed either).
  // Suggestions → Flash-Lite (fast, high-volume). Plan check → Flash (needs reasoning).
  const chatMode = resolveChatMode(req.body?.mode, isSuggestionRequest);
  const safeModel = GEMINI_MODELS[chatMode];
  const temperature = GEMINI_TEMPERATURES[chatMode];

  // Multi-semester structure (docs/archive/multi-semester-structure-plan.md
  // §2). Gated identically to api/plans.js and api/_lib/agentHandler.js/
  // hydratePlan.js: flag OFF forces periodCount back to baseCount regardless
  // of what the client claims. This used to trust req.body.periodCount
  // outright — documented here as a deliberate scope decision not to add a
  // DB round-trip, on the reasoning that no file under src/ calls this
  // endpoint — but that reasoning only covers the FIRST-PARTY client; a
  // direct POST to /api/chat could still claim an inflated periodCount and
  // get server-side numbers (deriveMaxTokens below) sized for a plan
  // structure the tenant never enabled. One small, guarded tenant-row lookup
  // (fails CLOSED — multiSemesterOn stays false — on any error, same posture
  // as resolveChatTenantAndBudget above) closes that gap.
  let multiSemesterOn = false;
  // Seeded EMPTY, never from req.body — sanitizePeriodCount's clamp bounds
  // come from these rules, so seeding them from the client would let a
  // direct POST smuggle its own baseCount/customMax in as the "tenant"
  // bounds whenever the tenant row carries no planStructure block (which is
  // every flag-OFF tenant). Same posture as hydratePlan.js and api/plans.js.
  let planStructureRules = {};
  // The caller's own intake offset. This route only ever coaches the CALLER's
  // live plan (there is no planId path here), so caller and plan owner are the
  // same person — unlike hydratePlanForAdvisor, where they deliberately differ.
  // Resolved off the same tenant row already being fetched, so it costs one
  // extra membership read on intake-enabled tenants and nothing anywhere else.
  let offset = 0;
  // Hoisted: the offset read below needs the same row and must not share the
  // flag read's catch.
  let tenantRow = null;
  if (tenantId) {
    try {
      const db = getDb();
      [tenantRow] = await db
        .select({ featureFlags: schema.tenants.featureFlags, rulesConfig: schema.tenants.rulesConfig })
        .from(schema.tenants)
        .where(eq(schema.tenants.id, tenantId))
        .limit(1);
      multiSemesterOn = tenantRow?.featureFlags?.multiSemester === true;
      planStructureRules = tenantRow?.rulesConfig?.planStructure || {};
    } catch (e) {
      console.warn("[chat] tenant flag lookup failed, treating multiSemester as OFF:", e.message);
    }
    // Its OWN try/catch, deliberately not folded into the one above. The flags
    // are already assigned by this point, so a membership-read failure logged
    // under that catch would claim a flag fallback that never happened and bury
    // the thing that actually went wrong: a spring caller just got an
    // autumn-anchored prompt. Fails to 0 (today's behaviour) like every other
    // guard here — resolveOwnerOffset itself returns 0 for a flag-off tenant.
    try {
      const db = getDb();
      offset = await resolveOwnerOffset(db, { ...tenantRow, id: tenantId }, user?.id);
    } catch (e) {
      console.warn("[chat] intake offset lookup failed, rendering this prompt at offset 0 (autumn):", e.message);
    }
  }
  // The chat route forwards the CLIENT's rulesConfig, which cannot carry a
  // server-derived key. Merge the borrowed-electives flag in from the tenant row
  // we just read, or this route's candidate pools (assembleContext's
  // availableElectives and search_courses) stay permanently switched off while
  // /api/agent's are on — a coach that cannot see half the catalogue the
  // suggester offers. Failure of the lookup above leaves tenantRow null, which
  // fails to false: today's behaviour.
  const chatRulesConfig = {
    ...(req.body?.rulesConfig || {}),
    borrowedElectives: tenantRow?.featureFlags?.borrowedElectives === true,
  };
  const periodCount = sanitizePeriodCount(multiSemesterOn ? req.body?.periodCount : undefined, planStructureRules);
  // Flag-gated like every sibling sanitizer: with the flag off these only
  // fragmented the suggest-cache key per client-invented list.
  const splitCourseCodes =
    multiSemesterOn && Array.isArray(req.body?.splitCourseCodes)
      ? req.body.splitCourseCodes.filter((c) => typeof c === "string")
      : [];

  // Scale the output token budget to the plan's EC deficit rather than a
  // fixed cap — same treatment as api/agent.js (see deriveMaxTokens). Only
  // meaningful for suggestion requests (isSuggestionRequest carries a
  // plan/rulesConfig); the plan-check path falls back to the previous
  // fixed floor/ceiling since deriveMaxTokens no-ops without an EC target.
  const dynamicMaxTokens = deriveMaxTokens(
    req.body?.plan,
    req.body?.rulesConfig,
    { floor: 1500, hardCeil: 4096 },
    undefined,
    periodCount
  );
  const rawMaxTokensNum = Number(rawMaxTokens);
  const max_tokens =
    req.body?.max_tokens != null && Number.isFinite(rawMaxTokensNum) && rawMaxTokensNum > 0
      ? Math.min(rawMaxTokensNum, dynamicMaxTokens)
      : dynamicMaxTokens;

  // Strip any messages with invalid roles before sending to the model.
  // OpenAI-compat endpoint only accepts "user" and "assistant"; "system" is a top-level param.
  const VALID_ROLES = new Set(["user", "assistant"]);
  const safeMessages = messages.filter((m) => VALID_ROLES.has(m?.role));
  let promptKeywords = [];
  let promptFields = null;
  let system;
  // Narrowed top-K elective pool actually rendered into the "Available
  // electives" listing (api/_lib/courseRetrieval.js, via buildSuggestionPrompt)
  // — must double as the `allCourses` verifySuggestions/repairSuggestions see
  // below, so verification never accepts/rejects a code the model never saw.
  let electivesPool = [];
  // Full tenant catalogue (resolveTenantCourses' result) — the repair
  // top-up pool below. Unlike `electivesPool` (what the model saw), the
  // deterministic repair may legitimately reach for ANY catalogue course:
  // a deficient category/column with no matching course in the narrowed
  // pool could otherwise never be closed.
  let fullCatalogue = [];
  // Always empty since the grade import was removed (2026-09-23); still
  // threaded through because assembleContext and the verifier take them.
  const completedCredits = [];
  const completedCodes = new Set();
  // Explicit-mode suggestion flow (see BACKGROUND in the commit that added
  // this): with `mode` sent, gate on it directly instead of the
  // content-sniffed `isSuggestionRequest` — the client no longer embeds
  // "Available electives:"/"JSON only" prose in `messages` at all, so that
  // sniff would never match for this flow. `req.body.plan` still gates
  // whether the caller actually opted into structured-context suggestions
  // (a caller that sends mode:"suggest" but no plan/allCourses/intent keeps
  // hitting the legacy path below unchanged).
  //
  // NB — this comment used to name fetchColumnSuggestions in
  // src/hooks/usePlanAI.js as that caller. It is not: fetchColumnSuggestions
  // goes through callAgent, which fetches /api/agent (usePlanAI.js:123). No
  // file under src/ calls /api/chat at all — repo-wide grep finds only
  // comments, tests, and a QA report predating the /api/agent default. That
  // matters because resolveChatTenantAndBudget's fail-closed 404 was sized
  // against exactly that fact; a stale comment implying the planner depends on
  // this endpoint is what would talk a future reader out of it.
  const isSuggestFlow = chatMode === "suggest" && Array.isArray(req.body?.plan);
  let finalMessages = safeMessages;
  let suggestKey = null;

  if (isSuggestFlow) {
    promptFields = extractFieldsFromPrompt(promptText);
    const intent = {
      trackCode: req.body?.intent?.trackCode || promptFields.trackCode || null,
      profileCode: req.body?.intent?.profileCode || promptFields.profileCode || null,
      interests: req.body?.intent?.interests || promptFields.interests || "",
      ambitions: req.body?.intent?.ambitions || promptFields.ambitions || "",
      skills: req.body?.intent?.skills || promptFields.skills || "",
      trackName: req.body?.intent?.trackName || "",
      profileName: req.body?.intent?.profileName || "",
      ambitionDetail: req.body?.intent?.ambitionDetail || "",
      profession:
        req.body?.intent?.profession && typeof req.body.intent.profession === "object"
          ? req.body.intent.profession
          : null,
    };
    promptKeywords = extractKeywords(intent.interests, intent.ambitions, intent.skills);
    promptFields = { ...promptFields, trackCode: intent.trackCode, profileCode: intent.profileCode };

    const excludeCodes = Array.isArray(req.body?.excludeCodes) ? req.body.excludeCodes : [];
    const targetCategories = Array.isArray(req.body?.targetCategories) ? req.body.targetCategories : [];
    // Server-side per-instance tenant catalogue cache, read FROM THE DATABASE.
    // The client's allCourses payload is NOT trusted for a tenant-resolved
    // request and is never cached for other users — it was a live cross-user
    // prompt-injection vector. See api/_lib/tenantCatalogueCache.js.
    const allCoursesBody = await resolveTenantCourses(tenantId, req.body);
    fullCatalogue = Array.isArray(allCoursesBody) ? allCoursesBody : [];

    // W4-2 (M2) — suggest-mode cache probe BEFORE the expensive context
    // assembly (top-K ranking + token-trim + parallel DB calls in
    // assembleContext). Built from the raw structured request inputs — see
    // cheapSuggestCacheKey's doc comment — rather than the fully-assembled
    // prompt text, so a guaranteed cache hit never pays assembleContext's
    // cost. getDismissedCourseCodes is the one cheap (single indexed-lookup)
    // DB read needed ahead of assembleContext to match its own
    // effectiveDismissedCodes merge.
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
    const effectiveDismissedCodes = [...new Set([...preDismissedCodes, ...excludeCodes])];
    suggestKey =
      tenantId && !dismissedFetchFailed
        ? cheapSuggestCacheKey({
            tenantId,
            model: safeModel,
            temperature,
            mode: chatMode,
            route: "chat",
            plan: req.body.plan,
            rulesConfig: chatRulesConfig,
            allCourses: allCoursesBody,
            intent: {
              ...intent,
              tenantName: req.body?.tenantName,
              request: promptText,
              excludeCodes: [...excludeCodes].sort(),
              targetCategories: [...targetCategories].sort(),
            },
            dismissedCodes: effectiveDismissedCodes,
            locale,
            periodCount,
            splitCourseCodes,
            offset,
            v: CHAT_SUGGEST_CACHE_VERSION,
          })
        : null;
    if (suggestKey) {
      const cached = await getSuggestCached(suggestKey, tenantId);
      // A cache row with no usable suggestion and no reasoning is a stale
      // failure recorded before the write-side guard below existed (or from
      // a genuinely bad model response) -- treat it as a miss so this request
      // gets a fresh model call instead of replaying the same dead end.
      const cachedIsEmpty = cached && extractSuggestedCodes(cached).length === 0 && !extractSuggestionReasoning(cached);
      if (cached && !cachedIsEmpty) {
        await logCacheHitEvent({ tenantId, user, mode: "interest" });
        return { cacheHit: true, cached };
      }
    }

    const ctx = await assembleContext({
      tenantId,
      plan: req.body.plan,
      rulesConfig: chatRulesConfig,
      allCourses: allCoursesBody,
      intent,
      userId: user?.id || null,
      completedCredits,
      completedCodes,
      // Already fetched above for the cache key — same tenantId/userId pair, so
      // reuse it instead of issuing the identical query a second time. Withheld
      // when that fetch failed ([] would then mean "unknown", not "none").
      dismissedCodes: dismissedFetchFailed ? undefined : preDismissedCodes,
      periodCount,
      offset,
    });
    // Server builds 100% of both the system prompt AND the user-facing
    // catalogue/electives message — `promptText` (the client's single
    // message, now just the student's free-text refine/request, or "") is
    // the only prose the client still sends; everything else (HARD
    // CONSTRAINTS, "Available electives:" listing, JSON schema
    // instructions) is assembled here from structured fields, replacing
    // the hand-built `pr` string that used to live in
    // src/hooks/usePlanAI.js.
    const built = buildSuggestionPrompt(ctx, {
      tenantName: req.body?.tenantName,
      trackName: intent.trackName,
      profileName: intent.profileName,
      request: promptText,
      excludeCodes,
      targetCategories,
      locale,
    });
    system = built.system;
    finalMessages = [{ role: "user", content: built.message }];
    electivesPool = built.electivesPool;
  }

  return {
    cacheHit: false,
    // Server-derived, never from req.body — same posture as periodCount and
    // offset. The verify/repair step needs it too, or this route would offer a
    // borrowed course and then drop it in its own verifier.
    borrowedElectives: chatRulesConfig.borrowedElectives,
    promptText,
    chatMode,
    safeModel,
    temperature,
    max_tokens,
    safeMessages,
    promptKeywords,
    promptFields,
    system,
    electivesPool,
    fullCatalogue,
    isSuggestFlow,
    finalMessages,
    suggestKey,
    periodCount,
    splitCourseCodes,
    offset,
    completedCredits,
    completedCodes,
  };
}

// ── (c continued) Model call ────────────────────────────────────────────────
// callModelGuarded() short-circuits the model call when the "ai" breaker
// is open (see api/_lib/circuitBreaker.js), resolving stopReason
// "circuit_open" instead of calling out to Gemini. When that happens and
// a cached suggestion response exists for this exact request, serve it
// degraded instead of a hard error — signalled back to the handler as
// {degradedServed:true} so it can just return.
export async function runChatModel({
  res,
  safeModel,
  system,
  finalMessages,
  max_tokens,
  temperature,
  chatMode,
  isSuggestFlow,
  suggestKey,
  tenantId,
  user,
  monthCount,
  // Called right before this function writes a response itself (the
  // degraded cache serve) — api/chat.js passes its in-flight slot release.
  beforeRespond = async () => {},
}) {
  const callResult = await callModelGuarded({
    model: safeModel,
    system,
    messages: finalMessages,
    max_tokens,
    temperature,
    // Suggestion prompts ask for "JSON only"; without enforcement flash-lite
    // intermittently prepends prose or truncates before closing the JSON
    // (root cause of the persistent TUM "couldn't find any suggestions" /
    // "Something went wrong" errors). json_object forces valid-JSON-only output.
    // Keyed off chatMode (mode-first, regex fallback baked in via resolveChatMode)
    // rather than isSuggestionRequest directly, so an explicit mode field
    // controls enforcement the same way it controls model selection.
    // Shared SUGGESTION_RESPONSE_FORMAT (aiSchemas.js) so the suggest path and
    // the agent path enforce the same shape and both pick up the env-gated
    // json_schema upgrade together (AI_STRUCTURED_OUTPUT=1).
    responseFormat: chatMode === "suggest" ? SUGGESTION_RESPONSE_FORMAT : undefined,
    // Suggest is a single strict-JSON call with the whole ranked catalogue in
    // the prompt — there is nothing for a thinking budget to do, and on
    // gemini-2.5-flash thinking tokens are billed at the output rate and count
    // against max_tokens. planCheck/coach keep the model's default. See
    // callModel's reasoningEffort doc in aiProvider.js for the measurements.
    reasoningEffort: chatMode === "suggest" ? noThinkEffort(safeModel) : undefined,
  });
  const aiDegraded = callResult.stopReason === "circuit_open";

  // One-line estimated-vs-actual token log (improvement plan item 2.4) —
  // lets CHARS_PER_TOKEN_ESTIMATE be recalibrated from real Gemini usage
  // later instead of staying a guess forever. Only meaningful for the
  // suggest flow (system/finalMessages are server-assembled there); Gemini's
  // usage.input_tokens (api/_lib/aiProvider.js's normalizeUsage) is the real
  // prompt token count for this call, so it's the ground truth to compare
  // the estimate against.
  if (isSuggestFlow && callResult.usage) {
    const estimatedTokens = estimateTokens(`${system || ""}${finalMessages[0]?.content || ""}`);
    console.log("[chat] suggest prompt token estimate", {
      estimatedTokens,
      actualTokens: callResult.usage.input_tokens,
    });
  }

  if (aiDegraded && suggestKey) {
    const cached = await getSuggestCached(suggestKey, tenantId);
    if (cached) {
      logServerEvent({
        type: "ai_degraded_served",
        tenantId,
        userId: user?.id || null,
        payload: { route: "/api/chat", mode: chatMode === "suggest" ? "interest" : "plan" },
      });
      await beforeRespond();
      await respondWithCachedSuggestion(res, cached, { tenantId, user, monthCount, degraded: true });
      return { degradedServed: true };
    }
  }
  // Build a response shape compatible with the rest of this handler and the frontend:
  // content array uses the same shape the client and extractSuggestedCodes
  // read from content[0].text; usage is the normalized 4-field object for
  // analytics and budget accounting.
  const data = {
    content: callResult.text ? [{ type: "text", text: callResult.text }] : [],
    usage: callResult.usage,
  };
  return { degradedServed: false, callResult, data };
}

// ── (c continued) Server-side verification (one-shot path, no corrective call) ─
// Re-derive the truth from the real rules engine and deterministically
// repair anything wrong instead of trusting the model's own arithmetic.
// Cheaper than api/agent.js's suggest-mode path on purpose: this endpoint
// is the one-shot fallback, so it never makes an extra model round-trip.
export async function verifyAndRepairChatSuggestion({
  isSuggestFlow,
  callResult,
  data,
  req,
  promptFields,
  electivesPool,
  fullCatalogue,
  tenantId,
  // The tenant-gated period count buildChatPrompt already derived (flag
  // check + tenant-row planStructure bounds). Always passed by api/chat.js;
  // optional only for legacy/direct callers, which fall back below.
  periodCount: trustedPeriodCount,
  // The caller's intake offset, resolved by buildChatPrompt off the membership
  // row (resolveOwnerOffset). Server-derived, never from req.body — a direct
  // POST claiming an offset would otherwise buy itself a different column
  // numbering than its own membership says. Defaults to 0 (today's behaviour,
  // and the real answer for every intakeChoice-off tenant) for legacy/direct
  // callers that never pass it, same posture as periodCount above.
  offset = 0,
  // buildChatPrompt's imported-progress reader output — see its doc comment.
  // Defaulted for legacy/direct callers that never pass it, same posture as
  // periodCount above.
  completedCredits = [],
  completedCodes = new Set(),
  // buildChatPrompt's server-derived borrowed-electives flag. Defaulted for
  // legacy/direct callers, same posture as periodCount and offset above — and
  // false is today's behaviour.
  borrowedElectives = false,
  // Request locale (api/chat.js sanitizes it) — the language of the solver's
  // reason strings when the repair below rewrites the package.
  locale = "en",
}) {
  if (!(isSuggestFlow && callResult.ok)) return data;

  const parsedSuggestion = parseSuggestionJson(data) || {};
  // W2-1 (C5) provenance tagging: this is the raw model-returned add
  // list — tag it "ai" right here, before verification/repair. A clean
  // (unrepaired) suggestion keeps this tag all the way to the response;
  // repairSuggestions (suggestionVerifier.js) stamps its own "ai"/"auto"
  // tags on whatever it returns for the repaired branch below.
  const adds = (Array.isArray(parsedSuggestion.courses) ? parsedSuggestion.courses : []).map((item) => ({
    ...(typeof item === "string" ? { code: item } : item),
    provenance: "ai",
  }));
  const removes = Array.isArray(parsedSuggestion.remove) ? parsedSuggestion.remove : [];
  // Re-placements the model proposed; the repair below owns the final set.
  const moves = Array.isArray(parsedSuggestion.move) ? parsedSuggestion.move : [];
  // Merge the server-derived flag in: verifySuggestions/repairSuggestions both
  // gate on it, and the client body can never carry it.
  const rc = { ...(req.body?.rulesConfig || {}), borrowedElectives };
  const ecTarget = deriveEcTarget(rc);
  // Multi-semester structure (docs/archive/multi-semester-structure-plan.md
  // §2): the TENANT-GATED periodCount from buildChatPrompt wins — it was
  // sanitized against the tenant row's own featureFlags.multiSemester +
  // planStructure bounds. Re-deriving from req.body here (the old behavior)
  // let a direct POST with {periodCount:12, rulesConfig:{planStructure:
  // {customMax:12}}} buy 12-period validation on a flag-off tenant. The
  // req.body fallback survives only for legacy/direct callers that pass no
  // periodCount, clamped to an absolute cap independent of anything the
  // client can claim.
  const ABSOLUTE_MAX_PERIOD_COUNT = 12;
  const periodCount =
    trustedPeriodCount != null
      ? trustedPeriodCount
      : Math.min(ABSOLUTE_MAX_PERIOD_COUNT, sanitizePeriodCount(req.body?.periodCount, rc.planStructure || {}));
  const verifyParams = {
    plan: req.body.plan,
    rulesConfig: rc,
    // The narrowed pool actually shown in "Available electives:" (not the
    // full req.body.allCourses catalogue) — the model can only ever have
    // suggested a code from what it saw, so verification must check
    // against that same narrowed set (see buildSuggestionPrompt's
    // electivesPool return value).
    allCourses: electivesPool,
    ecTarget,
    track: promptFields?.trackCode || undefined,
    profile: promptFields?.profileCode || undefined,
    periodCount,
    offset,
    completedCredits,
    completedCodes,
  };
  data.promptVersion = PROMPT_VERSION;
  const verification = verifySuggestions({ ...verifyParams, adds, removes, moves });
  // CATALOGUE-TRUST-HARDENING — `electivesPool`/`fullCatalogue` both
  // derive from CLIENT-supplied allCourses (resolveTenantCourses), so the
  // verify/repair steps only cross-check the model's codes against the
  // client's own claims. Final gate below: every add the student sees
  // must exist in this tenant's REAL (DB) catalogue. null = no authority
  // available (tenant-less or DB error, neither attacker-forcible) —
  // skip the check rather than dropping everything.
  const authoritativeCodes = await getAuthoritativeCodeSet(tenantId);
  // Stamp a rules-recommended placement quarter onto each final add so
  // the client can pre-select the suggestion card's quarter chip instead
  // of defaulting to the course's first offered quarter — same treatment
  // api/agent.js gives suggest/coach output.
  const stampQuarters = (finalAdds, finalRemoves, finalMoves = []) =>
    stampPlacementQuarters({ ...verifyParams, adds: finalAdds, removes: finalRemoves, moves: finalMoves });
  if (verification.ok) {
    const authFiltered = filterAddsToAuthoritative(adds, authoritativeCodes);
    const stampedCourses = stampQuarters(authFiltered.adds, removes, moves);
    data.content = [
      {
        type: "text",
        text: JSON.stringify({
          reasoning: parsedSuggestion.reasoning || "",
          courses: stampedCourses,
          remove: removes.map((r) => ({
            code: r.code || r,
            reason: r.reason || "",
            // A swap's paired add (see suggestionVerifier.js swapRemovalDefects).
            ...(typeof r.swapFor === "string" && r.swapFor ? { swapFor: r.swapFor } : {}),
          })),
          move: moves,
        }),
      },
    ];
    data.verification = {
      repaired: authFiltered.dropped.length > 0,
      droppedCodes: authFiltered.dropped,
      adjustedRemovals: [],
    };
  } else {
    // Repair's deterministic top-up draws from the FULL tenant catalogue,
    // not the narrowed prompt pool: a deficient category/column whose
    // only closing course was ranked out of the top-K `electivesPool`
    // could otherwise never be repaired. (verifySuggestions above stays
    // on electivesPool — the model could only pick from what it saw.)
    const repairParams = { ...verifyParams, allCourses: fullCatalogue };
    const repaired = repairSuggestions({ ...repairParams, adds, removes, moves, locale });
    // Same final DB-truth gate as the verified branch — the repair top-up
    // draws from `fullCatalogue`, which is client-supplied too.
    const authFiltered = filterAddsToAuthoritative(repaired.adds, authoritativeCodes);
    const repairedCourses = stampPlacementQuarters({
      ...repairParams,
      adds: authFiltered.adds,
      removes: repaired.removes,
      moves: repaired.moves,
    });
    const repairedRemove = repaired.removes.map((r) => ({
      code: r.code,
      reason: r.reason || "",
      ...(r.swapFor ? { swapFor: r.swapFor } : {}),
    }));
    // Re-verify the repaired set against the full catalogue: if even the
    // deterministic repair couldn't close every gap (no eligible course
    // exists anywhere), flag it instead of shipping an invalid set
    // silently — still return the best-effort repair, never a 500.
    const reVerify = verifySuggestions({
      ...repairParams,
      adds: authFiltered.adds,
      removes: repaired.removes,
      moves: repaired.moves,
    });
    // Empty-handed: nothing survived for the student to act on. Valid in the
    // narrow sense (no defective add), but useless if the plan still needs
    // work — flagged as degraded so the client says so instead of showing an
    // empty panel that looks settled.
    const nothingToOffer =
      repairedCourses.length === 0 && repairedRemove.length === 0 && (repaired.moves || []).length === 0;
    // Same repairDefective/repairEmptyIncomplete split as
    // api/_lib/agentHandler.js's mirror of this block (see its doc comment
    // for the full rationale) — sharing one "repair_incomplete" reason
    // between "the repair's own output is defective" and "nothing changed
    // and the plan was ALREADY incomplete" is the same conflation that
    // produced the tudelft dead-end 422s on the agent.js side. This route
    // (api/chat.js) never hard-blocks on degradedReason today, so the fix
    // here is a consistency/diagnostics one rather than a live-incident one.
    const repairDefective = !reVerify.suggestionOk;
    const repairEmptyIncomplete = nothingToOffer && !reVerify.planComplete;
    data.content = [
      {
        type: "text",
        text: JSON.stringify({
          reasoning: parsedSuggestion.reasoning || "",
          courses: repairedCourses,
          remove: repairedRemove,
          move: repaired.moves || [],
        }),
      },
    ];
    data.verification = {
      repaired: true,
      droppedCodes: [...repaired.dropped, ...authFiltered.dropped],
      adjustedRemovals: verification.invalidRemovals.map((r) => r.code),
      // Keys off suggestionOk, not ok: `ok` is also false whenever the plan
      // simply isn't finished yet (a fresh plan is well under the EC minimum),
      // which is a normal state, not a degraded response. Only a defect in the
      // suggestion itself counts — plus the empty-handed case below, where we
      // return nothing at all while the plan still needs work (no eligible
      // course exists anywhere). See verifySuggestions' return doc.
      degraded: repairDefective || repairEmptyIncomplete,
      ...(reVerify.suggestionOk && !reVerify.planComplete
        ? {
            planIncomplete: {
              band: reVerify.band,
              findings: reVerify.findings.map((f) => f.type),
              newFindingTypes: reVerify.newBlockingFindings.map((f) => f.type),
            },
          }
        : {}),
      // Structural WHY for the client (additive optional field): this
      // one-shot path only ever degrades because the deterministic
      // repair couldn't close every gap — the model DID contribute
      // (api/agent.js additionally emits "no_model_output" when it
      // didn't). "plan_incomplete" (repairEmptyIncomplete) is distinct from
      // "repair_incomplete" (repairDefective): nothing the repair did is
      // wrong, there was simply nothing left to safely add. Lets the client
      // stop inferring the cause from empty-vs-non-empty reasoning text.
      ...(repairDefective
        ? { degradedReason: "repair_incomplete" }
        : repairEmptyIncomplete
          ? { degradedReason: "plan_incomplete" }
          : {}),
    };
  }
  return data;
}

// ── (d) DB persistence + response caching + analytics logging ──────────────
export async function persistChatResult({
  isSuggestFlow,
  callResult,
  data,
  tenantId,
  user,
  promptFields,
  promptKeywords,
  safeModel,
  chatMode,
  suggestKey,
  startedAt,
}) {
  // ── Self-improving suggestions: log the batch + fetch acceptance stats ──
  // persistSuggestion logs the batch and fetches community acceptance rates
  // for the suggested courses (its default getCourseStats) so the UI can
  // show "X% of students accepted this course" badges.
  const suggestedCodes = isSuggestFlow && callResult.ok ? extractSuggestedCodes(data) : [];

  // Cache successful suggestion responses for the short-TTL deduplication
  // window -- but never a response with no usable suggestions and no
  // reasoning text (the exact shape the client treats as a dead end; see
  // _applySuggestions in src/App.jsx). aiResponseCache.putCached refreshes
  // created_at on every write (ON CONFLICT ... created_at = now()), so
  // caching an empty result would let one bad model response for a given
  // plan state get stuck and keep replaying indefinitely across retries.
  const hasUsableSuggestion = !isSuggestFlow || suggestedCodes.length > 0 || !!extractSuggestionReasoning(data);

  // The ai_call event is logged before returning so serverless freeze cannot
  // undercount rate limits. Uses the same `tenantId` resolved above — never
  // a second, possibly divergent, lookup.
  return persistSuggestion({
    tenantId,
    user,
    suggestedCodes,
    logBatch: isSuggestFlow && callResult.ok,
    trackCode: promptFields?.trackCode,
    profileCode: promptFields?.profileCode,
    keywords: promptKeywords,
    cacheKey: suggestKey,
    shouldCache: callResult.ok && hasUsableSuggestion,
    cacheBody: () => data,
    aiCallEvent: () => ({
      tenantId,
      user,
      status: callResult.status,
      mode: chatMode === "suggest" ? "interest" : "plan",
      model: safeModel,
      usage: data?.usage,
      extra: {
        verifyStatus: data?.verification ? (data.verification.repaired ? "repaired" : "ok") : undefined,
        repaired: data?.verification?.repaired ?? null,
        droppedCount: data?.verification?.droppedCodes?.length ?? 0,
        durationMs: Date.now() - startedAt,
        promptVersion: isSuggestFlow ? PROMPT_VERSION : undefined,
      },
    }),
  });
}
