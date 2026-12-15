// Per-dependency failure-based circuit breaker for "ai" | "auth".
//
// State storage mirrors the Redis/Map dual-backend idiom used elsewhere in
// this codebase (api/_lib/aiRequestGuard.js's getAiBurstLimiter, api/analytics.js's
// _analyticsRateMap, api/_lib/cache.js's cacheGet/cacheSet): Redis key
// `cb:<dep>:state` when getRedis() is available (shared across instances),
// a module-level Map keyed by dep as the cold-start / no-Redis fallback.
//
// Fail-open: if the Redis/Map store itself errors unexpectedly, the breaker
// is treated as CLOSED (the call is allowed through) — matches the fail-open
// idiom in aiRequestGuard.js's global cap check (`checkAiRateLimit`, ~161-164).
// Exception: the `auth` dependency must NEVER fail-open. A broken breaker
// store must not become a free bypass around authentication, so a store
// error for `auth` is reported as breaker state "open" (deny via the
// caller's `fallback`), not "closed".

import { getRedis } from "../../db/redis.js";

// "db" is deliberately NOT a breaker dependency: drizzle's neon-http builders
// are lazily-executed thenables, so there is no clean central seam to feed the
// breaker from getDb(); healthz's SELECT 1 already signals db-down; and a
// false-tripping db breaker would hard-down every route at once.
//
// "ownerAuth" is deliberately SEPARATE from "auth": "auth" gates Clerk JWT
// verification for every signed-in request platform-wide (verifyClerkSession),
// while "ownerAuth" gates only the Clerk backend user-fetch used by the
// owner-only hub's verified-email check (api/_lib/ownerAuth.js). Sharing one
// breaker between them would let a prober hammering /api/owner (or a Clerk
// backend-API hiccup) trip the SAME breaker that fail-closes every student's
// sign-in — an unrelated, platform-wide DoS from a low-traffic internal tool.
export const DEPENDENCIES = ["ai", "auth", "ownerAuth"];

const CB_FAIL_THRESHOLD = Number(process.env.CB_FAIL_THRESHOLD) || 5;
const CB_WINDOW_MS = Number(process.env.CB_WINDOW_MS) || 60_000;
const CB_COOLDOWN_MS = Number(process.env.CB_COOLDOWN_MS) || 30_000;

const defaultState = () => ({ state: "closed", failCount: 0, windowStart: 0, openedAt: 0 });

// Cold-start fallback when Redis is unavailable. dep -> state object.
const _memoryState = new Map();

function keyFor(dep) {
  return `cb:${dep}:state`;
}

async function readState(dep) {
  const redis = getRedis();
  if (redis) {
    const val = await redis.get(keyFor(dep));
    return val || defaultState();
  }
  return _memoryState.get(dep) || defaultState();
}

async function writeState(dep, state) {
  const redis = getRedis();
  if (redis) {
    // TTL comfortably beyond the window+cooldown so a stuck key can't wedge a
    // breaker open forever after a crashed process — belt-and-braces only,
    // the state machine already self-heals via the half-open transition.
    const ttlSec = Math.ceil((CB_WINDOW_MS + CB_COOLDOWN_MS) / 1000) + 60;
    await redis.set(keyFor(dep), state, { ex: ttlSec });
    return;
  }
  _memoryState.set(dep, state);
}

// Project a stored state forward to "now" without persisting — used so reads
// see an open breaker flip to half-open once CB_COOLDOWN_MS has elapsed, even
// if nothing has called recordSuccess/recordFailure to trigger a write yet.
function project(raw, now) {
  if (raw.state === "open" && now - raw.openedAt >= CB_COOLDOWN_MS) {
    return { ...raw, state: "half-open" };
  }
  return raw;
}

/**
 * Current breaker state for `dep`: "closed" | "open" | "half-open".
 * Fails open (returns "closed") on a store error — EXCEPT `auth`, which
 * fails to "open" (deny) per the module-level note above.
 *
 * @param {"ai"|"auth"} dep
 * @returns {Promise<"closed"|"open"|"half-open">}
 */
