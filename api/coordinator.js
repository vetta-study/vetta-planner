// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// GET /api/coordinator?tenant=<slug>&token=<token>
//   (or the same token as `Authorization: Bearer <token>` — see bearerToken())
//
// Public, token-gated read-only aggregate dashboard for program coordinators.
// No Clerk auth — access is controlled by a per-tenant rotating token issued
// from the admin panel (see api/admin/[action].js → coordinator-token).
// Every response is Cache-Control: no-store, private, and every successful
// fetch writes a coordinator_viewed events row (both views), while a
// cohort-view fetch additionally writes a coordinator_cohort_access row. The
// token names a tenant, not a person, so those rows are the only record that a
// given link was used at all. They are NOT interchangeable and must not be
// summed: coordinator_viewed is the usage metric, coordinator_cohort_access is
// the audit trail for the one view that discloses student PII.
// Results are cached on the tenant row (coordinator_cache_json/_at) and
// recomputed at most once per CACHE_TTL_MS so a dashboard left open doesn't
// re-run aggregate queries on every poll.

import { eq } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { TENANT_COLUMNS } from "../db/columns.js";
import { hashClientIp } from "./_lib/anonId.js";
import { noSubmissionFlag } from "./_lib/atRiskFlags.js";
import { handleCorsAndMethod } from "./_lib/auth.js";
import { tokenFingerprint, verifyCoordinatorToken } from "./_lib/coordinatorAuth.js";
import { computeCohortStats, computeCoordinatorStats } from "./_lib/coordinatorStats.js";
import { logServerEvent } from "./_lib/logServerEvent.js";
import { isValidTenantSlug } from "./_lib/rateLimit.js";
import { withErrorHandler } from "./_lib/withErrorHandler.js";

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour for aggregate view
const COHORT_CACHE_TTL_MS = 5 * 60 * 1000; // 5 min for cohort view (includes PII)

// In-memory cohort cache (short TTL, not persisted to DB).
// Keyed by tenantId. Invalidated after COHORT_CACHE_TTL_MS.
const _cohortCache = new Map(); // tenantId -> { data, computedAt }

// In-memory rate limit per IP, same pattern as api/analytics.js — this is a
// public, unauthenticated endpoint so it needs a coarse abuse guard even
// though the token itself is high-entropy.
const _rateMap = new Map(); // ip -> { count, resetAt }
const RATE_WINDOW_MS = 10 * 60 * 1000; // 10 min
const RATE_LIMIT = 60;

