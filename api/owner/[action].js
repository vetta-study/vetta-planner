// /api/owner/[action] — Owner-only cross-tenant Command Center hub.
//
// Single Vercel Function, same consolidated-router pattern as
// api/admin/[action].js, dispatching on the `action` query param. GET-only —
// this is a read-only v1 (docs/archive/owner-command-center-plan.md NOT-in-scope).
//
//   GET /api/owner/overview      → platform KPI strip
//   GET /api/owner/tenants       → tenant roster (deep-links into /admin/<slug>)
//   GET /api/owner/ai-usage      → AI spend/cache/volume trends
//   GET /api/owner/flags         → per-tenant feature-flag matrix
//   GET /api/owner/incidents     → cross-tenant incident feed (no `samples`)
//   GET /api/owner/rate-limits   → per-tenant rate_limited hit counts
//
// Auth: PLATFORM_OWNER_EMAILS env allowlist + a Clerk-VERIFIED email (never
// the unverified `users.email` DB column) — see api/_lib/ownerAuth.js. This
// is deliberately NOT a DB role: it can never be granted via any tenant's
// admin UI. Every query in api/_lib/ownerStats.js runs cross-tenant and
// returns AGGREGATES ONLY, never per-student rows.

import { readFileSync } from "node:fs";
import { PRICES_AS_OF } from "../_lib/aiPricing.js";
import { handleCorsAndMethod } from "../_lib/auth.js";
import {
  getAcquisitionTiles,
  getAiTiles,
  getEngagementTiles,
  getFunnelF1,
  getFunnelF2,
  getFunnelF3,
  getFunnelF4,
  getPlanTiles,
  getQualityTiles,
  getRetentionTiles,
  getReviewTiles,
} from "../_lib/ownerAnalytics.js";
import { parseOwnerEmails, requireOwner as requireOwnerShared } from "../_lib/ownerAuth.js";
import {
  getActiveIdentityCounts,
  getAiUsageThisMonth,
  getDailyAiUsage,
  getDbSizeBytes,
  getFeatureFlagsByTenant,
  getIncidentsCrossTenant,
  getMonthOverMonth,
  getOpenIncidentCount,
  getPlatformTotals,
  getRateLimitHitsByTenant,
  getTenantRoster,
} from "../_lib/ownerStats.js";
import { reportIncident } from "../_lib/withErrorHandler.js";

const OWNER_EMAILS = parseOwnerEmails(process.env.PLATFORM_OWNER_EMAILS);

// Static, tiny, read once per cold start — no need to re-read per request.
let _appVersion = null;
function getAppVersion() {
  if (_appVersion !== null) return _appVersion;
  try {
    _appVersion = readFileSync(new URL("../../VERSION", import.meta.url), "utf-8").trim();
  } catch {
    _appVersion = "unknown";
  }
  return _appVersion;
}

// Owner gate: signed-in + PLATFORM_OWNER_EMAILS configured + Clerk-verified
// email on that allowlist. Shared with api/owner/growth.js — see
// api/_lib/ownerAuth.js's requireOwner doc comment for the full rationale
// (503-not-fallback on a Clerk-fetch failure, since this router's entire
// surface is owner-only).
function requireOwner(req, res) {
  return requireOwnerShared(req, res, OWNER_EMAILS);
}

// Per-warm-instance response cache: the hub's aggregates are identical for
// every legitimate request (no per-caller variance), so a 60s TTL means a
// signed-in non-owner repeatedly probing /api/owner costs one memoized Clerk
// check (see ownerAuth.js) rather than repeated cross-tenant scans, and a
// dashboard left open costs one query burst per minute, not per page-load.
const CACHE_TTL_MS = 60_000;
const _cache = new Map(); // action -> {promise, at}
// Caches the in-flight PROMISE, not just the resolved value — two concurrent
// cold requests for the same action used to both trigger a full recompute
// (the second arrives before the first's `await compute()` returns and finds
// nothing cached yet). Callers already `await` this return value, so a
// pending vs. resolved promise is transparent to them. A rejected compute is
// evicted immediately rather than cached for the rest of the TTL, so the next
// call retries instead of replaying the same failure.
async function withCache(action, compute) {
  const cached = _cache.get(action);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.promise;
  const promise = compute();
  _cache.set(action, { promise, at: Date.now() });
  promise.catch(() => _cache.delete(action));
  return promise;
}

