// A platform's public signing keys (integrations spec §I5.5): its JWKS is
// fetched from the registered jwks_url, kept 1 h in THIS instance's memory
// only, and refetched at most once per platform per 60 s (per instance) when a
// token names a kid we do not hold (key rotation on the platform side). The
// key carries a hash of the URL, so re-registering a platform with a new
// jwks_url never serves the old keys.
//
// Never the shared Redis cache (register OPEN-25): this keyset is the trust
// anchor every launch is verified against, and that cache is shared with
// preview deployments — whoever can write it could plant a key and sign
// launches. A cold instance simply fetches again.
//
// The fetch is deliberately narrow: https only, port 443, no userinfo, the
// registered URL exactly (written by the founder-run scripts/lti-platform.mjs,
// never by a request), no redirects, 5 s timeout, 64 KB cap, at most 20 keys,
// RSA signing keys only. Addresses are refused with safeHttp's blocklist (one
// list for every outbound fetch — this file's own copy had drifted, missing
// NAT64, 6to4, Teredo and IPv4-compatible forms; register CTL-51), checked
// before the request AND at connect time by safeHttp's socket lookup, so a
// DNS-rebinding host cannot slip between the two.

import { createHash, createPublicKey } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { httpsSend, isBlockedAddress, makeSafeLookup, USER_AGENT } from "../integrations/safeHttp.js";
import { LtiReject } from "./jwt.js";

const TTL_S = 3600;
const REFETCH_MIN_MS = 60_000;
const TIMEOUT_MS = 5000;
const MAX_BYTES = 64 * 1024;
const MAX_KEYS = 20;

const memory = new Map(); // cache key -> { keys, at }
const lastRefetch = new Map(); // platform id -> ms

export function jwksCacheKey(platform) {
  const urlHash = createHash("sha256").update(platform.jwksUrl, "utf8").digest("hex").slice(0, 16);
  return `lti:jwks:${platform.id}:${urlHash}`;
}

function isSigningJwk(k) {
  return (
    k?.kty === "RSA" &&
    typeof k.kid === "string" &&
    typeof k.n === "string" &&
    typeof k.e === "string" &&
    (k.use === undefined || k.use === "sig") &&
    (k.alg === undefined || k.alg === "RS256")
  );
}

const unavailable = (reason) => new LtiReject("jwks_unavailable", reason);

/** Every address the host resolves to must be public. @throws LtiReject */
async function assertPublicHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw unavailable("address");
    return;
  }
  let addresses;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw unavailable("dns");
  }
  if (!addresses.length || addresses.some((a) => isBlockedAddress(a.address))) throw unavailable("address");
}

// Stop reading at MAX_BYTES: a chunked response carries no content-length, so
// res.text() alone would buffer whatever the host sends into the function.
async function readCapped(res) {
  const reader = res.body?.getReader?.();
  if (!reader) {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > MAX_BYTES) throw unavailable("size");
    return text;
  }
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) {
        reader.cancel().catch(() => {});
        throw unavailable("size");
      }
      chunks.push(Buffer.from(value));
    }
  } catch (err) {
    if (err instanceof LtiReject) throw err;
    throw unavailable("network");
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Production path: one node:https request through safeHttp's socket lookup
// (refuses a blocked address at connect time), no redirect following (a 3xx
// is just a non-2xx status), one deadline over the whole exchange, body cap.
const SAFE_ERRORS = { blocked_address: "address", body_too_large: "size" };

async function sendSafe(u) {
  try {
    return await httpsSend(u, {
      // fetch() always sent a User-Agent; LMS hosts behind a CDN often 403
      // a request without one.
      headers: { accept: "application/json", "user-agent": USER_AGENT },
      timeoutMs: TIMEOUT_MS,
      maxBytes: MAX_BYTES,
      lookup: makeSafeLookup(),
    });
  } catch (err) {
    throw unavailable(SAFE_ERRORS[err?.code] || "network");
  }
}

// Tests inject a fetch-shaped `fetchImpl`; it gets the same URL checks.
async function sendInjected(u, fetchImpl) {
  let res;
  try {
    res = await fetchImpl(u.href, {
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: "application/json" },
    });
  } catch {
    throw unavailable("network");
  }
  if (!res.ok) return { status: res.status, body: null };
  if (Number(res.headers?.get?.("content-length") || 0) > MAX_BYTES) throw unavailable("size");
  return { status: res.status, body: await readCapped(res) };
}

/** GET the JWKS document; only its usable signing keys come back. */
export async function fetchJwks(url, { fetchImpl } = {}) {
  const u = new URL(url);
  if (u.protocol !== "https:") throw unavailable("scheme");
  // WHATWG URL drops a default :443, so any port left is explicit.
  if (u.port || u.username || u.password) throw unavailable("url");
  await assertPublicHost(u.hostname);
  const res = fetchImpl ? await sendInjected(u, fetchImpl) : await sendSafe(u);
  if (res.status < 200 || res.status >= 300) throw unavailable(`status_${res.status}`);
  const text = res.body;
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw unavailable("json");
  }
  if (!Array.isArray(body?.keys)) throw unavailable("shape");
  return body.keys.filter(isSigningJwk).slice(0, MAX_KEYS);
}

// Per-instance memory only (see the header). `at` is clamped to now, so a
// clock that steps backwards can never stretch a copy's lifetime.
function cachedKeys(platform, now) {
  const local = memory.get(jwksCacheKey(platform));
  if (!local) return null;
  const at = Math.min(local.at, now);
  return now - at < TTL_S * 1000 ? local.keys : null;
}

async function refetch(platform, { now, fetchImpl }) {
  if (now - (lastRefetch.get(platform.id) ?? 0) < REFETCH_MIN_MS) return null;
  lastRefetch.set(platform.id, now);
  const keys = await fetchJwks(platform.jwksUrl, { fetchImpl });
  memory.set(jwksCacheKey(platform), { keys, at: now });
  return keys;
}

function toPublicKey(jwk) {
  try {
    return createPublicKey({ key: { kty: "RSA", n: jwk.n, e: jwk.e }, format: "jwk" });
  } catch {
    return null;
  }
}

/** The platform's KeyObject for `kid`, or null when the platform does not publish it. */
export async function getPlatformKey(platform, kid, { now = Date.now(), fetchImpl } = {}) {
  const cached = cachedKeys(platform, now);
  let jwk = cached?.find((k) => k.kid === kid);
  if (!jwk) {
    const fresh = await refetch(platform, { now, fetchImpl });
    jwk = fresh?.find((k) => k.kid === kid);
  }
  return jwk ? toPublicKey(jwk) : null;
}

/** Tests only: forget every cached keyset and refetch timestamp. */
export function _resetPlatformKeyCache() {
  memory.clear();
  lastRefetch.clear();
}
