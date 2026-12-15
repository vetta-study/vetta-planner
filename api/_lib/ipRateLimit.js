// Generic per-IP burst rate limiter for route handlers that have no
// AI-cost-specific gate (see aiRequestGuard.js for that). Redis-backed
// (shared across instances) when Upstash is configured; falls back to an
// in-memory Map (resets on cold start, still enforces per-warm-instance)
// when it isn't — same fallback shape api/analytics.js already used, lifted
// out here so every route gets it instead of only the ones someone
// remembered to copy it into. Closes security register OPEN-06.

import { getRateLimiter } from "../../db/redis.js";

// Deliberately not imported from aiRequestGuard.js — that module is the
// AI-cost gate (eval-runner's territory per AGENTS.md) and this helper has
// no AI-pipeline dependency. Same logic: Vercel prepends the real client IP
// as the first x-forwarded-for entry, so it cannot be spoofed by the caller.
// Defensive on req.headers being absent (unit-test request mocks routinely
// omit it — a real Vercel invocation always sets it).
export function clientIpFrom(req) {
  return req?.headers?.["x-forwarded-for"]?.split(",")[0]?.trim() || req?.socket?.remoteAddress || "unknown";
}

// A configured Upstash client can still fail at call time — quota exhausted,
// network blip, plan limit. Upstash's REST round trip is normally well under
// 100 ms, so a second is generous while still bounding a hung request.
const LIMITER_TIMEOUT_MS = Number(process.env.RATE_LIMIT_TIMEOUT_MS) || 1000;
const WARN_INTERVAL_MS = 60_000;

const _fallbackBuckets = new Map(); // `${prefix}:${ip}` -> { count, resetAt }
const _limiters = new Map(); // prefix -> Ratelimit | null
const _lastWarnAt = new Map(); // prefix -> epoch ms

function getLimiter(prefix, limit, windowLabel) {
  if (_limiters.has(prefix)) return _limiters.get(prefix);
  const limiter = getRateLimiter(prefix, limit, windowLabel);
  _limiters.set(prefix, limiter);
  return limiter;
}

// An outage would otherwise log once per request. Throttle per prefix so the
// signal survives without drowning the log it lives in.
function warnThrottled(prefix, message, outcome = "degrading to in-memory limiting") {
  const now = Date.now();
  const last = _lastWarnAt.get(prefix) || 0;
  if (now - last < WARN_INTERVAL_MS) return;
  _lastWarnAt.set(prefix, now);
  console.warn(`[ipRateLimit] ${prefix}: ${message} — ${outcome}`);
}

// Per-warm-instance limiting. Enforces nothing across instances, which is why
// it is a fallback rather than the design — but it is strictly better than
// letting the request through unmetered.
function inMemoryOk(prefix, limit, windowMs, ip) {
  const now = Date.now();
  const key = `${prefix}:${ip}`;
  // Evict expired buckets on access so the fallback Map can't grow unbounded
  // over a warm instance's lifetime.
  for (const [k, b] of _fallbackBuckets) {
    if (b.resetAt < now) _fallbackBuckets.delete(k);
  }
  const bucket = _fallbackBuckets.get(key);
  if (!bucket || bucket.resetAt < now) {
    _fallbackBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= limit) return false;
  bucket.count++;
  return true;
}

/**
 * @param {string} prefix      key namespace, e.g. "courses-burst"
 * @param {number} limit       max requests per window
 * @param {string} windowLabel Upstash window string, e.g. "10 m"
 * @param {number} windowMs    same window, in ms, for the in-memory fallback
 * @param {string} ip          caller IP (already resolved, never caller-chosen)
 * @returns {Promise<boolean>} true if the request is allowed
 */
export async function ipRateLimitOk(prefix, limit, windowLabel, windowMs, ip) {
  const limiter = getLimiter(prefix, limit, windowLabel);
  if (limiter) {
    // Two distinct failures used to look the same from here and both were
    // unhandled: `getRateLimiter` returning null (Upstash not configured —
    // handled below) and a CONFIGURED client throwing or hanging. The second
    // escaped to withErrorHandler, became a 500, and opened an incident whose
    // errorSignature carries caller-influenced text into the autofix pipeline.
    // So a Redis hiccup cost a service outage plus incident noise rather than
    // degraded limiting.
    //
    // Note this is the EXISTING app's contract: degrade, do not refuse.
    // db/redis.js:5-7 is explicit that nothing here is Redis-critical. The MCP
    // tier deliberately inverts this — see docs/mcp-server-plan.md §9.1, which
    // specifies a separate requireRateLimit() that returns 503 when the
    // backing store is unavailable, because there rate limits are the primary
    // control against catalogue extraction and the validate_plan oracle. Two
    // behaviours in one codebase is a maintenance hazard, so it is deliberate
    // and named at both sites rather than incidental. Do not unify them.
    try {
      const { success } = await withTimeout(limiter.limit(ip), LIMITER_TIMEOUT_MS);
      return success;
    } catch (err) {
      warnThrottled(prefix, err?.message || String(err));
      // fall through to the in-memory bucket
    }
  }

  return inMemoryOk(prefix, limit, windowMs, ip);
}

/**
 * The fail-closed variant, for limits that ARE the control (the public API's
 * per-key rate; same stance as the MCP tier, docs/mcp-server-plan.md §9.1):
 * per-instance memory enforces nothing across serverless instances, so when the
 * shared store cannot answer this does not degrade, it says so.
 *
 * Same arguments as ipRateLimitOk.
 * @returns {Promise<"ok"|"limited"|"unavailable">} "unavailable" = the limiter is
 *   configured but failed or timed out, or Upstash is not configured in production.
 *   Without Upstash outside production (local dev, tests) it uses the in-memory bucket.
 */
export async function ipRateLimitStrict(prefix, limit, windowLabel, windowMs, ip) {
  const limiter = getLimiter(prefix, limit, windowLabel);
  if (!limiter) {
    if (process.env.VERCEL_ENV === "production") {
      warnThrottled(prefix, "Upstash is not configured", "refusing (fail closed)");
      return "unavailable";
    }
    return inMemoryOk(prefix, limit, windowMs, ip) ? "ok" : "limited";
  }
  try {
    const { success } = await withTimeout(limiter.limit(ip), LIMITER_TIMEOUT_MS);
    return success ? "ok" : "limited";
  } catch (err) {
    warnThrottled(prefix, err?.message || String(err), "refusing (fail closed)");
    return "unavailable";
  }
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`limiter timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Convenience wrapper: checks the limit for this request's IP and, if
 * exceeded, writes a 429 and returns true (caller should `return` on true).
 * Returns false when the request may proceed.
 */
export async function enforceIpRateLimit(req, res, prefix, limit, windowLabel, windowMs) {
  const ip = clientIpFrom(req);
  const ok = await ipRateLimitOk(prefix, limit, windowLabel, windowMs, ip);
  if (!ok) {
    res.status(429).json({ error: "Too many requests" });
    return true;
  }
  return false;
}

/** Test seam only — clears memoised limiters, buckets and warn throttles. */
export function _resetIpRateLimitState() {
  _fallbackBuckets.clear();
  _limiters.clear();
  _lastWarnAt.clear();
}