// ---------- overview ----------
async function handleOverview(req, res, { db }) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const data = await withCache("overview", async () => {
    const [totals, plansMoM, newUsersMoM, activeUsers, aiUsage, dbSizeBytes, openIncidents] = await Promise.all([
      getPlatformTotals(db),
      getMonthOverMonth(db, "plans"),
      getMonthOverMonth(db, "users"),
      getActiveIdentityCounts(db),
      getAiUsageThisMonth(db),
      getDbSizeBytes(db),
      getOpenIncidentCount(db),
    ]);
    return {
      ...totals,
      plansMoM,
      newUsersMoM,
      activeUsers,
      aiSpendMonthUsd: aiUsage.aiSpendMonthUsd,
      aiTokensMonth: aiUsage.aiTokensMonth,
      aiCallsMonth: aiUsage.aiCallsMonth,
      dbSizeBytes,
      openIncidents,
      appVersion: getAppVersion(),
      pricesAsOf: PRICES_AS_OF,
    };
  });
  return res.status(200).json(data);
}

// ---------- tenants ----------
async function handleTenants(req, res, { db }) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const data = await withCache("tenants", () => getTenantRoster(db));
  return res.status(200).json({ tenants: data });
}

// ---------- ai-usage ----------
async function handleAiUsage(req, res, { db }) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const data = await withCache("ai-usage", async () => {
    const [month, daily] = await Promise.all([getAiUsageThisMonth(db), getDailyAiUsage(db)]);
    return { ...month, daily, pricesAsOf: PRICES_AS_OF };
  });
  return res.status(200).json(data);
}

// ---------- flags ----------
async function handleFlags(req, res, { db }) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const data = await withCache("flags", () => getFeatureFlagsByTenant(db));
  return res.status(200).json({ tenants: data });
}

// ---------- incidents ----------
async function handleIncidents(req, res, { db }) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const data = await withCache("incidents", () => getIncidentsCrossTenant(db, 50));
  return res.status(200).json({ incidents: data });
}

// ---------- rate-limits ----------
async function handleRateLimits(req, res, { db }) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const data = await withCache("rate-limits", () => getRateLimitHitsByTenant(db));
  return res.status(200).json({ tenants: data });
}

// ---------- analytics ----------
// docs/archive/owner-analytics-dashboard-plan.md: the 25-tile weekly dashboard
// + 4 funnels, grouped exactly as analytics-spec.md §10's emoji sections.
// Each entry below is one Promise.allSettled group — this action alone fans
// out to roughly 25 db.execute calls, so a single bad query must not 500 the
// other groups (the 2026-07-27 / 7c4b260 incident shape, amplified). A
// rejected group renders as { error: "unavailable" } on its section instead.
const ANALYTICS_GROUPS = [
  ["acquisition", (db) => getAcquisitionTiles(db)],
  [
    "engagement",
    // Tile 5 (stickiness = DAU/MAU) reuses ownerStats.js's
    // getActiveIdentityCounts rather than a new query — its 1d/30d windows
    // already match what this tile needs.
    async (db) => {
      const [tiles, identity] = await Promise.all([getEngagementTiles(db), getActiveIdentityCounts(db)]);
      return { ...tiles, stickiness: identity.mau > 0 ? identity.dau / identity.mau : null };
    },
  ],
  ["plans", (db) => getPlanTiles(db)],
  ["ai", (db) => getAiTiles(db)],
  ["review", (db) => getReviewTiles(db)],
  ["retention", (db) => getRetentionTiles(db)],
  ["quality", (db) => getQualityTiles(db)],
  ["funnelF1", (db) => getFunnelF1(db)],
  ["funnelF2", (db) => getFunnelF2(db)],
  ["funnelF3", (db) => getFunnelF3(db)],
  ["funnelF4", (db) => getFunnelF4(db)],
];

async function handleAnalytics(req, res, { db }) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const data = await withCache("analytics", async () => {
    const results = await Promise.allSettled(ANALYTICS_GROUPS.map(([, fn]) => fn(db)));
    const out = {};
    results.forEach((result, i) => {
      const [key] = ANALYTICS_GROUPS[i];
      if (result.status === "fulfilled") {
        out[key] = result.value;
        return;
      }
      out[key] = { error: "unavailable" };
      console.error(`[/api/owner/[action]] analytics group "${key}" failed`, result.reason);
      reportIncident(result.reason, req, "backend").catch((reportErr) =>
        console.error("[/api/owner/[action]] failed to report analytics incident", reportErr)
      );
    });
    return out;
  });
  return res.status(200).json(data);
}

const HANDLERS = {
  overview: handleOverview,
  tenants: handleTenants,
  "ai-usage": handleAiUsage,
  flags: handleFlags,
  incidents: handleIncidents,
  "rate-limits": handleRateLimits,
  analytics: handleAnalytics,
};

export default async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["GET", "OPTIONS"])) return;

  try {
    const action = req.query?.action;
    const fn = HANDLERS[action];
    if (!fn) return res.status(404).json({ error: `Unknown owner action: ${action}` });

    const ctx = await requireOwner(req, res);
    if (!ctx) return; // requireOwner already responded

    return await fn(req, res, ctx);
  } catch (err) {
    console.error("[/api/owner/[action]]", err);
    await reportIncident(err, req, "backend");
    return res.status(500).json({ error: "Internal server error" });
  }
}
