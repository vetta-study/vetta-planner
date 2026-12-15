// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Admin AI handlers extracted from api/admin/[action].js: assistant (cohort
// analyst Q&A), digest (cached cohort brief), coach-plan (admin/advisor plan
// coach). Pure extraction — same orchestration, response JSON, and status
// codes.

import { eq } from "drizzle-orm";
import { schema } from "../../../db/client.js";
import { ADMIN_TOOL_NAMES, pickAdminTools } from "../adminTools.js";
import { runAgent } from "../agentLoop.js";
import { COACH_TOOL_NAMES, pickTools } from "../agentTools.js";
import { GEMINI_MODELS, GEMINI_TEMPERATURES, parseModelJson } from "../aiProvider.js";
import { checkAdminAiRateLimit, logAiCallEvent } from "../aiRequestGuard.js";
import { assembleContext, contextToPromptBlocks } from "../assembleContext.js";
import { guardAdvisorTrack } from "../auth.js";
import { hydratePlanForAdvisor } from "../hydratePlan.js";
import { getTenantUncached } from "../tenant.js";
import { DEFAULT_ADMIN_MAX_HOPS, guardReviewWorkflowEnabled } from "./shared.js";

const MAX_MESSAGE_CHARS = 20_000;

// runAgent's `data` on failure is the provider's raw error body (e.g.
// {type:"error", error:{type:"...", message:"..."}}) — pass that object
// straight into a JSON `error` field and the frontend's `new Error(data.error)`
// stringifies it to the literal text "[object Object]". Extract a real
// message so admin AI failures (rate limit, billing, overload) render
// readably in AdminPlanDetail.jsx / Admin.jsx.
function describeAgentFailure(data, status) {
  if (typeof data?.error?.message === "string") return data.error.message;
  if (typeof data?.error === "string") return data.error;
  return `AI request failed (${status})`;
}

// Mirrors api/agent.js's OUTPUT_INSTRUCTION/parseFinalJson — `coach-plan`
// reuses the student coach's course-card JSON contract (this is plan-coaching,
// not the free-text analyst persona `assistant` uses), so the response shape
// stays identical for whatever renders it in AdminPlanDetail.jsx.
const COACH_OUTPUT_INSTRUCTION =
  '\n\nUse search_courses to find concrete elective candidates before answering — do not recommend a course by name in your reasoning unless its code also appears in `courses`. If the plan needs no changes, return an empty `courses` array and say so in `reasoning`. When you are done using tools, respond with JSON only, no markdown fences: {"reasoning":"2-3 sentences","courses":[{"code":"<course code>","reason":"max 15 words, specific to this student/plan"}]}';

// Thin wrapper over the shared parseModelJson (api/_lib/aiProvider.js) — the
// string-aware brace-balanced scan that tolerates trailing prose and returns
// null on garbage, same contract the coach-plan handler already relied on.
function parseCoachJson(data) {
  return parseModelJson(data?.text ?? "");
}

// Shared runner for the three admin AI actions — all use the coach model + admin rate
// limit + logAiCallEvent. Callers differ only in systemPrompt/message/tools.
async function runAdminAgent({
  ctx,
  message,
  systemPrompt,
  tools,
  toolImpls,
  agentCtx,
  mode,
  maxHops = DEFAULT_ADMIN_MAX_HOPS,
  minimumSuccessfulTools = 0,
  requiredTools = [],
  extra = {},
}) {
  const { user, tenant } = ctx;
  const toolsAttempted = new Set();
  const toolsCompleted = new Set();
  const result = await runAgent({
    model: GEMINI_MODELS.coach,
    system: systemPrompt,
    messages: [{ role: "user", content: message }],
    tools,
    toolImpls,
    ctx: agentCtx,
    maxHops,
    max_tokens: 2048,
    temperature: GEMINI_TEMPERATURES.coach,
    onToolStep: ({ name, status }) => {
      if (status === "running") toolsAttempted.add(name);
      if (status === "done") toolsCompleted.add(name);
    },
  });
  const missingTools = requiredTools.filter((name) => !toolsCompleted.has(name));
  const failedTools = [...toolsAttempted].filter((name) => !toolsCompleted.has(name));
  const groundingFailed = result.ok && (toolsCompleted.size < minimumSuccessfulTools || missingTools.length > 0);
  const groundedResult = groundingFailed
    ? {
        ...result,
        ok: false,
        status: 502,
        data: {
          ...result.data,
          error: "The AI response was not grounded in current admin data. Retry the request.",
        },
      }
    : result;
  await logAiCallEvent({
    tenantId: tenant.id,
    user,
    status: groundedResult.status,
    mode,
    model: GEMINI_MODELS.coach,
    usage: groundedResult.data?.usage,
    extra: {
      hops: groundedResult.hops,
      ...(toolsCompleted.size > 0 ? { tools: [...toolsCompleted] } : {}),
      ...(failedTools.length > 0 ? { failedTools } : {}),
      ...extra,
    },
  });
  return groundedResult;
}

