// The only outbound HTTP client for integration connectors (and, later, the
// I3 personal-calendar fetch). Integrations spec "Shared server pieces":
//   - https: only, and only to the hosts the caller allowlists;
//   - the socket's DNS lookup refuses loopback, RFC 1918, link-local, CGNAT,
//     ULA, multicast and IPv4-mapped forms of them, at connect time, so there
//     is no DNS-rebinding window between a check and the connection;
//   - port 443 only (an explicit other port is refused);
//   - at most 3 redirects, each to an allowlisted https host on port 443; a
//     hop to another host drops authorization, cookie and proxy-authorization;
//   - 10 s timeout for the WHOLE exchange (connect, headers and body — a
//     server trickling bytes cannot hold a slice past it), a body cap,
//     per-host pacing, 3 retries on 429/5xx that honour Retry-After;
//   - ONE deadline per call (getText/getJson) over every exchange, redirect,
//     pacing wait and Retry-After sleep: 15 s by default, never past the
//     caller's own `deadline` (the runner passes its slice deadline). A retry
//     whose wait would cross it is not made (the last status is the error);
//     a call out of time fails `deadline` (the caller's deadline hit — the
//     runner pauses, it is no page error) or `timeout` (the 15 s budget hit);
//   - errors carry { code, status, host } only — never the URL's path or query
//     (a feed URL's path can be its credential).

import { lookup as dnsLookup } from "node:dns";
import https from "node:https";
import { BlockList, isIP } from "node:net";

export const USER_AGENT = "vetta.study integrations (contact contact@example.com)";
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_RETRY_WAIT_MS = 10_000;

export class SafeHttpError extends Error {
  constructor(code, { status = null, host = null } = {}) {
    super(`safeHttp: ${code}${host ? ` (${host}${status ? ` ${status}` : ""})` : ""}`);
    this.name = "SafeHttpError";
    this.code = code;
    this.status = status;
    this.host = host;
  }
}

const BLOCKED = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
])
  BLOCKED.addSubnet(net, bits, "ipv4");
// IPv4-mapped ::ffff:0:0/96 needs no entry: BlockList checks a mapped address
// against the IPv4 subnets above. The IPv6 forms that EMBED an IPv4 address
// some other way (IPv4-compatible ::/96, IPv4-translated ::ffff:0:0:0/96,
// NAT64, 6to4, Teredo) are refused whole, as are discard, documentation and
// the deprecated site-local range.
for (const [net, bits] of [
  ["::", 96],
  ["::ffff:0:0:0", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
])
  BLOCKED.addSubnet(net, bits, "ipv6");

/** True for any address a connector must never reach (IPv4-mapped IPv6 included). */
export function isBlockedAddress(address) {
  const family = isIP(String(address || ""));
  if (family === 0) return true;
  return BLOCKED.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** A net/https `lookup` that resolves every address and refuses if any is blocked. */
export function makeSafeLookup(resolve = dnsLookup) {
  return function safeLookup(hostname, options, callback) {
    const opts = typeof options === "object" && options ? options : {};
    resolve(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err) return callback(err);
      const list = Array.isArray(addresses) ? addresses : [];
      if (!list.length || list.some((a) => isBlockedAddress(a.address)))
        return callback(new SafeHttpError("blocked_address", { host: hostname }));
      if (opts.all) return callback(null, list);
      return callback(null, list[0].address, list[0].family);
    });
  };
}

/**
 * One request (GET unless `method`/`body` say otherwise) over node:https with
 * the safe lookup, a body cap and ONE deadline for the whole exchange.
 * (`timeout` on the request is a socket IDLE timeout only: a server sending a
 * byte every few seconds would never trip it.)
 */
