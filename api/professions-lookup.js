// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// POST /api/professions-lookup — { tenant, name }
// GET  /api/professions-lookup?tenant=&code= — cache-only read, zero AI, zero quota
//
// The "About You" career-ambition picker only offers a hardcoded list
// (src/data/professions.js). This endpoint answers an off-list ambition
// (e.g. "astronaut") with a tool-calling agent (api/_lib/professionAgent.js)
// over the EU ESCO occupation/skill taxonomy + Arbeitsagentur Jobsuche
// (German federal job board) — real, citable, no-auth sources — with a
// Gemini google_search fallback. Per-skill provenance is enforced in code
// (professionAgent.js's validateAndTagProfile), not trusted from the model's
// claim. Results are cached in the `professions` table
// (source: 'agent_verified' | 'agent_estimate') so a repeat request for the
// same (normalized) name, or a near-duplicate that resolves to the same ESCO
// occupation, never re-runs the agent.
//
// GET exists so a device that lost its localStorage-only customProfession
// state (see src/App.jsx's customProfession/findProfession) can re-fetch a
// previously-looked-up row by code without spending any quota.
//
// Both methods require a signed-in user (401 otherwise) since 2026-09-23.

import { and, eq } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { addUsage } from "./_lib/agentLoop.js";
import { GEMINI_MODELS, parseModelJson } from "./_lib/aiProvider.js";
import {
  checkAiRateLimit,
  guardTenantBudget,
  logAiCallEvent,
  logGuardRejection,
  resolveTenantId,
} from "./_lib/aiRequestGuard.js";
import { getOrCreateUser, handleCorsAndMethod } from "./_lib/auth.js";
import { logServerEvent } from "./_lib/logServerEvent.js";
import { runProfessionAgent, validateAndTagProfile } from "./_lib/professionAgent.js";
import { pickProfessionTools } from "./_lib/professionTools.js";
import { getTenant } from "./_lib/tenant.js";
import { reportIncident, withErrorHandler } from "./_lib/withErrorHandler.js";

const MAX_NAME_CHARS = 80;
// Separate, smaller budget from the planner's suggestion cap (RATE_LIMIT_PER_MONTH) —
// this is a one-off lookup per unique ambition, not a per-session suggestion loop.
const MONTHLY_CAP = Number(process.env.AI_PROFESSION_LOOKUP_MONTHLY_CAP) || 10;
// A stale posting count is worse than none — Arbeitsagentur postings churn,
// unlike the ESCO taxonomy (stable, never re-checked).
const POSTINGS_TTL_MS = 30 * 24 * 3600_000;

function slugifyCode(name) {
  return name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
}

// Superset of the pre-agent shape: code/name/category/desc/skills/source/
// sourceUrls keep their original types so the old frontend (if a rollback
// ever needs it) still works unmodified; everything else is additive.
function shapeRow(row) {
  const skills = Array.isArray(row.skills) ? row.skills : [];
  const rawSourceUrls = row.sourceUrls || null;
  // Legacy rows stored sourceUrls as string[] (Gemini grounding citation
  // URLs); normalize to the new {type,title,url}[] shape so the frontend has
  // one shape to render regardless of when the row was created.
  const sourceUrls = Array.isArray(rawSourceUrls)
    ? rawSourceUrls.map((u) => (typeof u === "string" ? { type: "web", title: "", url: u } : u))
    : rawSourceUrls;
  const postingsStale =
    row.postingsCount != null && row.postingsCheckedAt
      ? Date.now() - new Date(row.postingsCheckedAt).getTime() > POSTINGS_TTL_MS
      : false;
  return {
    code: row.code,
    name: row.name,
    category: row.category || "custom",
    desc: row.desc || "",
    skills,
    source: row.source,
    sourceUrls,
    skillsMeta: row.skillsMeta || null,
    escoUri: row.escoUri || null,
    postingsCount: postingsStale ? null : (row.postingsCount ?? null),
    postingsStale,
    i18n: row.i18n || null,
  };
}

// Explicit so the in-flight slot TTL (aiRequestGuard.js AI_INFLIGHT_TTL_MS)
// provably outlives a POST: the agent's 50 s deadline starts only after the
// cache probes and the ESCO dedupe (≤ 6 s), plus the persist afterwards.
// Literal on purpose (Vercel reads it statically); professions-lookup.test.js
// asserts it never exceeds AI_ROUTE_MAX_DURATION_S.
export const config = { maxDuration: 70 };