// ---------- admin AI assistant (cohort analyst Q&A) ----------
// "Ask about this cohort" — the admin asks a free-text question, the agent
// calls the same cohort-stats tools the dashboard is built from
// (api/_lib/adminTools.js) and answers in prose/markdown (no course-card
// JSON contract — this is an analyst persona, not the student coach).
// Metered on a SEPARATE budget from the student 10/month cap (checkAdminAiRateLimit).
function adminSystemPrompt(tenant) {
  return [
    `You are a cohort analyst for the "${tenant.name}" programme's admin dashboard.`,
    "Call at least one relevant tool before every answer; for an overview, use both dashboard and institutional signals.",
    "Never invent figures, trends, causes, or student identities. The tools intentionally expose aggregates only.",
    "Cite actual numbers, measurement windows, sample sizes, and computed-at times when tools provide them.",
    "Distinguish a current snapshot from a trend, and an observation from your recommendation.",
    "Prioritize forward demand, regulation risk, curriculum pressure, suggestion quality, and AI budget pressure.",
    "End with the single highest-value next action and name the relevant admin page.",
    "Respond in concise markdown with short bullets. No JSON and no code fences.",
    "If a tool returns no data or an error, state the gap plainly and do not guess.",
  ].join(" ");
}

export async function handleAssistant(req, res, ctx) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db } = ctx;

  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  if (!message) return res.status(400).json({ error: "Missing message" });
  if (message.length > MAX_MESSAGE_CHARS) return res.status(400).json({ error: "Message too large" });

  const budget = await checkAdminAiRateLimit(db, tenant.id);
  if (!budget.ok) return res.status(budget.status).json({ error: budget.error });

  const { tools, toolImpls } = pickAdminTools(ADMIN_TOOL_NAMES, { rulesConfig: tenant.rulesConfig || {} });
  const { ok, status, data, hops } = await runAdminAgent({
    ctx,
    message,
    systemPrompt: adminSystemPrompt(tenant),
    tools,
    toolImpls,
    agentCtx: { tenantId: tenant.id },
    mode: "admin:analyst",
    minimumSuccessfulTools: 1,
  });

  if (!ok) return res.status(status).json({ error: describeAgentFailure(data, status) });

  const answer = (data?.text || "").trim();

  return res.status(200).json({ answer, _hops: hops });
}

// ---------- cohort digest (Phase D: proactive narrative brief) ----------
// Auto-generated brief on the dashboard — the Phase A analyst run with a
// fixed prompt instead of a free-text question, cached on the tenant row
// (digest_cache_text/_at) so a dashboard left open doesn't trigger an LLM
// call on every load. Same TTL pattern as api/coordinator.js's stats cache.
const DIGEST_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const DIGEST_PROMPT =
  "Write a 3-5 item decision brief ranked by urgency. For each item give: signal, evidence, why it matters, and one " +
  "specific next action. Cover forward module demand/capacity, regulation or catalogue risk, suggestion quality, and " +
  "AI budget pressure only where the tools return evidence. Do not describe a snapshot as a trend.";

export async function handleDigest(req, res, ctx) {
  if (req.method !== "GET" && req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db } = ctx;
  // Not on the cached tenant row (register OPEN-31).
  const saved = await getTenantUncached(tenant.id, db);

  const force = req.method === "POST" || req.query?.force === "true";
  const cacheFresh =
    !force && saved.digestCacheAt && Date.now() - new Date(saved.digestCacheAt).getTime() < DIGEST_CACHE_TTL_MS;

  if (cacheFresh && saved.digestCacheText) {
    return res.status(200).json({ digest: saved.digestCacheText, cachedAt: saved.digestCacheAt, cached: true });
  }

  const budget = await checkAdminAiRateLimit(db, tenant.id);
  if (!budget.ok) {
    if (saved.digestCacheText) {
      return res.status(200).json({ digest: saved.digestCacheText, cachedAt: saved.digestCacheAt, cached: true });
    }
    return res.status(budget.status).json({ error: budget.error });
  }

  const { tools, toolImpls } = pickAdminTools(ADMIN_TOOL_NAMES, { rulesConfig: tenant.rulesConfig || {} });
  const { ok, status, data, hops } = await runAdminAgent({
    ctx,
    message: DIGEST_PROMPT,
    systemPrompt: adminSystemPrompt(tenant),
    tools,
    toolImpls,
    agentCtx: { tenantId: tenant.id },
    mode: "admin:digest",
    requiredTools: ["get_dashboard_stats", "get_institution_signals"],
  });

  if (!ok) {
    if (saved.digestCacheText) {
      return res.status(200).json({ digest: saved.digestCacheText, cachedAt: saved.digestCacheAt, cached: true });
    }
    return res.status(status).json({ error: describeAgentFailure(data, status) });
  }

  const digest = (data?.text || "").trim();
  const cachedAt = new Date();

  try {
    await db
      .update(schema.tenants)
      .set({ digestCacheText: digest, digestCacheAt: cachedAt })
      .where(eq(schema.tenants.id, tenant.id));
  } catch (cacheErr) {
    console.error("[/api/admin/digest] cache write failed", cacheErr);
  }

  return res.status(200).json({ digest, cachedAt, cached: false, _hops: hops });
}

