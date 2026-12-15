// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Review-workflow admin/advisor handlers extracted from api/admin/[action].js:
// submissions, submission, review, admin-reply. Pure extraction — same
// queries, response JSON, and status codes.

import { and, desc, eq, inArray } from "drizzle-orm";
import { schema } from "../../../db/client.js";
import { PLAN_COLUMNS, PLAN_COURSE_COLUMNS } from "../../../db/columns.js";
import { guardAdvisorTrack } from "../auth.js";
import { enrichPlanCourses } from "../enrichPlanCourses.js";
import { logServerEvent } from "../logServerEvent.js";
import { captureServerError } from "../sentry.js";
import { guardReviewWorkflowEnabled } from "./shared.js";

// ---------- submissions (review queue) ----------
const SUBMISSION_STATUSES = new Set(["pending", "approved", "rejected"]);

export async function handleSubmissions(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db } = ctx;
  const statusParam = req.query?.status || "pending";
  if (statusParam !== "all" && !SUBMISSION_STATUSES.has(statusParam)) {
    return res.status(400).json({ error: "Invalid status filter" });
  }

  const block = guardAdvisorTrack(ctx);
  if (block) return res.status(block.status).json({ error: block.error });

  const conditions = [eq(schema.submissions.tenantId, tenant.id)];
  if (ctx.role === "advisor" && ctx.trackCode) conditions.push(eq(schema.submissions.trackCode, ctx.trackCode));
  if (statusParam !== "all") conditions.push(eq(schema.submissions.status, statusParam));

  const rows = await db
    .select({
      id: schema.submissions.id,
      planId: schema.submissions.planId,
      userId: schema.submissions.userId,
      studentEmail: schema.users.email,
      studentName: schema.users.name,
      trackCode: schema.submissions.trackCode,
      status: schema.submissions.status,
      submittedAt: schema.submissions.submittedAt,
      decidedAt: schema.submissions.decidedAt,
      planName: schema.plans.name,
    })
    .from(schema.submissions)
    .innerJoin(schema.users, eq(schema.submissions.userId, schema.users.id))
    .innerJoin(schema.plans, eq(schema.submissions.planId, schema.plans.id))
    .where(and(...conditions))
    .orderBy(desc(schema.submissions.submittedAt));

  const courseCountsByPlanId = new Map();
  if (rows.length > 0) {
    const planIds = rows.map((r) => r.planId);
    const counts = await db
      .select({ planId: schema.planCourses.planId })
      .from(schema.planCourses)
      .where(inArray(schema.planCourses.planId, planIds));
    for (const row of counts) {
      courseCountsByPlanId.set(row.planId, (courseCountsByPlanId.get(row.planId) || 0) + 1);
    }
  }

  return res.status(200).json({
    submissions: rows.map((r) => ({ ...r, courseCount: courseCountsByPlanId.get(r.planId) || 0 })),
  });
}

// ---------- submission (single, with live plan) ----------
export async function handleSubmission(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db } = ctx;
  const id = req.query?.id;
  if (!id) return res.status(400).json({ error: "Missing ?id=" });
  const block = guardAdvisorTrack(ctx);
  if (block) return res.status(block.status).json({ error: block.error });

  const [submission] = await db
    .select({
      id: schema.submissions.id,
      planId: schema.submissions.planId,
      userId: schema.submissions.userId,
      studentEmail: schema.users.email,
      studentName: schema.users.name,
      trackCode: schema.submissions.trackCode,
      snapshotCourses: schema.submissions.snapshotCourses,
      status: schema.submissions.status,
      comments: schema.submissions.comments,
      decisionNote: schema.submissions.decisionNote,
      submittedAt: schema.submissions.submittedAt,
      decidedAt: schema.submissions.decidedAt,
    })
    .from(schema.submissions)
    .innerJoin(schema.users, eq(schema.submissions.userId, schema.users.id))
    .where(and(eq(schema.submissions.id, id), eq(schema.submissions.tenantId, tenant.id)))
    .limit(1);
  if (!submission) return res.status(404).json({ error: "Submission not found" });
  if (ctx.role === "advisor" && ctx.trackCode && submission.trackCode !== ctx.trackCode) {
    return res.status(403).json({ error: "Access denied" });
  }

  // Reuse the live plan + course rows — the reviewer always sees the latest
  // state, never a snapshot, since students may keep editing while pending.
  const [plan] = await db
    .select(PLAN_COLUMNS)
    .from(schema.plans)
    .where(and(eq(schema.plans.id, submission.planId), eq(schema.plans.tenantId, tenant.id)))
    .limit(1);
  if (!plan) return res.status(404).json({ error: "Underlying plan no longer exists" });

  const rawCourses = await db
    .select(PLAN_COURSE_COLUMNS)
    .from(schema.planCourses)
    .where(eq(schema.planCourses.planId, submission.planId));
  const courses = await enrichPlanCourses(rawCourses, tenant.id);

  return res.status(200).json({ submission, plan, courses });
}