async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["POST", "GET", "OPTIONS"])) return;

  // Sign-in is mandatory. Auth errors propagate to withErrorHandler (500 + incident).
  const user = await getOrCreateUser(req);
  if (!user) return res.status(401).json({ error: "Sign-in required" });

  if (req.method === "GET") return handleGet(req, res);
  return handlePost(req, res, user);
}

// Pure cache read — signed-in only (checked in handler), no rate
// limit (nothing to meter), no AI call. Fixes the fresh-device gap where a
// custom profession lived only in localStorage (usePlanSync.js syncs
// ambitionCode only) and vanished on a new device.
async function handleGet(req, res) {
  try {
    const slug = typeof req.query?.tenant === "string" ? req.query.tenant : null;
    const code = typeof req.query?.code === "string" ? req.query.code.toUpperCase().slice(0, 32) : null;
    if (!slug || !code) return res.status(400).json({ error: "Missing tenant or code" });

    const tenant = await getTenant(slug);
    if (!tenant) return res.status(400).json({ error: "Unknown tenant" });

    const db = getDb();
    const [existing] = await db
      .select()
      .from(schema.professions)
      .where(and(eq(schema.professions.tenantId, tenant.id), eq(schema.professions.code, code)))
      .limit(1);
    if (!existing) return res.status(404).json({ error: "Not found" });
    return res.status(200).json(shapeRow(existing));
  } catch (err) {
    console.error("[/api/professions-lookup GET]", err);
    await reportIncident(err, req, "ai").catch(() => {});
    return res.status(500).json({ error: "Internal server error" });
  }
}

