// Thin fail-open cache helpers over Upstash Redis.
// All errors are swallowed — a cache failure must never break a request.
// Upstash's REST SDK auto-parses stored JSON, so values round-trip as objects.

import { getRedis } from "../../db/redis.js";

const WARN = (op, e) => console.warn(`[cache] ${op} error:`, e.message);

/**
 * @param {string} key
 * @returns {Promise<any|null>}  Parsed value, or null on miss/error.
 */
export async function cacheGet(key) {
  try {
    const redis = getRedis();
    if (!redis) return null;
    return await redis.get(key);
  } catch (e) {
    WARN("get", e);
    return null;
  }
}

/**
 * @param {string} key
 * @param {any}    val
 * @param {number} ttlSeconds
 */
export async function cacheSet(key, val, ttlSeconds) {
  try {
    const redis = getRedis();
    if (!redis) return;
    await redis.set(key, val, { ex: ttlSeconds });
  } catch (e) {
    WARN("set", e);
  }
}

/**
 * @param {string} key
 */
export async function cacheDel(key) {
  try {
    const redis = getRedis();
    if (!redis) return;
    await redis.del(key);
  } catch (e) {
    WARN("del", e);
  }
}