export async function getBreakerState(dep) {
  try {
    const raw = await readState(dep);
    return project(raw, Date.now()).state;
  } catch (e) {
    console.warn(
      `[circuitBreaker] state read failed for "${dep}", ${dep === "auth" ? "denying" : "failing open"}:`,
      e.message
    );
    return dep === "auth" ? "open" : "closed";
  }
}

/**
 * Record a successful call — resets the breaker to closed with a clean window,
 * regardless of the state it was in (including closing a half-open probe).
 * Best-effort: a store error here is swallowed, the next read re-derives state.
 *
 * @param {"ai"|"auth"} dep
 */
export async function recordSuccess(dep) {
  try {
    await writeState(dep, defaultState());
  } catch (e) {
    console.warn(`[circuitBreaker] recordSuccess failed for "${dep}":`, e.message);
  }
}

/**
 * Record a failed call. In "half-open" a single failure reopens the breaker
 * immediately (fresh cooldown clock). In "closed", failures are counted in a
 * rolling CB_WINDOW_MS window; reaching CB_FAIL_THRESHOLD trips it open.
 * Best-effort: a store error here is swallowed.
 *
 * @param {"ai"|"auth"} dep
 */
export async function recordFailure(dep) {
  try {
    const now = Date.now();
    const raw = project(await readState(dep), now);

    if (raw.state === "half-open") {
      await writeState(dep, { state: "open", failCount: raw.failCount, windowStart: raw.windowStart, openedAt: now });
      return;
    }

    // Already open (a concurrent half-open probe just re-tripped it): nothing
    // to count. Without this guard the failure would fall into the closed-
    // window branch below and — because windowStart is stale by now — reset
    // failCount to 1 and write state:"closed", silently closing a breaker
    // that must stay open.
    if (raw.state === "open") return;

    const windowActive = raw.windowStart && now - raw.windowStart < CB_WINDOW_MS;
    const windowStart = windowActive ? raw.windowStart : now;
    const failCount = (windowActive ? raw.failCount : 0) + 1;

    if (failCount >= CB_FAIL_THRESHOLD) {
      await writeState(dep, { state: "open", failCount, windowStart, openedAt: now });
    } else {
      await writeState(dep, { state: "closed", failCount, windowStart, openedAt: 0 });
    }
  } catch (e) {
    console.warn(`[circuitBreaker] recordFailure failed for "${dep}":`, e.message);
  }
}

/** Thrown by withBreaker() when the breaker is open and no `fallback` was given. */
export class CircuitOpenError extends Error {
  constructor(dep) {
    super(`circuit breaker open for dependency: ${dep}`);
    this.name = "CircuitOpenError";
    this.dep = dep;
  }
}

function resolveFallback(fallback, err) {
  if (fallback === undefined) throw err;
  return typeof fallback === "function" ? fallback(err) : fallback;
}

/**
 * Wrap an async call with the `dep` breaker: skip `fn` and resolve/throw
 * `fallback` immediately when the breaker is open; otherwise call `fn` and
 * record the outcome (success closes/keeps-closed, a thrown error counts
 * toward tripping the breaker).
 *
 * @template T
 * @param {"ai"|"auth"} dep
 * @param {() => Promise<T>} fn
 * @param {{fallback?: T | ((err: Error) => T)}} [opts]
 *   When omitted, an open breaker rejects with CircuitOpenError instead of
 *   resolving a fallback value.
 * @returns {Promise<T>}
 */
export async function withBreaker(dep, fn, { fallback } = {}) {
  const state = await getBreakerState(dep);
  if (state === "open") {
    return resolveFallback(fallback, new CircuitOpenError(dep));
  }

  try {
    const result = await fn();
    await recordSuccess(dep);
    return result;
  } catch (err) {
    await recordFailure(dep);
    throw err;
  }
}
