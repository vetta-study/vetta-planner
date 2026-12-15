// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// /api/submissions/[action] — Consolidated student router for the
// submit-for-review workflow (replaces the share-link flow).
//   POST /api/submissions/create  → submit a plan for review
//   GET  /api/submissions/status  → current pending submission (if any)
//   GET  /api/submissions/list    → submission history (incl. approved)
//   GET  /api/submissions/inbox   → inbox messages + unread count
//   POST /api/submissions/read    → mark messages as read
//
// Consolidated into one Vercel Function to stay within the Hobby plan's
// per-deployment function cap (see docs/archive/submit-for-review-plan.md).

import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { schema } from "../../db/client.js";
import { PLAN_COLUMNS } from "../../db/columns.js";
import { handleCorsAndMethod } from "../_lib/auth.js";
import { enforceIpRateLimit, ipRateLimitOk } from "../_lib/ipRateLimit.js";
import { resolveStudentContext } from "../_lib/studentContext.js";
import { reportIncident } from "../_lib/withErrorHandler.js";

// CTL-50: the api/plans.js two-tier shape — a NAT-sized pre-auth cap per IP,
// then the real cap per verified user. A tenant that shows the inbox polls
// status+inbox+list every 75 s (~24 calls per tab per 10 minutes, plus 3 per
// refocus) and every open tab shares this cap — revisit it before any tenant
// turns the inbox on (today all four hide it).
const IP_RATE_LIMIT = 2000;
const USER_RATE_LIMIT = 120;
const RATE_WINDOW_MS = 10 * 60 * 1000;

// Signed-in user → tenant → membership, or null once the response is written.
// The shared prelude replaced the hand-written one that lived here (spec S4).
function buildCtx(req, res) {
  return resolveStudentContext(req, res);
}

// ---------- create ----------
async function handleCreate(req, res, ctx) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const { user, tenant, db } = ctx;
  // The flag gates the WRITE, not just the button (OPEN-17 class, CTL-50):
  // hiding Submit in the UI is not access control, and a tenant with no review
  // workflow would otherwise collect pending submissions nobody can decide.
  if (tenant.featureFlags?.hideSubmit === true) {
    return res.status(409).json({ error: "Plan submission is not enabled for this tenant" });
  }
  const { planId } = req.body || {};
  if (!planId) return res.status(400).json({ error: "Missing planId" });

  const [plan] = await db
    .select(PLAN_COLUMNS)
    .from(schema.plans)
    .where(and(eq(schema.plans.id, planId), eq(schema.plans.userId, user.id), eq(schema.plans.tenantId, tenant.id)))
    .limit(1);
  if (!plan) return res.status(404).json({ error: "Plan not found" });

  // One-pending gate and snapshot fetch run in parallel — neither depends on the other.
  // The DB-level unique index (migration 0008) handles any race that slips through.
  const [[existingPending], snapRows] = await Promise.all([
    db
      .select({ id: schema.submissions.id })
      .from(schema.submissions)
      .where(
        and(
          eq(schema.submissions.userId, user.id),
          eq(schema.submissions.tenantId, tenant.id),
          eq(schema.submissions.status, "pending")
        )
      )
      .limit(1),
    db
      .select({
        courseCode: schema.planCourses.courseCode,
        variant: schema.planCourses.variant,
        assignedQ: schema.planCourses.assignedQ,
        displayType: schema.planCourses.displayType,
        note: schema.planCourses.note,
      })
      .from(schema.planCourses)
      .where(and(eq(schema.planCourses.planId, plan.id), eq(schema.planCourses.variant, plan.activeVariant ?? "A"))),
  ]);

  // Tenants without an advisor review workflow (e.g. TUM) never resolve a
  // pending submission, so re-submitting must replace the existing one in
  // place instead of 409ing — otherwise a student could only ever submit once.
  const hideReview = !!tenant.featureFlags?.hideReviewDecisions;

  if (existingPending) {
    if (!hideReview) return res.status(409).json({ error: "A submission is already pending review" });

    const [updated] = await db
      .update(schema.submissions)
      .set({
        planId: plan.id,
        trackCode: plan.trackCode || null,
        snapshotCourses: snapRows,
        submittedAt: new Date(),
      })
      .where(eq(schema.submissions.id, existingPending.id))
      .returning();

    try {
      await db.insert(schema.events).values({
        tenantId: tenant.id,
        userId: user.id,
        type: "plan_submitted",
        payload: { submissionId: updated.id, planId: plan.id, trackCode: plan.trackCode || null, replaced: true },
      });
    } catch (e) {
      console.warn("[submissions/create] event log failed:", e.message);
    }

    return res.status(200).json({ submission: updated });
  }

  // The partial unique index (submissions_user_tenant_pending_uniq, migration 0008)
  // enforces the one-pending rule at the DB level for concurrent submits that
  // slip through the SELECT check above. Catch the unique-constraint violation
  // and surface it as a 409 identical to the explicit check.
  let submission;
  try {
    [submission] = await db
      .insert(schema.submissions)
      .values({
        planId: plan.id,
        userId: user.id,
        tenantId: tenant.id,
        trackCode: plan.trackCode || null,
        snapshotCourses: snapRows,
      })
      .returning();
  } catch (insertErr) {
    const msg = insertErr?.message || "";
    if (msg.includes("submissions_user_tenant_pending_uniq") || msg.includes("unique")) {
      return res.status(409).json({ error: "A submission is already pending review" });
    }
    throw insertErr;
  }

  try {
    await db.insert(schema.events).values({
      tenantId: tenant.id,
      userId: user.id,
      type: "plan_submitted",
      payload: { submissionId: submission.id, planId: plan.id, trackCode: plan.trackCode || null },
    });
  } catch (e) {
    console.warn("[submissions/create] event log failed:", e.message);
  }

  return res.status(200).json({ submission });
}

