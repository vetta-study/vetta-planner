// Upstash Redis client + rate-limiter factory.
// Mirrors db/client.js: lazy singleton, HTTP REST (no TCP sockets — compatible
// with Vercel Fluid Compute and the @neondatabase/serverless HTTP-driver model).
//
// Fails OPEN: when UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are unset
// (local dev without Redis, or a rollback), getRedis() returns null and callers
// fall back to their pre-Redis behaviour. Nothing in this app is Redis-critical.

import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

let _redis = null;

// The single source of truth for "is Upstash wired up". getRedis() and
// limiterBackend() must never drift apart: a health check that reports "redis"
// while the limiter is actually running on the in-memory fallback is worse than
// no health check, because it retires the question.
function redisConfigured() {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

/**
 * Returns the Upstash Redis client, or null when env vars are absent.
 * Callers MUST handle null gracefully (fail open).
 */
export function getRedis() {
  if (_redis) return _redis;
  if (!redisConfigured()) return null;
  _redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
  });
  return _redis;
}

/**
 * Which backend the rate limiters, circuit breaker and response cache are
 * actually running on right now.
 *
 * "memory" is a legitimate, deliberate fallback (see the fail-open note above)
 * but it enforces nothing across serverless instances, so in production it is a
 * silent loss of a control rather than a safe default. Surfaced through
 * /api/healthz (authenticated only) so scripts/canary.mjs can fail on it
 * instead of nobody noticing for a semester.
 *
 * @returns {"redis"|"memory"}
 */
export function limiterBackend() {
  return redisConfigured() ? "redis" : "memory";
}

/**
 * Build a sliding-window rate limiter bound to the Redis singleton.
 * Returns null when Redis is unavailable — callers must fall back.
 *
 * @param {string} prefix  Key namespace, e.g. "ai-burst"
 * @param {number} limit   Max requests per window
 * @param {string} window  Upstash window string, e.g. "1 h", "10 m"
 * @returns {Ratelimit|null}
 */
export function getRateLimiter(prefix, limit, window) {
  const redis = getRedis();
  if (!redis) return null;
  return new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(limit, window),
    prefix: `rl:${prefix}`,
  });
}
