// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// POST /api/ai-feedback — per-student AI suggestion feedback (H5 — AI
// premium-audit improvement plan, W2-2). One action pair today:
// dismiss/undismiss a course code, so it's deprioritised (and, once the
// dismissed list stays a small slice of the candidate pool, hard-excluded)
// from future suggestion requests for this student — see
// api/_lib/assembleContext.js's dismissedCodes wiring and
// api/_lib/courseRetrieval.js's retrieval-penalty scoring.
//
// Auth required (Clerk session) — anonymous students get 401 and the client
// (src/hooks/usePlanAI.js) never calls this endpoint for them at all,
// falling back to a localStorage-only dismiss list instead.

import { getRateLimiter } from "../db/redis.js";
import { getOrCreateUser, handleCorsAndMethod } from "./_lib/auth.js";
import { dismissCourse, getDismissedCourseCodes, undismissCourse } from "./_lib/dismissedCourses.js";
import { captureServerError } from "./_lib/sentry.js";
import { resolveTenant } from "./_lib/tenant.js";
import { withErrorHandler } from "./_lib/withErrorHandler.js";

const ACTIONS = new Set(["dismiss", "undismiss"]);

// Course codes are stored verbatim and echoed into retrieval scoring —
// only code-shaped strings, bounded to the DB column's 64 chars (anything
// longer used to surface as a 500 from the insert).
const COURSE_CODE_RE = /^[A-Za-z0-9._-]{2,64}$/;

// Hard ceiling on stored dismissals per (tenant, user) — an hourly rate limit
// alone still allows unbounded growth over weeks.
const MAX_DISMISSED_ROWS = 200;

// Per-user hourly rate limit, same Redis-with-in-memory-fallback pattern as
// api/analytics.js. Protects our own DB from one
// signed-in student's scripting, so failing open to the per-instance Map is
// acceptable.
const FEEDBACK_HOURLY_CAP = 60;
let _feedbackLimiter;
function getFeedbackLimiter() {
  if (_feedbackLimiter !== undefined) return _feedbackLimiter;
  _feedbackLimiter = getRateLimiter("ai-feedback", FEEDBACK_HOURLY_CAP, "1 h");
  return _feedbackLimiter;
}

const _memoryBuckets = new Map(); // userId -> { count, resetAt }
function inMemoryLimitOk(key) {
  const now = Date.now();
  for (const [k, b] of _memoryBuckets) {
    if (b.resetAt < now) _memoryBuckets.delete(k);
  }
  const entry = _memoryBuckets.get(key);
  if (!entry || entry.resetAt < now) {
    _memoryBuckets.set(key, { count: 1, resetAt: now + 3600_000 });
    return true;
  }
  if (entry.count >= FEEDBACK_HOURLY_CAP) return false;
  entry.count++;
  return true;
}

async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["POST", "OPTIONS"])) return;

  const user = await getOrCreateUser(req);
  if (!user) return res.status(401).json({ error: "Sign-in required" });

  const limiter = getFeedbackLimiter();
  if (limiter) {
    const { success } = await limiter.limit(String(user.id));
    if (!success) return res.status(429).json({ error: "Too many feedback requests" });
  } else if (!inMemoryLimitOk(String(user.id))) {
    return res.status(429).json({ error: "Too many feedback requests" });
  }

  const tenant = await resolveTenant(req);
  if (!tenant) return res.status(400).json({ error: "Missing or unknown tenant" });

  const { action, courseCode } = req.body || {};
  if (!ACTIONS.has(action)) {
    return res.status(400).json({ error: "action must be 'dismiss' or 'undismiss'" });
  }
  const code = typeof courseCode === "string" ? courseCode.trim() : "";
  if (!COURSE_CODE_RE.test(code)) {
    return res.status(400).json({ error: "courseCode must be 2-64 chars of letters, digits, '.', '_' or '-'" });
  }

  try {
    if (action === "dismiss") {
      // Row cap per (tenant, user) — reject rather than drop-oldest: simpler,
      // and 200 dismissals is far beyond any real catalogue's size.
      const existing = await getDismissedCourseCodes(tenant.id, user.id);
      if (existing.length >= MAX_DISMISSED_ROWS) {
        return res.status(429).json({ error: "Dismissed-course limit reached" });
      }
      await dismissCourse(tenant.id, user.id, code);
    } else {
      await undismissCourse(tenant.id, user.id, code);
    }
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("[ai-feedback]", err);
    await captureServerError(err, { route: "/api/ai-feedback", userId: user.id });
    return res.status(500).json({ error: "Internal server error" });
  }
}

export default withErrorHandler(handler, { scope: "backend" });
