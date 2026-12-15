// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// GET /api/courses?tenant=tudelft
// Returns the full course catalogue for a tenant, to signed-in members only
// (docs/studyguide/06-spec.md §2.2, founder decision D2) — or to anyone on a
// public planner tenant (featureFlags.publicPlanner, see canReadCatalogue).
// Otherwise, without a Bearer token: 401 sign_in_required. The body is
// identical for every caller of a tenant, so the Redis copy is shared, but the
// HTTP response is `private` — except on a public planner tenant, whose
// catalogue anyone may read: there the CDN caches it too (OPEN-23).

import { eq } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { handleCorsAndMethod } from "./_lib/auth.js";
import { cacheGet, cacheSet } from "./_lib/cache.js";
import { COURSE_COLUMNS, canReadCatalogue, toLegacyShape } from "./_lib/courseRows.js";
import { enforceIpRateLimit, ipRateLimitOk } from "./_lib/ipRateLimit.js";
import { getTenant, tenantSlugFrom } from "./_lib/tenant.js";
import { reportIncident, withErrorHandler } from "./_lib/withErrorHandler.js";

const COURSES_TTL = 300; // 5 min — catalogue is static between seed runs

// Per-IP flood guard, still first: it runs before the Clerk verification in
// canReadCatalogue, so it also caps how often an anonymous caller can make us
// verify a token. It is only an abuse backstop, sized so a lecture hall behind
// one university NAT fits: 300 students on TUM eduroam may share a handful of
// public addresses, and at the old 120/IP every planner open after the ~120th
// got a 429 (docs/qa/loadtest-2026-10-04.md). The per-caller cap is
// COURSES_MEMBER_RATE_LIMIT, keyed on the verified user (canReadCatalogue's
// rateKey) — same shape as api/studyguide/[action].js. Security register
// OPEN-06.
//
// Overridable ONLY so a load test can measure platform capacity instead of
// measuring this limiter (300 simulated students on one machine are one IP).
// Unset it is exactly COURSES_IP_RATE_LIMIT.
//
// NEVER SET THIS ON PRODUCTION. It still bounds anonymous catalogue reads and
// token verifications per IP (security register OPEN-06); raising it there
// would weaken that control. Enforced, not just advisory:
// `VERCEL_ENV === "production"` ignores the override outright, so a stray
// Vercel env var can't retire OPEN-06 on its own.
const COURSES_IP_RATE_LIMIT = 2000;
const COURSES_MEMBER_RATE_LIMIT = 120;
const rawCoursesRateLimitOverride = Number(process.env.COURSES_RATE_LIMIT);
const COURSES_RATE_LIMIT =
  process.env.VERCEL_ENV === "production" ||
  !Number.isFinite(rawCoursesRateLimitOverride) ||
  rawCoursesRateLimitOverride <= 0
    ? COURSES_IP_RATE_LIMIT
    : rawCoursesRateLimitOverride;
const COURSES_RATE_WINDOW_MS = 10 * 60 * 1000;

// res.setHeader replaces the `Vary: Origin` handleCorsAndMethod set, so both
// names are set together: the body now depends on the Authorization header.
function setMemberCacheHeaders(res) {
  res.setHeader("Cache-Control", "private, max-age=60");
  res.setHeader("Vary", "Origin, Authorization");
}

// Public planner tenants only: the body is the same for anonymous and signed-in
// callers, and the tenant is chosen by the query string alone (tenantSlugFrom),
// so the CDN's URL key can never hand one tenant's catalogue to another. Every
// anonymous open used to cost a Redis read of the whole catalogue (OPEN-23).
// The window is short on purpose: bustCatalogue only clears Redis, so after an
// admin catalogue edit or a flag-off the CDN copy lives for up to s-maxage +
// SWR (2 min), plus the 5-min tenant-row cache that decides the flag. A CDN hit also skips the per-IP and per-member limiters below —
// intended, it is what takes the load off Redis (OPEN-06 still bounds every miss).
function setCatalogueCacheHeaders(res, tenant) {
  if (tenant?.featureFlags?.publicPlanner === true) {
    res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=60");
    res.setHeader("Vary", "Origin");
    return;
  }
  setMemberCacheHeaders(res);
}

async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["GET", "OPTIONS"])) return;
  if (await enforceIpRateLimit(req, res, "courses-burst", COURSES_RATE_LIMIT, "10 m", COURSES_RATE_WINDOW_MS)) return;

  try {
    const slug = tenantSlugFrom(req);
    if (!slug) return res.status(400).json({ error: "Missing ?tenant=slug" });
    const tenant = await getTenant(slug);
    if (!tenant) return res.status(404).json({ error: "Unknown tenant" });

    // Before the cache read: a cached catalogue is still members-only.
    const access = await canReadCatalogue(tenant, req, { surface: "courses" });
    if (!access.ok) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(access.status).json(access.body);
    }
    const memberOk = await ipRateLimitOk(
      "courses-member",
      COURSES_MEMBER_RATE_LIMIT,
      "10 m",
      COURSES_RATE_WINDOW_MS,
      access.rateKey
    );
    if (!memberOk) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(429).json({ error: "Too many requests" });
    }

    const cacheKey = `courses:tenant:${tenant.id}`;
    const cachedCourses = await cacheGet(cacheKey);
    if (cachedCourses) {
      setCatalogueCacheHeaders(res, tenant);
      return res.status(200).json({ tenant: tenant.slug, courses: cachedCourses });
    }

    const db = getDb();
    const rows = await db.select(COURSE_COLUMNS).from(schema.courses).where(eq(schema.courses.tenantId, tenant.id));
    // Re-shape to the legacy `C[]` schema the frontend expects (courseRows.js).
    const courses = rows.map((row) => toLegacyShape(row));

    await cacheSet(cacheKey, courses, COURSES_TTL);
    setCatalogueCacheHeaders(res, tenant);
    return res.status(200).json({ tenant: tenant.slug, courses });
  } catch (err) {
    console.error("[/api/courses]", err);
    await reportIncident(err, req, "backend").catch(() => {});
    return res.status(500).json({ error: "Internal server error" });
  }
}

export default withErrorHandler(handler, { scope: "backend" });
