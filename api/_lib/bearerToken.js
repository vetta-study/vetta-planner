// Bearer-token primitives shared by every "show it once, store only the hash"
// credential: the calendar feed link (timetableFeed.js), the coordinator
// dashboard token (coordinatorAuth.js) and the public API keys (I4,
// api/_lib/oeapi/keys.js).
//
// Extracted unchanged from api/_lib/timetableFeed.js and
// api/_lib/coordinatorAuth.js (integrations spec I1, amendment 7): 32 random
// bytes as base64url (43 chars), sha256 hex as the stored verifier, and a
// constant-time comparison of two hex digests that refuses anything that is
// not a 64-hex string before comparing.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const HEX_64 = /^[0-9a-f]{64}$/;
const HEX_64_ANY_CASE = /^[0-9a-f]{64}$/i;

/** A fresh 256-bit token, base64url (43 chars). */
export function randomToken() {
  return randomBytes(32).toString("base64url");
}

/** sha256 of the token, lowercase hex — the only thing ever stored. */
export function sha256Hex(token) {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * A fresh token and its stored verifier. `prefix` (public API keys, I4:
 * "vk_live_<id>_") is prepended to the random part and covered by the hash;
 * the default is the bare 43-char token every existing caller uses.
 */
export function mintToken({ prefix = "" } = {}) {
  const token = `${prefix}${randomToken()}`;
  return { token, hash: sha256Hex(token) };
}

/**
 * Constant-time comparison of two sha256 hex digests. Anything that is not a
 * 64-hex string compares false without reaching timingSafeEqual (which throws
 * on a length mismatch). `ignoreCase` accepts upper-case hex too (the
 * coordinator token's historical behaviour); the default is lowercase only.
 */
export function hexDigestsMatch(a, b, { ignoreCase = false } = {}) {
  const re = ignoreCase ? HEX_64_ANY_CASE : HEX_64;
  if (typeof a !== "string" || typeof b !== "string" || !re.test(a) || !re.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}