export function httpsSend(url, { headers, timeoutMs, maxBytes, lookup = makeSafeLookup(), method = "GET", body }) {
  const host = url.hostname;
  return new Promise((resolve, reject) => {
    let timer = null;
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const fail = (err) => settle(reject, err instanceof SafeHttpError ? err : new SafeHttpError("network", { host }));
    const req = https.request(url, { method, headers, lookup, timeout: timeoutMs }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        if (settled) return;
        size += chunk.length;
        if (size > maxBytes) {
          fail(new SafeHttpError("body_too_large", { status: res.statusCode, host }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () =>
        settle(resolve, { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") })
      );
      res.on("error", fail);
    });
    const timeout = () => {
      fail(new SafeHttpError("timeout", { host }));
      req.destroy();
    };
    timer = setTimeout(timeout, timeoutMs);
    req.on("timeout", timeout);
    req.on("error", fail);
    req.end(body);
  });
}

function checkUrl(raw, allow) {
  let url;
  try {
    url = raw instanceof URL ? raw : new URL(String(raw));
  } catch {
    throw new SafeHttpError("bad_url");
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || !allow.has(host)) throw new SafeHttpError("host_not_allowed", { host });
  if (isIP(host.replace(/^\[|\]$/g, "")) && isBlockedAddress(host.replace(/^\[|\]$/g, "")))
    throw new SafeHttpError("blocked_address", { host });
  if (url.username || url.password) throw new SafeHttpError("bad_url", { host });
  // WHATWG URL drops a default :443, so any port left is explicit — refused on
  // the first URL and on every redirect hop alike (an allowlisted host's other
  // ports are other services).
  if (url.port) throw new SafeHttpError("port_not_allowed", { host });
  return url;
}

/** Seconds or HTTP-date → ms to wait, capped; back-off fallback. */
export function retryDelayMs(retryAfter, attempt) {
  const fallback = 1000 * 2 ** attempt;
  if (retryAfter == null) return Math.min(fallback, MAX_RETRY_WAIT_MS);
  const secs = Number(retryAfter);
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(retryAfter) - Date.now();
  return Math.max(0, Math.min(Number.isFinite(ms) ? ms : fallback, MAX_RETRY_WAIT_MS));
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One request with per-host pacing and 429/5xx retries (Retry-After honoured),
// all inside the call's limit: { at: epoch ms, code: the error when it is hit }.
function makeSender(cfg, stats) {
  const lastAt = new Map();
  async function once(url, headers, limit, init) {
    const wait = (lastAt.get(url.hostname) ?? Number.NEGATIVE_INFINITY) + cfg.minIntervalMs - cfg.now();
    if (wait > 0 && cfg.now() + wait >= limit.at) throw new SafeHttpError(limit.code, { host: url.hostname });
    if (wait > 0) await cfg.sleep(wait);
    const left = limit.at - cfg.now();
    if (left <= 0) throw new SafeHttpError(limit.code, { host: url.hostname });
    lastAt.set(url.hostname, cfg.now());
    stats.requests += 1;
    const timeoutMs = Math.min(cfg.timeoutMs, left);
    let res;
    try {
      res = await cfg.send(url, { headers, timeoutMs, maxBytes: cfg.maxBytes, ...init });
    } catch (err) {
      // A timeout the call's limit (not the per-exchange cap) imposed is that limit's error.
      if (err?.code === "timeout" && timeoutMs < cfg.timeoutMs)
        throw new SafeHttpError(limit.code, { host: url.hostname });
      throw err;
    }
    stats.bytes += Buffer.byteLength(res.body || "");
    return res;
  }
  return async function withRetries(url, headers, limit, init) {
    for (let attempt = 0; ; attempt++) {
      const res = await once(url, headers, limit, init);
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt >= cfg.retries) return res;
      const delay = retryDelayMs(res.headers?.["retry-after"], attempt);
      if (cfg.now() + delay >= limit.at) return res;
      await cfg.sleep(delay);
    }
  };
}

const CREDENTIAL_HEADERS = new Set(["authorization", "cookie", "proxy-authorization"]);

/** `headers` without credentials (any case): what a cross-host redirect hop may carry. */
export const withoutCredentials = (headers) =>
  Object.fromEntries(Object.entries(headers || {}).filter(([k]) => !CREDENTIAL_HEADERS.has(k.toLowerCase())));

// GET with at most 3 redirects, each re-checked against the allowlist. A POST
// (`init.method`) never follows one: its body (a credential) must not be re-sent.
// A hop to another host never carries the caller's credentials (an allowlisted
// host may still be a different party), and once dropped they stay dropped.
async function getFollowing(withRetries, allow, raw, headers, limit, init) {
  let url = checkUrl(raw, allow);
  for (let hops = 0; ; hops++) {
    const res = await withRetries(url, headers, limit, init);
    if (!REDIRECTS.has(res.status) || init) {
      if (res.status < 200 || res.status >= 300)
        throw new SafeHttpError("http_status", { status: res.status, host: url.hostname });
      return res;
    }
    if (hops >= 3) throw new SafeHttpError("too_many_redirects", { host: url.hostname });
    const location = res.headers?.location;
    if (!location) throw new SafeHttpError("http_status", { status: res.status, host: url.hostname });
    const next = checkUrl(new URL(location, url), allow);
    if (next.hostname !== url.hostname) headers = withoutCredentials(headers);
    url = next;
  }
}

/**
 * A client bound to one allowlist. `send` and `sleep` are injectable for tests.
 * `callBudgetMs` (default 15 s) bounds each call, retries included; `deadline`
 * (epoch ms on `now`'s clock) is the caller's hard stop, e.g. the slice deadline.
 * @param {{hosts: string[], minIntervalMs?: number, maxBytes?: number, timeoutMs?: number,
 *   retries?: number, callBudgetMs?: number, deadline?: number, send?: Function, sleep?: Function,
 *   now?: () => number}} options
 */
export function createSafeHttp(options) {
  const allow = new Set((options.hosts || []).map((h) => String(h).toLowerCase()));
  const cfg = {
    minIntervalMs: options.minIntervalMs ?? 1000,
    maxBytes: options.maxBytes ?? 5 * 1024 * 1024,
    timeoutMs: options.timeoutMs ?? 10_000,
    retries: options.retries ?? 3,
    callBudgetMs: options.callBudgetMs ?? 15_000,
    deadline: options.deadline ?? Number.POSITIVE_INFINITY,
    send: options.send || httpsSend,
    sleep: options.sleep || defaultSleep,
    now: options.now || Date.now,
  };
  const stats = { requests: 0, bytes: 0 };
  const withRetries = makeSender(cfg, stats);
  // The caller's deadline binding → "deadline" (the runner pauses and resumes);
  // the per-call budget binding → "timeout" (an ordinary failed request).
  const limitOf = () => {
    const budgetAt = cfg.now() + cfg.callBudgetMs;
    return cfg.deadline <= budgetAt ? { at: cfg.deadline, code: "deadline" } : { at: budgetAt, code: "timeout" };
  };
  const get = (url, headers = {}) =>
    getFollowing(withRetries, allow, url, { "user-agent": USER_AGENT, ...headers }, limitOf());
  const parseJson = (res, url) => {
    try {
      return JSON.parse(res.body);
    } catch {
      throw new SafeHttpError("bad_json", { status: res.status, host: new URL(String(url)).hostname });
    }
  };
  return {
    stats,
    // application/x-www-form-urlencoded POST → JSON, for an OAuth2 token request. Never
    // follows a redirect; the body (a credential) is never part of an error.
    async postForm(url, fields, headers = {}) {
      const body = new URLSearchParams(fields).toString();
      const h = {
        "user-agent": USER_AGENT,
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
        "content-length": String(Buffer.byteLength(body)),
        ...headers,
      };
      return parseJson(await getFollowing(withRetries, allow, url, h, limitOf(), { method: "POST", body }), url);
    },
    getText: async (url, headers) => (await get(url, headers)).body,
    // The final 2xx response with its headers (ETag / Last-Modified for a
    // conditional re-fetch, I3). A 304 is not 2xx: it throws http_status 304.
    getResponse: (url, headers) => get(url, headers),
    async getJson(url, headers) {
      return parseJson(await get(url, { accept: "application/json", ...headers }), url);
    },
  };
}