async function handlePost(req, res, user) {
  // Pure input checks run before the guard, so a malformed request never takes
  // an in-flight slot (OPEN-32) or touches the cap counts.
  const rawName = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (!rawName) return res.status(400).json({ error: "Missing name" });
  if (rawName.length > MAX_NAME_CHARS) return res.status(400).json({ error: "Name too long" });
  const code = slugifyCode(rawName);
  if (!code) return res.status(400).json({ error: "Invalid name" });

  const guard = await checkAiRateLimit(req, user, {
    mode: "profession_lookup",
    authedMonthlyCap: MONTHLY_CAP,
  });
  if (!guard.ok) {
    await logGuardRejection(req, user, guard, "profession_lookup");
    return res.status(guard.status).json({ error: guard.error });
  }
  // In-flight slot reserved by the guard (OPEN-32) — released right after the
  // ai_call row is written, or before any other response; `finally` is the
  // backstop (a release queued after res.end can be lost to an instance freeze).
  const releaseSlot = guard.release ?? (async () => {});
  try {
    const tenantId = await resolveTenantId(req, user);
    if (!tenantId) {
      await releaseSlot();
      return res.status(400).json({ error: "Unknown or missing tenant" });
    }

    const budgetBlock = await guardTenantBudget(tenantId);
    if (budgetBlock) {
      await releaseSlot();
      return res.status(budgetBlock.status).json({ error: budgetBlock.error });
    }

    const db = getDb();
    const tenant = await getTenant(req.body?.tenant);
    // Bilingual EN/DE toggle is config-driven (feature_flags.bilingualDe),
    // not tied to a hardcoded tenant slug — see src/lib/tenantFlags.js's
    // _bilingualDe for the client-side equivalent.
    const locale = tenant?.featureFlags?.bilingualDe ? "de" : "en";

    // Cache probe A — exact-normalized-code match. AI-free.
    const [existing] = await db
      .select()
      .from(schema.professions)
      .where(and(eq(schema.professions.tenantId, tenantId), eq(schema.professions.code, code)))
      .limit(1);
    if (existing) {
      await releaseSlot();
      return res.status(200).json(shapeRow(existing));
    }

    const startedAt = Date.now();
    const deadlineMs = startedAt + 50_000;

    const requestBudgets = { grounded: 1, external: 10 };
    const requestSpent = { grounded: 0, external: 0 };
    // Evidence is request-scoped, NOT per-attempt — it must share the same
    // lifetime as the budget that paid for it. Budgets are deliberately
    // per-request (a retry must not buy itself 10 more external calls), so
    // resetting evidence per attempt while carrying the spend forward made a
    // retry structurally unable to succeed: professionTools.js refuses to
    // spend once `spent >= budgets`, so nothing could be re-gathered, and
    // validateAndTagProfile then had no evidence to verify the model's claims
    // against — every skill demoted, profile unusable, a guaranteed 502 after
    // burning a whole extra agent run. Carrying it forward also means a retry
    // starts from the facts attempt 1 already paid for. Safe to accumulate:
    // escoSkills/escoUris/escoFetchedUris are Sets, escoOccupations/
    // postingCounts are Maps keyed by uri/query, and validateAndTagProfile
    // dedupes `sources` by URL.
    const requestEvidence = {
      escoSkills: new Set(),
      escoUris: new Set(),
      escoFetchedUris: new Set(),
      escoOccupations: new Map(),
      postingText: "",
      postingCounts: new Map(),
      sources: [],
    };
    // groundedUsage stays per-attempt: it's summed into totalUsage after each
    // attempt, so a shared object would double-count the same billed tokens.
    const createAttemptContext = () => ({
      tenantId,
      db,
      locale,
      deadlineMs,
      budgets: requestBudgets,
      spent: requestSpent,
      evidence: requestEvidence,
      groundedUsage: null,
      _courses: null,
    });

    // Cache probe B — free ESCO-URI dedupe. If the top ESCO hit for this name
    // already backs a row for this tenant under a different code (e.g.
    // "astronaut" already resolved from "spacecraft pilot"), reuse it instead
    // of spending a whole agent run.
    const { toolImpls: dedupeImpls } = pickProfessionTools(["esco_search_occupation"]);
    const dedupeResult = await dedupeImpls.esco_search_occupation({ query: rawName }, createAttemptContext());
    const topCandidate = dedupeResult?.results?.[0];
    const normalizedInput = rawName.trim().toLocaleLowerCase();
    const candidateLabels = [topCandidate?.title, ...(topCandidate?.altLabels || [])]
      .filter(Boolean)
      .map((label) => String(label).trim().toLocaleLowerCase());
    // ESCO search is fuzzy. Reuse a cached occupation only when the student's
    // input exactly matches the returned title/alias; otherwise let the agent
    // inspect the candidate instead of silently persisting a possibly-wrong hit.
    const topUri = candidateLabels.includes(normalizedInput) ? topCandidate?.uri : null;
    if (topUri) {
      const [aliasHit] = await db
        .select()
        .from(schema.professions)
        .where(and(eq(schema.professions.tenantId, tenantId), eq(schema.professions.escoUri, topUri)))
        .limit(1);
      if (aliasHit) {
        const [inserted] = await db
          .insert(schema.professions)
          .values({
            tenantId,
            code,
            name: rawName,
            category: aliasHit.category,
            desc: aliasHit.desc,
            skills: aliasHit.skills,
            source: aliasHit.source,
            sourceUrls: aliasHit.sourceUrls,
            skillsMeta: aliasHit.skillsMeta,
            escoUri: aliasHit.escoUri,
            postingsCount: aliasHit.postingsCount,
            postingsCheckedAt: aliasHit.postingsCheckedAt,
            i18n: aliasHit.i18n,
          })
          .onConflictDoNothing({ target: [schema.professions.tenantId, schema.professions.code] })
          .returning();
        if (inserted) {
          await releaseSlot();
          return res.status(200).json(shapeRow(inserted));
        }
      }
    }

    let agentResult;
    let parsed;
    let ctx = null;
    let totalUsage = null;
    let totalHops = 0;
    // Gemini occasionally returns an empty/truncated final turn (no JSON at all) —
    // a code/prompt bug would reproduce every time; this doesn't (~25-30% per-attempt
    // rate observed live), so bounded retries on a genuine parse failure (never on a
    // deliberate {"error":...} answer) absorb the flake instead of failing the lookup.
    const MAX_ATTEMPTS = 3;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const attemptCtx = createAttemptContext();
      ctx = attemptCtx;
      try {
        agentResult = await runProfessionAgent({ rawName, ctx: attemptCtx, deadlineMs, tenantName: tenant?.name });
      } catch (err) {
        console.error("[/api/professions-lookup] agent run threw:", err);
        agentResult = null;
      }
      totalUsage = addUsage(totalUsage, addUsage(agentResult?.data?.usage ?? null, attemptCtx.groundedUsage));
      totalHops += agentResult?.hops ?? 0;
      if (!agentResult?.ok) break; // hard failure (auth/config/deadline) — retrying won't help
      parsed = parseModelJson(agentResult.data.text);
      if (parsed) break;
      if (attempt < MAX_ATTEMPTS - 1) {
        console.warn(
          `[/api/professions-lookup] empty/unparseable model output, retry ${attempt + 1}/${MAX_ATTEMPTS - 1}`
        );
      }
    }

    if (!agentResult?.ok) {
      await logAiCallEvent({
        tenantId,
        user,
        status: agentResult?.status ?? 0,
        mode: "profession_lookup",
        model: GEMINI_MODELS.coach,
        usage: totalUsage,
        extra: {
          hops: totalHops,
          grounded_requests: requestSpent.grounded,
          external_requests: requestSpent.external,
          escoOk: false,
          postingsOk: false,
        },
      });
      await releaseSlot();
      return res.status(502).json({ error: "Lookup failed, please try again" });
    }

    const tagged = validateAndTagProfile(parsed, ctx.evidence);
    const skills = tagged?.profile?.skills || [];
    const desc = tagged?.profile?.desc || "";
    const profileIsUsable = !!tagged && skills.length > 0 && !!desc;

    await logAiCallEvent({
      tenantId,
      user,
      status: profileIsUsable ? 200 : 502,
      mode: "profession_lookup",
      model: GEMINI_MODELS.coach,
      usage: totalUsage,
      extra: {
        hops: totalHops,
        grounded_requests: requestSpent.grounded,
        external_requests: requestSpent.external,
        escoOk: ctx.evidence.escoSkills.size > 0,
        postingsOk: ctx.evidence.postingText.trim().length > 0,
        demotions: tagged?.demotions ?? null,
      },
    });
    await releaseSlot();

    if (!profileIsUsable) {
      return res.status(502).json({ error: "Couldn't generate a profile for that ambition, try rephrasing" });
    }

    const { profile } = tagged;
    const skillNames = skills.map((s) => s.name);
    const skillNamesDe = skills.every((s) => s.nameDe) ? skills.map((s) => s.nameDe) : null;
    const i18n =
      locale === "de" && (profile.nameDe || profile.descDe || skillNamesDe)
        ? { de: { name: profile.nameDe || rawName, desc: profile.descDe || desc, skills: skillNamesDe || skillNames } }
        : null;

    const [inserted] = await db
      .insert(schema.professions)
      .values({
        tenantId,
        code,
        name: rawName,
        category: profile.category,
        desc,
        skills: skillNames,
        source: profile.source,
        sourceUrls: profile.sources,
        skillsMeta: skills,
        escoUri: profile.escoUri,
        postingsCount: profile.postings?.count ?? null,
        postingsCheckedAt: profile.postings ? new Date() : null,
        i18n,
      })
      .onConflictDoUpdate({
        target: [schema.professions.tenantId, schema.professions.code],
        set: {
          name: rawName,
          category: profile.category,
          desc,
          skills: skillNames,
          source: profile.source,
          sourceUrls: profile.sources,
          skillsMeta: skills,
          escoUri: profile.escoUri,
          postingsCount: profile.postings?.count ?? null,
          postingsCheckedAt: profile.postings ? new Date() : null,
          i18n,
        },
      })
      .returning();

    logServerEvent({
      type: "custom_ambition_added",
      tenantId,
      userId: user?.id || null,
      clerkId: user?.clerkId || null,
      payload: { name: rawName, code, source: profile.source, escoUri: profile.escoUri },
    });

    return res.status(200).json(shapeRow(inserted));
  } catch (err) {
    await releaseSlot();
    console.error("[/api/professions-lookup]", err);
    await reportIncident(err, req, "ai").catch(() => {});
    return res.status(500).json({ error: "Internal server error" });
  } finally {
    await releaseSlot();
  }
}

export default withErrorHandler(handler, { scope: "ai" });