// ---------- status ----------
async function handleStatus(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { user, tenant, db } = ctx;

  const [pending] = await db
    .select()
    .from(schema.submissions)
    .where(
      and(
        eq(schema.submissions.userId, user.id),
        eq(schema.submissions.tenantId, tenant.id),
        eq(schema.submissions.status, "pending")
      )
    )
    .orderBy(desc(schema.submissions.submittedAt))
    .limit(1);

  return res.status(200).json({ pending: pending || null });
}

// ---------- list ----------
async function handleList(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { user, tenant, db } = ctx;

  const rows = await db
    .select()
    .from(schema.submissions)
    .where(and(eq(schema.submissions.userId, user.id), eq(schema.submissions.tenantId, tenant.id)))
    .orderBy(desc(schema.submissions.submittedAt));

  return res.status(200).json({ submissions: rows });
}

// ---------- inbox ----------
async function handleInbox(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { user, tenant, db } = ctx;

  const rows = await db
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.userId, user.id), eq(schema.messages.tenantId, tenant.id)))
    .orderBy(desc(schema.messages.createdAt));

  const unreadCount = rows.filter((m) => !m.readAt).length;
  return res.status(200).json({ messages: rows, unreadCount });
}

// ---------- reply ----------
async function handleReply(req, res, ctx) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const { user, tenant, db } = ctx;
  const { submissionId, text: rawText } = req.body || {};
  if (!submissionId) return res.status(400).json({ error: "Missing submissionId" });
  const text = typeof rawText === "string" ? rawText.trim() : "";
  if (!text) return res.status(400).json({ error: "Missing text" });
  if (text.length > 2000) return res.status(400).json({ error: "text exceeds 2000 characters" });

  const [submission] = await db
    .select()
    .from(schema.submissions)
    .where(
      and(
        eq(schema.submissions.id, submissionId),
        eq(schema.submissions.userId, user.id),
        eq(schema.submissions.tenantId, tenant.id)
      )
    )
    .limit(1);
  if (!submission) return res.status(404).json({ error: "Submission not found" });
  if (submission.status === "pending") {
    return res.status(409).json({ error: "Replies are only allowed after a decision" });
  }

  const newComment = {
    author: user.name || user.email,
    role: "student",
    text,
    at: new Date().toISOString(),
  };

  // Append atomically in-database via jsonb `||` rather than a read-modify-write
  // of the whole array — two concurrent replies would otherwise each write back
  // the same pre-read array and silently drop one comment.
  await db
    .update(schema.submissions)
    .set({
      comments: sql`COALESCE(${schema.submissions.comments}, '[]'::jsonb) || ${JSON.stringify(newComment)}::jsonb`,
    })
    .where(eq(schema.submissions.id, submissionId));

  if (submission.reviewerId) {
    try {
      await db.insert(schema.messages).values({
        userId: submission.reviewerId,
        tenantId: tenant.id,
        submissionId: submission.id,
        type: "reply",
        title: "Student replied",
        body: text.slice(0, 200),
      });
    } catch (msgErr) {
      console.warn("[submissions/reply] inbox message failed:", msgErr.message);
    }
  }

  return res.status(200).json({ success: true });
}

// ---------- read ----------
async function handleRead(req, res, ctx) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const { user, tenant, db } = ctx;
  const { ids } = req.body || {};
  if (!Array.isArray(ids) || ids.length === 0) return res.status(400).json({ error: "ids must be a non-empty array" });
  const safeIds = ids.slice(0, 200).map((id) => String(id));

  await db
    .update(schema.messages)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(schema.messages.userId, user.id),
        eq(schema.messages.tenantId, tenant.id),
        inArray(schema.messages.id, safeIds),
        isNull(schema.messages.readAt)
      )
    );

  return res.status(200).json({ success: true });
}

// ---------- router ----------
const HANDLERS = {
  create: handleCreate,
  status: handleStatus,
  list: handleList,
  inbox: handleInbox,
  read: handleRead,
  reply: handleReply,
};

export default async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["GET", "POST", "OPTIONS"])) return;
  if (await enforceIpRateLimit(req, res, "submissions-burst", IP_RATE_LIMIT, "10 m", RATE_WINDOW_MS)) return;

  try {
    const action = req.query?.action;
    const fn = HANDLERS[action];
    if (!fn) return res.status(404).json({ error: `Unknown submissions action: ${action}` });

    const ctx = await buildCtx(req, res);
    if (!ctx) return; // buildCtx already responded
    if (!(await ipRateLimitOk("submissions-user", USER_RATE_LIMIT, "10 m", RATE_WINDOW_MS, `u:${ctx.user.id}`))) {
      return res.status(429).json({ error: "Too many requests" });
    }

    return await fn(req, res, ctx);
  } catch (err) {
    console.error("[/api/submissions/[action]]", err);
    await reportIncident(err, req, "backend");
    return res.status(500).json({ error: "Internal server error" });
  }
}
