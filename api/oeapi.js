// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// GET /api/v1/* — the public read API of ONE university tenant: a subset of
// OEAPI v6 under its upstream paths and field names, plus the Vetta scheduling
// extension (docs/integrations/03-spec.md §I4, contract docs/integrations/openapi.yaml).
// vercel.json rewrites /api/v1[/:resource[/:id[/:sub]]] here.
//
// Per request, in this order (§I4.3):
//   1. GET only; per-IP limit before any lookup (blunts key guessing and
//      scanners). It sits above the highest per-key rate (600/min): the spec's
//      300 per 10 min would cut a default 60/min key off after five minutes;
//   2. Authorization: Bearer vk_live_… → the key; malformed, unknown, revoked
//      and expired are one identical 401;
//   3. the tenant IS the key's tenant — no request parameter names a tenant —
//      and featureFlags.publicApi off answers 404;
//   4. per-key per-minute limit (503 if its shared store is down: fail closed),
//      then the daily cap → 429 with Retry-After.
//      Metered before routing, so a key looping on 403/404 still counts;
//   5. unknown path → 404; scope missing → 403;
//   6. the resource, with `private, max-age=300`, `Vary: Authorization,
//      Accept`, a strong ETag and 304.
// No CORS headers: server-to-server only, a key must never sit in a browser.
// Errors are application/problem+json. The Authorization header is never
// logged (Sentry strips it; errors report the fixed route label).

import { getDb } from "../db/client.js";
import { etagMatches, strongEtag } from "./_lib/etag.js";
import { clientIpFrom, ipRateLimitOk } from "./_lib/ipRateLimit.js";
import {
  authenticate,
  countRequest,
  perMinuteStatus,
  publicApiEnabled,
  secondsToUtcMidnight,
  touchKey,
} from "./_lib/oeapi/auth.js";
import { resolveRoute } from "./_lib/oeapi/resources.js";
import { problem } from "./_lib/oeapi/serialize.js";
import { withErrorHandler } from "./_lib/withErrorHandler.js";

export const config = { maxDuration: 30 };

const ROUTE_LABEL = "/api/v1";
const OEAPI_JSON = "application/vnd.oeapi+json";
const IP_LIMIT = 6000;
const IP_WINDOW_S = 600;

function sendProblem(res, status, code, detail, retryAfter) {
  res.setHeader("Content-Type", "application/problem+json");
  res.setHeader("Cache-Control", "no-store");
  if (retryAfter) res.setHeader("Retry-After", String(retryAfter));
  if (status === 401) res.setHeader("WWW-Authenticate", 'Bearer realm="vetta"');
  res.status(status);
  return res.end(JSON.stringify(problem(status, code, detail)));
}

function sendBody(req, res, body, contentType, extraHeaders = {}) {
  const etag = strongEtag(body);
  res.setHeader("Cache-Control", "private, max-age=300");
  // The body depends on the key (tenant, scopes) and, for demand, on Accept.
  res.setHeader("Vary", "Authorization, Accept");
  res.setHeader("ETag", etag);
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  if (etagMatches(req.headers?.["if-none-match"], etag)) {
    res.status(304);
    return res.end();
  }
  res.setHeader("Content-Type", contentType);
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  res.status(200);
  return res.end(body);
}

/** json | csv for a CSV-capable route, or null for a bad `format`. */
function wantsCsv(req) {
  const format = req.query?.format;
  if (format === "csv") return true;
  if (format === "json") return false;
  if (format !== undefined) return null;
  return /\btext\/csv\b/i.test(String(req.headers?.accept || ""));
}

// Step 4 once the key is known: the two meters.
async function meter(db, res, auth) {
  const perMinute = await perMinuteStatus(auth.key);
  if (perMinute === "unavailable") {
    // Fail closed: without the shared limiter a key's rate is not enforced at all.
    sendProblem(res, 503, "rate_limit_unavailable", "Rate limiting is temporarily unavailable; retry shortly", 5);
    return false;
  }
  if (perMinute === "limited") {
    sendProblem(res, 429, "rate_limited", `At most ${auth.key.ratePerMin} requests per minute`, 60);
    return false;
  }
  if (!(await countRequest(db, auth.key))) {
    sendProblem(res, 429, "daily_cap", `At most ${auth.key.dailyCap} requests per day (UTC)`, secondsToUtcMidnight());
    return false;
  }
  return true;
}

// Bookkeeping, at most once a minute per key. It must settle before the response ends: Vercel freezes
// the function once the response is sent, which would silently drop a fire-and-forget write.
// touchKey swallows its own errors, so awaiting it can never fail the request.
function touch(db, key) {
  return touchKey(db, key).catch((err) => console.warn("[oeapi] touchKey failed:", err?.name || "error"));
}

async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendProblem(res, 405, "method_not_allowed", "Only GET is supported");
  }
  if (!(await ipRateLimitOk("pubapi-ip", IP_LIMIT, "10 m", IP_WINDOW_S * 1000, clientIpFrom(req))))
    return sendProblem(res, 429, "rate_limited", "Too many requests from this address", IP_WINDOW_S);
  const db = getDb();
  const auth = await authenticate(db, req.headers?.authorization);
  if (!auth) return sendProblem(res, 401, "unauthorized", "Missing, unknown, revoked or expired API key");
  if (!publicApiEnabled(auth.tenant)) return sendProblem(res, 404, "not_found", "Not found");
  if (!(await meter(db, res, auth))) return;
  // Concurrent with the resource query, so the write adds no latency.
  await Promise.all([touch(db, auth.key), serve(req, res, db, auth)]);
}

async function serve(req, res, db, auth) {
  const match = resolveRoute(req.query || {});
  if (!match) return sendProblem(res, 404, "not_found", "Unknown resource");
  const { scope } = match.route;
  if (scope && !auth.key.scopes.includes(scope))
    return sendProblem(res, 403, "insufficient_scope", `This key lacks the scope ${scope}`);
  const csv = match.route.csv ? wantsCsv(req) : false;
  if (csv === null) return sendProblem(res, 400, "bad_parameter", "format must be json or csv");
  const query = req.query || {};
  const out = await match.route.run({ db, tenant: auth.tenant, key: auth.key, query, id: match.id, csv });
  if (out.problem) return sendProblem(res, ...out.problem);
  if (out.csv !== undefined)
    return sendBody(req, res, out.csv, "text/csv; charset=utf-8", {
      "Content-Disposition": `attachment; filename="${out.filename}"`,
    });
  // OEAPI resources answer the OEAPI media type; the Vetta extensions plain JSON.
  const type = match.route.extension ? "application/json" : OEAPI_JSON;
  return sendBody(req, res, JSON.stringify(out.json), `${type}; charset=utf-8`);
}

export default withErrorHandler(handler, { scope: "backend", route: ROUTE_LABEL });