function rateLimitOk(ip) {
  const now = Date.now();
  const bucket = _rateMap.get(ip);
  if (!bucket || bucket.resetAt < now) {
    _rateMap.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (bucket.count >= RATE_LIMIT) return false;
  bucket.count++;
  return true;
}

// Extracts `Authorization: Bearer <token>`, or null when absent/malformed.
// Purely additive: ?token= still works, because every coordinator link issued
// so far carries the token in the query string and breaking them would lock
// real coordinators out of a live dashboard. The header WINS when both are
// present — it is the channel that stays out of browser history, referrer
// headers, and proxy access logs, so a caller that went to the trouble of
// sending it must never be silently downgraded to whatever value a stale
// bookmarked query string still carries.
function bearerToken(req) {
  const raw = req.headers?.authorization || "";
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match ? match[1].trim() : null;
}

async function handler(req, res) {
  // First statement in the handler, deliberately ahead of the CORS/OPTIONS
  // short-circuit and outside the try — so the 405/OPTIONS replies inside
  // handleCorsAndMethod, every gate rejection below, and withErrorHandler's
  // generic 500 all carry it too. `private` blocks shared caches (CDN,
  // corporate proxy) and `no-store` blocks the browser's own disk cache: the
  // cohort view returns student names and emails against a token embedded in
  // the URL, which is precisely the combination that turns a cached response
  // into a PII leak on a shared or seized machine.
  res.setHeader("Cache-Control", "no-store, private");
  if (handleCorsAndMethod(req, res, ["GET", "OPTIONS"])) return;
  try {
    const ip = req.headers["x-forwarded-for"]?.split(",")[0].trim() || req.socket?.remoteAddress || "unknown";
    if (!rateLimitOk(ip)) {
      return res.status(429).json({ error: "Too many requests" });
    }

    const { tenant: slug } = req.query || {};
    // Header first, query string as the compatibility fallback (see bearerToken).
    const token = bearerToken(req) || req.query?.token;

    if (!isValidTenantSlug(slug)) return res.status(400).json({ error: "Invalid tenant" });
    if (!token || typeof token !== "string") return res.status(401).json({ error: "Missing token" });

    const db = getDb();
    const [tenant] = await db.select(TENANT_COLUMNS).from(schema.tenants).where(eq(schema.tenants.slug, slug)).limit(1);
    if (!tenant) return res.status(404).json({ error: "Tenant not found" });

    if (!tenant.coordinatorEnabled) {
      return res.status(403).json({ error: "Coordinator dashboard not enabled for this tenant" });
    }
    if (!verifyCoordinatorToken(tenant, token)) {
      return res.status(401).json({ error: "Invalid or expired token" });
    }

    const view = req.query?.view === "cohort" ? "cohort" : "aggregate";

    // docs/analytics-spec.md §8 kill threshold ("< 1/week → cut"). Fired on
    // BOTH views so it is a complete usage count for this route — the
    // aggregate view previously logged nothing at all, which made the
    // threshold unevaluable rather than merely imprecise.
    //
    // Do NOT sum coordinator_viewed and coordinator_cohort_access: a cohort
    // fetch writes one of each. coordinator_viewed is the usage metric;
    // coordinator_cohort_access stays the separate PII-disclosure audit trail
    // and is deliberately not replaced by this.
    //
    // Same non-PII payload discipline as the audit row: fingerprint and IP
    // hash, never the raw token and never a student. Those two are what let
    // you tell one coordinator refreshing from five coordinators using it,
    // which is the actual question behind the threshold.
    const logView = (extra) => {
      try {
        logServerEvent({
          db,
          type: "coordinator_viewed",
          tenantId: tenant.id,
          userId: null,
          payload: {
            view,
            tenantSlug: tenant.slug,
            tokenFingerprint: tokenFingerprint(token),
            ipHash: hashClientIp(ip),
            ...extra,
          },
        });
      } catch (logErr) {
        console.warn("[/api/coordinator] usage log failed:", logErr.message);
      }
    };

    if (view === "cohort") {
      const cached = _cohortCache.get(tenant.id);
      let cohort = cached && Date.now() - cached.computedAt < COHORT_CACHE_TTL_MS ? cached.data : null;

      if (!cohort) {
        cohort = await computeCohortStats(db, tenant);
        // Annotate per-row no-submission flag using the tenant's semester start.
        const semesterStartAt = tenant.semesterStartAt;
        if (semesterStartAt) {
          cohort.rows = cohort.rows.map((r) => ({
            ...r,
            flags: {
              ...r.flags,
              noSubmission: noSubmissionFlag(semesterStartAt, r.submittedAt),
            },
          }));
        }
        cohort.summary.semesterStartAt = semesterStartAt || null;
        _cohortCache.set(tenant.id, { data: cohort, computedAt: Date.now() });
      }

      // Access audit. The cohort view is the one response on this route that
      // carries student PII, and the token names a tenant rather than a
      // person, so this events row is the ONLY evidence that a given link was
      // used and how much of the roster it disclosed. Logged on cache hits
      // too — the access happened regardless of where the bytes came from.
      // Fingerprint + IP hash only: the raw token would let any events reader
      // replay the dashboard, and a student email or name would copy the very
      // PII we are auditing into the audit trail. The timestamp is the row's
      // own events.created_at (defaults to now()). Wrapped because a logging
      // failure must never break a coordinator's dashboard — logServerEvent is
      // fire-and-forget past this point, but its db.insert call site is not.
      try {
        logServerEvent({
          db,
          type: "coordinator_cohort_access",
          tenantId: tenant.id,
          userId: null,
          payload: {
            view: "cohort",
            tenantSlug: tenant.slug,
            tokenFingerprint: tokenFingerprint(token),
            ipHash: hashClientIp(ip),
            rowCount: cohort.rows.length,
          },
        });
      } catch (logErr) {
        console.warn("[/api/coordinator] access audit log failed:", logErr.message);
      }

      // at_risk_count is the spec's proxy for "alerts opened" — the flags are
      // passive on screen, so a view is the only signal that anyone saw them.
      // It is computable ONLY here: at-risk flags live on cohort rows and the
      // aggregate view never computes them, so aggregate rows carry null
      // rather than a zero that would read as "no students at risk".
      logView({
        rowCount: cohort.rows.length,
        atRiskCount: cohort.rows.filter((r) => Object.values(r.flags || {}).some(Boolean)).length,
      });

      return res.status(200).json({ tenant: { name: tenant.name, slug: tenant.slug }, cohort });
    }

    const cacheFresh =
      tenant.coordinatorCacheAt && Date.now() - new Date(tenant.coordinatorCacheAt).getTime() < CACHE_TTL_MS;
    let stats = cacheFresh ? tenant.coordinatorCacheJson : null;
    // Not the same as cacheFresh: a fresh-but-empty cache row still recomputes.
    let servedFromCache = true;

    if (!stats || Object.keys(stats).length === 0) {
      servedFromCache = false;
      stats = await computeCoordinatorStats(db, tenant.id);
      try {
        await db
          .update(schema.tenants)
          .set({ coordinatorCacheJson: stats, coordinatorCacheAt: new Date() })
          .where(eq(schema.tenants.id, tenant.id));
      } catch (cacheErr) {
        // Don't fail the request over a cache-write hiccup — we already have
        // valid freshly computed stats to return; the next request just
        // recomputes instead of reading a stale cache.
        console.error("[/api/coordinator] cache write failed", cacheErr);
      }
    }

    logView({ rowCount: null, atRiskCount: null, cacheHit: servedFromCache });

    return res.status(200).json({ tenant: { name: tenant.name, slug: tenant.slug }, stats });
  } catch (err) {
    console.error("[/api/coordinator]", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}

export default withErrorHandler(handler, { scope: "backend" });