// ---------- coach a saved plan (Phase C: admin/advisor coach) ----------
// Runs the same coach the student-facing api/agent.js Mode B runs, but against
// any plan in this tenant — no owner check (hydratePlanForAdvisor), since the
// point is for an admin to coach a student's plan without the student present.
// isAdvisor:true on assembleContext also turns on the cohort COHORT CONTEXT
// block (api/_lib/assembleContext.js) that the student-facing run never sees.
export async function handleCoachPlan(req, res, ctx) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db } = ctx;

  const planId = typeof req.body?.planId === "string" ? req.body.planId.trim() : "";
  if (!planId) return res.status(400).json({ error: "Missing planId" });
  const workflowBlock = guardReviewWorkflowEnabled(ctx);
  if (workflowBlock) return res.status(workflowBlock.status).json({ error: workflowBlock.error });
  const block = guardAdvisorTrack(ctx);
  if (block) return res.status(block.status).json({ error: block.error });

  const budget = await checkAdminAiRateLimit(db, tenant.id);
  if (!budget.ok) return res.status(budget.status).json({ error: budget.error });

  const hydrated = await hydratePlanForAdvisor({ tenant, planId });
  if (!hydrated.ok) return res.status(hydrated.status).json({ error: hydrated.error });
  // `ownerCtx` is everything hydratePlanForAdvisor resolved from the plan's
  // OWNER that both the prompt and the tools need: completedCredits,
  // completedCodes, periodCount, splitCourseCodes, offset (plus an inert `ok`
  // and a `tenantId` the explicit fields below override).
  //
  // A rest-spread rather than a hand-written field list, because a
  // hand-written list is what caused the bug this replaces: the list here
  // named four fields and dropped four others, twice in the same file.
  const { plan, rulesConfig, allCourses, intent, ...ownerCtx } = hydrated;
  // `intent.trackCode`, NOT `plan.trackCode`: `plan` is destructured above as
  // the ARRAY of plan entries, so `plan.trackCode` is always undefined and this
  // gate rejected every track-restricted advisor regardless of the student's
  // actual track. Fail-closed, so it read as "working" — an advisor simply
  // could not coach anyone. The plan's track lives on `intent`, which is where
  // the identical gate in recovery.js:133 reads it.
  if (ctx.role === "advisor" && ctx.trackCode && intent?.trackCode !== ctx.trackCode) {
    return res.status(403).json({ error: "Access denied" });
  }

  const assembled = await assembleContext({
    // Spread first so the explicit fields below win on any overlap.
    //
    // Every one of these was dropped here until 2026-09-08, so the advisor's
    // coach was briefed on a different student than the student's own coach
    // (api/_lib/agentHandler.js:606 passes the same set). periodCount: a
    // part-time TUM plan is 8 semesters, and at the default 4 the advisor is
    // briefed on a plan whose second half does not exist. offset: a February
    // student's offerings renumbered into a September student's columns.
    // completedCredits/completedCodes: imported progress, which changes both
    // the EC totals and which prereqs already count as satisfied.
    ...ownerCtx,
    tenantId: tenant.id,
    plan,
    rulesConfig,
    allCourses,
    intent,
    isAdvisor: true,
  });

  // adminTools.js redefines a few tool names that also exist in agentTools.js —
  // the provider rejects duplicate names, so drop cohort tools the coach set already provides.
  const coach = pickTools(COACH_TOOL_NAMES);
  const cohort = pickAdminTools(
    ADMIN_TOOL_NAMES.filter((name) => !COACH_TOOL_NAMES.includes(name) && name !== "get_institution_signals")
  );

  const { ok, status, data, hops } = await runAdminAgent({
    ctx,
    message: `Review this student's saved plan and suggest specific elective courses (with codes) that would help them progress.${COACH_OUTPUT_INSTRUCTION}`,
    systemPrompt: contextToPromptBlocks(assembled),
    tools: [...coach.tools, ...cohort.tools],
    toolImpls: { ...coach.toolImpls, ...cohort.toolImpls },
    // The SAME owner context the system prompt above was built from. The coach
    // tool set is every agent tool (COACH_TOOL_NAMES, agentTools.js:448), and
    // those tools read ctx.periodCount, ctx.offset and completedCreditsOf(ctx)
    // to recompute the very quantities the prompt already states. Give the
    // prompt the owner's values and the tools the defaults and the two
    // contradict each other inside one context window -- exactly the failure
    // api/_lib/agentHandler.js:745-758 documents having already fixed on the
    // student path.
    agentCtx: { ...ownerCtx, tenantId: tenant.id, plan, rulesConfig, allCourses, intent: assembled.intent },
    mode: "admin:coach",
    extra: { planId },
  });

  if (!ok) return res.status(status).json({ error: describeAgentFailure(data, status) });

  const parsed = parseCoachJson(data) || {};
  const courses = Array.isArray(parsed.courses) ? parsed.courses : [];

  return res.status(200).json({ reasoning: parsed.reasoning || "", courses, _hops: hops });
}
