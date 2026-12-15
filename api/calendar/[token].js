// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// GET|HEAD /api/calendar/<token>.ics[?lang=de|en] — the calendar subscription
// feed (docs/plans/2026-10-04-timetable-next-spec.md §6.2, T2).
//
// The one student-data route WITHOUT a session: the token is the credential.
// So, in this order:
//   1. GET/HEAD only; a malformed token is a 404 that never touches the DB;
//   2. per-IP limit (scanners), then a per-token limit keyed by the hash;
//   3. one lookup by sha256(token); the TENANT comes from the feed row, and
//      every later query carries it;
//   4. unknown, revoked, owner-gone, timetable-off and calendarFeed-off are the
//      SAME 404 (status, headers and body), so nothing can be probed;
//   5. the path is never logged by us: errors report "/api/calendar/:token"
//      (withErrorHandler route option; Sentry rewrites the URL too).
// No CDN caching (`private`), so a revoked link stops on the next request.

import { getDb } from "../../db/client.js";
import { enforceIpRateLimit, ipRateLimitOk } from "../_lib/ipRateLimit.js";
import { loadPublishedTimetable, timetableEnabled, timetableSlotsPerYear } from "../_lib/timetableData.js";
import {
  buildFeedIcs,
  calendarFeedEnabled,
  etagMatches,
  FEED_ROUTE_LABEL,
  feedEtag,
  feedLabels,
  feedLanguage,
  feedOffset,
  findFeedByHash,
  hashFeedToken,
  loadFeedPlanEntries,
  loadFeedSettings,
  parseFeedToken,
  touchFeed,
} from "../_lib/timetableFeed.js";
import { withErrorHandler } from "../_lib/withErrorHandler.js";

// Generous per IP: Google Calendar fetches every subscriber from a small pool.
const IP_LIMIT = 300;
// Apple's fastest poll is ~5 min, so 20 per 10 min per link is ample.
const TOKEN_LIMIT = 20;
const WINDOW_LABEL = "10 m";
const WINDOW_MS = 10 * 60 * 1000;

function setCommonHeaders(res) {
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Referrer-Policy", "no-referrer");
}

// The single "no" this route gives. Byte-identical for every reason.
function notFound(req, res) {
  setCommonHeaders(res);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.status(404);
  return req.method === "HEAD" ? res.end() : res.end("Not found");
}

async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const token = parseFeedToken(req.query?.token);
  if (!token) return notFound(req, res);

  if (await enforceIpRateLimit(req, res, "calendar-feed-ip", IP_LIMIT, WINDOW_LABEL, WINDOW_MS)) return;
  const hash = hashFeedToken(token);
  // Keyed by (half) the hash, never the token: the limiter store is not ours.
  if (!(await ipRateLimitOk("calendar-feed-token", TOKEN_LIMIT, WINDOW_LABEL, WINDOW_MS, hash.slice(0, 32)))) {
    return res.status(429).json({ error: "Too many requests" });
  }

  const db = getDb();
  const feed = await findFeedByHash(db, hash);
  const tenant = feed?.tenant;
  if (!feed || !timetableEnabled(tenant) || !calendarFeedEnabled(tenant)) return notFound(req, res);

  const lang = feedLanguage(tenant, req.query?.lang);
  const [data, settings, planEntries] = await Promise.all([
    // No roomInfo: the ICS never renders it, and this endpoint is unauthenticated.
    loadPublishedTimetable(db, feed.tenantId),
    loadFeedSettings(db, feed.tenantId, feed.planId),
    loadFeedPlanEntries(db, feed.tenantId, feed.planId, lang),
  ]);
  const body = buildFeedIcs({
    tenantName: tenant.name,
    data,
    settings,
    planEntries,
    slotsPerYear: timetableSlotsPerYear(tenant),
    offset: feedOffset(tenant, feed.intake),
    planId: feed.planId,
    labels: feedLabels(lang),
    now: new Date(),
  });

  try {
    await touchFeed(db, feed);
  } catch (err) {
    // Bookkeeping only; the student's calendar must not fail on it. No path,
    // no token, no hash in the line.
    console.warn("[calendar-feed] last_fetched_at update failed:", err?.cause?.code || err?.name || "error");
  }

  const etag = feedEtag(body);
  setCommonHeaders(res);
  res.setHeader("Content-Type", "text/calendar; charset=utf-8");
  res.setHeader("Cache-Control", "private, max-age=900");
  res.setHeader("ETag", etag);
  if (etagMatches(req.headers?.["if-none-match"], etag)) {
    res.status(304);
    return res.end();
  }
  res.status(200);
  return req.method === "HEAD" ? res.end() : res.end(body);
}

export default withErrorHandler(handler, { scope: "backend", route: FEED_ROUTE_LABEL });
