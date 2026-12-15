// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// The session rollover thresholds, and nothing else.
//
// They live apart from src/lib/sessionId.js because two very different runtimes
// need them: the browser, where sessionId.js mints and expires the client
// session against sessionStorage, and the serverless admin handler
// (api/_lib/admin/reports.js), which re-derives the same visit boundary in SQL
// so the "Logins" column on the Users tab counts what the client would call a
// session. Importing sessionId.js server-side happens to work today — every
// browser API call in it sits inside a function body — but it puts a DOM-only
// module one careless top-level `sessionStorage` read away from 500-ing every
// GET /api/admin/users, with no test in a position to catch it. This file has
// no dependencies and touches no platform API, so either side can import it.
//
// Rollover rules are the GA4 / Amplitude / Mixpanel / PostHog standard.

/** 30 minutes of inactivity ends a session (rolling — activity refreshes it). */
export const INACTIVITY_MS = 30 * 60 * 1000;

/** 24 hours since it started ends a session regardless of activity. */
export const MAX_SESSION_MS = 24 * 60 * 60 * 1000;