// ---------- review (approve/reject) ----------
export async function handleReview(req, res, ctx) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const { user, tenant, db } = ctx;
  const { submissionId, decision, comments, note } = req.body || {};
  if (!submissionId || !["approved", "rejected"].includes(decision)) {
    return res.status(400).json({ error: "submissionId and decision ('approved'|'rejected') required" });
  }
  const workflowBlock = guardReviewWorkflowEnabled(ctx);
  if (workflowBlock) return res.status(workflowBlock.status).json({ error: workflowBlock.error });
  const block = guardAdvisorTrack(ctx);
  if (block) return res.status(block.status).json({ error: block.error });

  const [submission] = await db
    .select()
    .from(schema.submissions)
    .where(and(eq(schema.submissions.id, submissionId), eq(schema.submissions.tenantId, tenant.id)))
    .limit(1);
  if (!submission) return res.status(404).json({ error: "Submission not found" });
  if (ctx.role === "advisor" && ctx.trackCode && submission.trackCode !== ctx.trackCode) {
    return res.status(403).json({ error: "Access denied" });
  }
  if (submission.status !== "pending") {
    return res.status(409).json({ error: "Submission already decided" });
  }

  const safeComments = Array.isArray(comments)
    ? comments.slice(0, 100).map((c) => ({
        author: String(c?.author || user.name || user.email || "Reviewer").slice(0, 64),
        role: "admin",
        text: String(c?.text || "").slice(0, 2000),
        at: new Date().toISOString(),
        ...(c?.courseCode ? { courseCode: String(c.courseCode).slice(0, 64) } : {}),
      }))
    : [];
  const safeNote = typeof note === "string" ? note.slice(0, 2000) : null;
  const decidedAt = new Date();

  // The "Comment to student" textarea is submitted as `comments` (one entry,
  // no courseCode) and otherwise only persisted on submission.comments — fold
  // its text into the inbox message body alongside the verdict note so the
  // student actually sees it.
  const commentText = safeComments
    .map((c) => c.text)
    .filter(Boolean)
    .join("\n\n");
  const title = decision === "approved" ? "Plan approved" : "Plan needs changes";
  const body =
    [safeNote, commentText].filter(Boolean).join("\n\n") ||
    (decision === "approved"
      ? "Your study plan has been approved."
      : "Your study plan was not approved — see the comments for details.");

  // neon-http has no transaction support, so this is two sequential awaits
  // rather than db.transaction(...) — see db/client.js.
  // UPDATE first (authoritative record), then INSERT the inbox message.
  // If the message insert fails we surface a 500 so the admin sees the
  // failure rather than silently losing the student notification; Sentry
  // captures it so it can be manually resolved.
  await db
    .update(schema.submissions)
    .set({
      status: decision,
      reviewerId: user.id,
      decisionNote: safeNote,
      comments: safeComments,
      decidedAt,
    })
    .where(eq(schema.submissions.id, submissionId));

  try {
    await db.insert(schema.messages).values({
      userId: submission.userId,
      tenantId: tenant.id,
      submissionId: submission.id,
      type: "decision",
      title,
      body,
    });
  } catch (msgErr) {
    console.error("[admin/review] CRITICAL: submission decided but inbox message failed", msgErr);
    await captureServerError(msgErr, {
      route: req.url,
      context: "review_message_insert",
      submissionId,
      decision,
    });
    return res.status(500).json({
      error:
        "Plan decision saved but student notification failed — please contact support to deliver the inbox message.",
      _submissionId: submissionId,
    });
  }

  // Compute turnaround in whole hours (submittedAt → decidedAt) so the
  // executive dashboard can surface median review SLA without a JOIN.
  const turnaroundHours = submission.submittedAt
    ? Math.round((decidedAt.getTime() - new Date(submission.submittedAt).getTime()) / 3_600_000)
    : null;

  logServerEvent({
    db,
    type: "plan_reviewed",
    tenantId: tenant.id,
    userId: user.id,
    payload: {
      submissionId,
      decision,
      studentUserId: submission.userId,
      turnaround_hours: turnaroundHours,
      track_code: submission.trackCode || null,
    },
  });

  return res.status(200).json({ success: true });
}

// ---------- admin-reply (advisor/admin → student) ----------
export async function handleAdminReply(req, res, ctx) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const { user, tenant, db } = ctx;
  const { submissionId, text: rawText } = req.body || {};
  if (!submissionId) return res.status(400).json({ error: "Missing submissionId" });
  const text = typeof rawText === "string" ? rawText.trim() : "";
  if (!text) return res.status(400).json({ error: "Missing text" });
  if (text.length > 2000) return res.status(400).json({ error: "text exceeds 2000 characters" });

  const workflowBlock = guardReviewWorkflowEnabled(ctx);
  if (workflowBlock) return res.status(workflowBlock.status).json({ error: workflowBlock.error });
  const block = guardAdvisorTrack(ctx);
  if (block) return res.status(block.status).json({ error: block.error });

  const [submission] = await db
    .select()
    .from(schema.submissions)
    .where(and(eq(schema.submissions.id, submissionId), eq(schema.submissions.tenantId, tenant.id)))
    .limit(1);
  if (!submission) return res.status(404).json({ error: "Submission not found" });
  if (submission.status === "pending") return res.status(409).json({ error: "Cannot reply on a pending submission" });

  // Per-track guard
  if (ctx.role === "advisor" && ctx.trackCode && submission.trackCode !== ctx.trackCode) {
    return res.status(403).json({ error: "Access denied" });
  }

  const existing = Array.isArray(submission.comments) ? submission.comments : [];
  const newComment = {
    author: user.name || user.email,
    role: ctx.role,
    text,
    at: new Date().toISOString(),
  };

  await db
    .update(schema.submissions)
    .set({ comments: [...existing, newComment] })
    .where(eq(schema.submissions.id, submissionId));

  await db.insert(schema.messages).values({
    userId: submission.userId,
    tenantId: tenant.id,
    submissionId: submission.id,
    type: "reply",
    title: "Advisor replied",
    body: text.slice(0, 200),
  });

  return res.status(200).json({ success: true });
}
