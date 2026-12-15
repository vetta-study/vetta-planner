// The outbound half of "Connect your TUMonline calendar" (integrations spec
// §I3.3, §I3.6): tenant config, pasted-URL validation, the URL fingerprint and
// the one feed GET, always through safeHttp (https only, the tenant's host
// allowlist, DNS-time private-address refusal, no redirect off the allowlist,
// 2 MB cap, no retries inside a student's request).
//
// The URL is a bearer secret (its path/query is the credential). Nothing here
// logs it, and every error is a FeedError whose message is a fixed code —
// never the URL, its path or its query.

import { createHmac } from "node:crypto";
import { createSafeHttp, SafeHttpError } from "../integrations/safeHttp.js";
import { ALLOWLIST_HOST_RE } from "../tenantConfigSchema.js";

export const MAX_FEED_BYTES = 2 * 1024 * 1024;
export const MAX_URL_LENGTH = 2048;
export const DEFAULT_MAX_EVENTS = 3000;
const FETCH_TIMEOUT_MS = 8000;
const HEADER_VALUE_RE = /^[\x21-\x7e][\x20-\x7e]*$/;

export class FeedError extends Error {
  constructor(code) {
    super(`personal-calendar: ${code}`);
    this.name = "FeedError";
    this.code = code;
  }
}

/** rulesConfig.personalCalendar → { hosts, maxEvents }, or null when no host is allowlisted. */
export function personalCalendarConfig(tenant) {
  const c = tenant?.rulesConfig?.personalCalendar;
  const hosts = Array.isArray(c?.hosts)
    ? c.hosts.map((h) => String(h).toLowerCase()).filter((h) => ALLOWLIST_HOST_RE.test(h))
    : [];
  if (!hosts.length) return null;
  const n = c.maxEvents;
  return { hosts, maxEvents: Number.isInteger(n) && n >= 1 && n <= 10_000 ? n : DEFAULT_MAX_EVENTS };
}

/** The flag AND a non-empty host allowlist; anything else is a 404. */
export function personalCalendarEnabled(tenant) {
  return tenant?.featureFlags?.personalCalendarImport === true && personalCalendarConfig(tenant) !== null;
}

/**
 * A pasted link → { url, host } (fragment dropped, webcal: read as https:).
 * Throws FeedError invalid_url (not a URL at all) or host_refused (not https,
 * userinfo, a port, or a host outside the tenant's allowlist).
 */
export function checkFeedUrl(raw, hosts) {
  if (typeof raw !== "string" || raw.length > MAX_URL_LENGTH || !raw.trim()) throw new FeedError("invalid_url");
  let url;
  try {
    url = new URL(raw.trim().replace(/^webcal:\/\//i, "https://"));
  } catch {
    throw new FeedError("invalid_url");
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || url.port) throw new FeedError("host_refused");
  if (!hosts.includes(host)) throw new FeedError("host_refused");
  url.hash = "";
  return { url: url.toString(), host };
}

/** HMAC-SHA256(PERSONAL_FEED_FP_KEY, url) hex; FeedError key_missing without a key. */
export function fingerprintUrl(url, env = process.env) {
  const key = env.PERSONAL_FEED_FP_KEY;
  if (typeof key !== "string" || key.trim().length < 32) throw new FeedError("key_missing");
  return createHmac("sha256", key.trim()).update(url).digest("hex");
}

const httpCode = (status) => {
  if ([401, 403, 404, 410].includes(status)) return `http_${status}`;
  return status >= 500 ? "http_5xx" : "http_4xx";
};

/** Any fetch failure → one of the stored last_error codes. */
export function feedErrorCode(err) {
  if (err instanceof FeedError) return err.code;
  if (!(err instanceof SafeHttpError)) return "network";
  if (err.code === "http_status") return httpCode(err.status);
  if (err.code === "timeout") return "timeout";
  if (err.code === "body_too_large") return "too_large";
  if (["host_not_allowed", "blocked_address", "too_many_redirects", "bad_url"].includes(err.code))
    return "host_refused";
  return "network";
}

const headerValue = (v, max) => (typeof v === "string" && v.length <= max && HEADER_VALUE_RE.test(v) ? v : null);

function conditionalHeaders({ etag, lastModified }) {
  const h = { accept: "text/calendar, text/plain;q=0.5" };
  if (headerValue(etag, 128)) h["if-none-match"] = etag;
  if (headerValue(lastModified, 64)) h["if-modified-since"] = lastModified;
  return h;
}

/**
 * One conditional GET of the feed. → { notModified: true } or { body, etag,
 * lastModified }. Throws FeedError with a last_error code. `send` is
 * injectable for tests (safeHttp's own option).
 */
export async function fetchFeed(url, { hosts, etag = null, lastModified = null, send } = {}) {
  const http = createSafeHttp({ hosts, maxBytes: MAX_FEED_BYTES, timeoutMs: FETCH_TIMEOUT_MS, retries: 0, send });
  let res;
  try {
    res = await http.getResponse(url, conditionalHeaders({ etag, lastModified }));
  } catch (err) {
    if (err instanceof SafeHttpError && err.code === "http_status" && err.status === 304) return { notModified: true };
    throw new FeedError(feedErrorCode(err));
  }
  if (!/BEGIN:VCALENDAR/i.test(res.body.slice(0, 4096))) throw new FeedError("not_ical");
  return {
    body: res.body,
    etag: headerValue(res.headers?.etag, 128),
    lastModified: headerValue(res.headers?.["last-modified"], 64),
  };
}
