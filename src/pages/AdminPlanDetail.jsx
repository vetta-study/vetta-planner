// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

import { useAuth } from "@clerk/clerk-react";
import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  AdminShell,
  AdminTable,
  ErrorBanner,
  StatusBadge,
  SubmissionStatusBadge,
  TD_STYLE,
  TH_STYLE,
} from "../components/AdminShell.jsx";
import { useAdminTenant } from "../hooks/useAdminTenant.js";
import { apiFetch } from "../lib/apiFetch.js";
import { _hideChat, _hideCoachAI, _hideReviewDecisions, TUM_QN } from "../lib/tenantFlags.js";
import { bd, P, T } from "../lib/theme.js";
import { trackOncePerSession } from "../lib/trackOnce.js";

function MetaField({ label, value, mono }) {
  return (
    <div>
      <div
        style={{
          fontSize: 11,
          fontWeight: 600,
          color: P.slate2,
          textTransform: "uppercase",
          letterSpacing: 0.5,
          marginBottom: 4,
        }}
      >
        {label}
      </div>
      <div style={{ fontSize: 13, fontWeight: 500, color: P.ink, fontFamily: mono ? "monospace" : undefined }}>
        {value || "—"}
      </div>
    </div>
  );
}

// ── Evaluate panel: comment composer + Approve/Reject ───────────────────────
function EvaluatePanel({ slug, submission, getToken, onDecided }) {
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState(null); // "approved" | "rejected" | null
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  async function decide(decision) {
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch(`/api/admin/review?tenant=${slug}`, {
        method: "POST",
        body: { submissionId: submission.id, decision, note: note.trim() || undefined },
        getToken,
      });
      onDecided(decision);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
      setConfirming(null);
    }
  }

  if (submission.status !== "pending") {
    return (
      <div
        style={{
          background: P.card,
          boxShadow: T.shadowCard,
          borderRadius: T.rCard,
          marginBottom: 20,
          padding: "14px 16px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: submission.decisionNote ? 8 : 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: P.ink }}>Decision</div>
          <SubmissionStatusBadge status={submission.status} />
          {submission.decidedAt && (
            <span style={{ fontSize: 12, color: P.slate3 }}>{new Date(submission.decidedAt).toLocaleString()}</span>
          )}
        </div>
        {submission.decisionNote && (
          <p style={{ fontSize: 13, color: P.slate2, margin: 0 }}>{submission.decisionNote}</p>
        )}
        {(submission.comments || []).map((c, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: comments have no stable ID — `at` can collide within one decision
          <div key={`${c.at}-${i}`} style={{ fontSize: 12, color: P.slate2, marginTop: 6 }}>
            <strong style={{ color: P.ink }}>{c.author || "Reviewer"}:</strong> {c.text}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      style={{
        background: P.card,
        boxShadow: T.shadowCard,
        borderRadius: T.rCard,
        marginBottom: 20,
      }}
    >
      <div style={{ padding: "11px 16px", borderBottom: `1px solid ${P.borderLt}` }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: P.ink }}>Evaluate submission</div>
      </div>
      <div style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
        {error && <ErrorBanner message={error} />}
        <div>
          <label
            htmlFor="eval-note"
            style={{ display: "block", fontSize: 12, fontWeight: 600, color: P.slate2, marginBottom: 6 }}
          >
            Comment to student (shown in their inbox, optional)
          </label>
          <textarea
            id="eval-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={4}
            placeholder="e.g. Please add a Q3 elective with prerequisite CS101 satisfied first."
            style={{
              width: "100%",
              boxSizing: "border-box",
              fontSize: 13,
              fontFamily: bd,
              padding: "8px 10px",
              borderRadius: T.rMd,
              border: `1px solid ${P.borderMd}`,
              resize: "vertical",
            }}
          />
        </div>

        {confirming ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              background: P.bg,
              borderRadius: T.rMd,
              padding: "10px 12px",
            }}
          >
            <span style={{ fontSize: 12, color: P.slate2, flex: 1 }}>
              Confirm {confirming === "approved" ? "approval" : "rejection"}? This notifies the student immediately.
            </span>
            <button
              type="button"
              disabled={submitting}
              onClick={() => decide(confirming)}
              style={{
                fontSize: 12,
                fontWeight: 700,
                padding: "6px 14px",
                borderRadius: T.rBtn,
                border: "none",
                background: confirming === "approved" ? P.green : P.red,
                color: "#fff",
                cursor: submitting ? "not-allowed" : "pointer",
              }}
            >
              {submitting ? "Sending…" : "Confirm"}
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => setConfirming(null)}
              style={{
                fontSize: 12,
                fontWeight: 600,
                padding: "6px 14px",
                borderRadius: T.rBtn,
                border: `1px solid ${P.borderMd}`,
                background: P.card,
                color: P.slate,
                cursor: "pointer",
              }}
            >
              Cancel
            </button>
          </div>
        ) : (
          <div style={{ display: "flex", gap: 10 }}>
            <button
              type="button"
              onClick={() => setConfirming("approved")}
              style={{
                flex: 1,
                fontSize: 13,
                fontWeight: 700,
                padding: "10px 14px",
                borderRadius: T.rBtn,
                border: "none",
                background: P.green,
                color: "#fff",
                cursor: "pointer",
              }}
            >
              Approve
            </button>
            <button
              type="button"
              onClick={() => setConfirming("rejected")}
              style={{
                flex: 1,
                fontSize: 13,
                fontWeight: 700,
                padding: "10px 14px",
                borderRadius: T.rBtn,
                border: "none",
                background: P.red,
                color: "#fff",
                cursor: "pointer",
              }}
            >
              Reject
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Coach this plan — admin/advisor run of the student coach (Phase C) ─────
// POSTs to /api/admin/coach-plan and renders the same {reasoning, courses}
// contract the student coach returns. Advisory only — never mutates the
// student's stored plan.
function CoachPanel({ slug, planId, getToken }) {
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  async function coach() {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch(`/api/admin/coach-plan?tenant=${encodeURIComponent(slug)}`, {
        method: "POST",
        body: { planId },
        getToken,
      });
      setResult(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      style={{
        background: P.card,
        boxShadow: T.shadowCard,
        borderRadius: T.rCard,
        marginBottom: 20,
      }}
    >
      <div
        style={{
          padding: "11px 16px",
          borderBottom: `1px solid ${P.borderLt}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <div style={{ fontSize: 13, fontWeight: 600, color: P.ink }}>AI coach</div>
        <button
          type="button"
          onClick={coach}
          disabled={loading}
          style={{
            fontSize: 12,
            fontWeight: 600,
            padding: "6px 14px",
            borderRadius: T.rBtn,
            border: "none",
            background: loading ? P.slate3 : P.cyan,
            color: "#fff",
            cursor: loading ? "default" : "pointer",
          }}
        >
          {loading ? "Coaching…" : "Coach this plan"}
        </button>
      </div>
      <div style={{ padding: "14px 16px" }}>
        {error && <ErrorBanner message={error} />}
        {!error && !result && !loading && (
          <div style={{ color: P.slate3, fontSize: 12, fontStyle: "italic" }}>
            Run the student coach against this saved plan, as an advisor — read-only, doesn't change the student's plan.
          </div>
        )}
        {result && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {result.reasoning && (
              <p style={{ margin: 0, fontSize: 13, color: P.ink, lineHeight: 1.5 }}>{result.reasoning}</p>
            )}
            {result.courses?.length > 0 ? (
              <ul style={{ margin: 0, paddingLeft: 20 }}>
                {result.courses.map((c) => (
                  <li key={c.code} style={{ fontSize: 13, color: P.ink, marginBottom: 4, lineHeight: 1.5 }}>
                    <span style={{ fontFamily: "monospace", fontWeight: 600 }}>{c.code}</span>
                    {c.reason && <span style={{ color: P.slate2 }}> · {c.reason}</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <div style={{ color: P.slate3, fontSize: 12, fontStyle: "italic" }}>No course suggestions.</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Single comment bubble for ThreadPanel ───────────────────────────────────
function CommentBubble({ c }) {
  const isAdvisor = c.role === "admin" || c.role === "advisor";
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: isAdvisor ? "flex-end" : "flex-start",
      }}
    >
      <div
        style={{
          maxWidth: "80%",
          background: isAdvisor ? P.cyanLt : P.bg,
          border: `1px solid ${isAdvisor ? P.cyanMd : P.borderLt}`,
          borderRadius: T.rMd,
          padding: "8px 12px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: P.ink }}>{c.author || "User"}</span>
          <span
            style={{
              fontSize: 10,
              fontWeight: 700,
              padding: "1px 6px",
              background: isAdvisor ? P.cyan : P.borderMd,
              color: isAdvisor ? "#fff" : P.slate,
              borderRadius: T.rPill,
            }}
          >
            {c.role || "student"}
          </span>
        </div>
        <p style={{ margin: 0, fontSize: 13, color: P.ink, lineHeight: 1.5 }}>{c.text}</p>
        <div style={{ fontSize: 10, color: P.slate3, marginTop: 4 }}>{c.at ? new Date(c.at).toLocaleString() : ""}</div>
      </div>
    </div>
  );
}

// ── Thread panel: two-way conversation history + reply box ──────────────────
function ThreadPanel({ slug, submission, getToken, onCommentAdded }) {
  const [replyText, setReplyText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);

  const comments = submission.comments || [];

  async function sendReply() {
    const text = replyText.trim();
    if (!text) return;
    setSending(true);
    setError(null);
    try {
      const data = await apiFetch(`/api/admin/admin-reply?tenant=${slug}`, {
        method: "POST",
        body: { submissionId: submission.id, text },
        getToken,
      });
      const newComment = data.comment || { author: "Advisor", role: "admin", text, at: new Date().toISOString() };
      onCommentAdded(newComment);
      setReplyText("");
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  }

  return (
    <div
      style={{
        background: P.card,
        boxShadow: T.shadowCard,
        borderRadius: T.rCard,
        marginBottom: 20,
      }}
    >
      <div style={{ padding: "11px 16px", borderBottom: `1px solid ${P.borderLt}` }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: P.ink }}>Conversation</div>
      </div>
      <div style={{ padding: "14px 16px" }}>
        {comments.length === 0 ? (
          <div style={{ color: P.slate3, fontSize: 12, fontStyle: "italic", marginBottom: 12 }}>
            No conversation messages yet.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
            {comments.map((c, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: comments have no stable ID — `at` can collide within one decision
              <CommentBubble key={`${c.at}-${i}`} c={c} />
            ))}
          </div>
        )}

        {error && <ErrorBanner message={error} />}

        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <textarea
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            rows={3}
            placeholder="Type a reply…"
            style={{
              width: "100%",
              boxSizing: "border-box",
              fontSize: 13,
              fontFamily: bd,
              padding: "8px 10px",
              borderRadius: T.rMd,
              border: `1px solid ${P.borderMd}`,
              resize: "vertical",
            }}
          />
          <button
            type="button"
            onClick={sendReply}
            disabled={sending || !replyText.trim()}
            style={{
              alignSelf: "flex-end",
              fontSize: 12,
              fontWeight: 700,
              padding: "7px 16px",
              borderRadius: T.rBtn,
              border: "none",
              background: sending || !replyText.trim() ? P.slate3 : P.cyan,
              color: "#fff",
              cursor: sending || !replyText.trim() ? "not-allowed" : "pointer",
            }}
          >
            {sending ? "Sending…" : "Send reply"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Snapshot diff: what changed since submission ─────────────────────────────
function SnapshotDiff({ submission, courses }) {
  const snap = submission?.snapshotCourses;
  if (!snap) return null;

  const snapCodes = new Set(snap.map((c) => c.courseCode));
  const liveCodes = new Set(courses.map((c) => c.courseCode));
  const added = courses.map((c) => c.courseCode).filter((k) => !snapCodes.has(k));
  const removed = snap.map((c) => c.courseCode).filter((k) => !liveCodes.has(k));

  return (
    <div
      style={{
        boxShadow: T.shadowCard,
        borderRadius: T.rCard,
        padding: "12px 14px",
        marginBottom: 16,
        background: P.card,
      }}
    >
      <div
        style={{
          fontSize: 12,
          fontWeight: 700,
          color: P.slate2,
          marginBottom: 8,
          textTransform: "uppercase",
          letterSpacing: 0.5,
        }}
      >
        Plan changes since submission
      </div>
      {added.length === 0 && removed.length === 0 ? (
        <div style={{ fontSize: 12, color: P.slate3 }}>No changes since submission.</div>
      ) : (
        <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
          {added.length > 0 && (
            <div>
              <span style={{ fontSize: 11, fontWeight: 700, color: P.green, marginRight: 6 }}>
                +{added.length} added
              </span>
              <span style={{ fontSize: 11, color: P.slate2, fontFamily: "monospace" }}>{added.join(", ")}</span>
            </div>
          )}
          {removed.length > 0 && (
            <div>
              <span style={{ fontSize: 11, fontWeight: 700, color: P.redDk, marginRight: 6 }}>
                −{removed.length} removed
              </span>
              <span style={{ fontSize: 11, color: P.slate2, fontFamily: "monospace" }}>{removed.join(", ")}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function AdminPlanDetail() {
  const { slug, planId } = useParams();
  // "Track" / "Column" — see useAdminTenant.trackWord.
  const { trackWord } = useAdminTenant(slug);
  const TrackWord = trackWord[0].toUpperCase() + trackWord.slice(1);
  const [searchParams] = useSearchParams();
  const submissionId = searchParams.get("submission");
  const { getToken } = useAuth();
  const navigate = useNavigate();
  const [plan, setPlan] = useState(null);
  const [courses, setCourses] = useState([]);
  const [submission, setSubmission] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    // Every await below resumes on a component that may no longer be on
    // screen: this effect re-runs whenever slug/planId/submissionId change, and
    // Clerk's getToken is not a stable reference, so a superseded run is the
    // normal case rather than the edge one. Without this flag a stale run wins
    // the race and overwrites the current plan's state with the previous
    // plan's — and, worse for the metric, an advisor who clicks into a plan
    // and navigates away before it loads is still counted as having viewed it.
    // That is precisely the "fires for things the advisor never actually saw"
    // failure this event is supposed to avoid.
    let cancelled = false;
    (async () => {
      try {
        let loadedPlan = null;
        if (submissionId) {
          const data = await apiFetch(`/api/admin/submission?tenant=${slug}&id=${submissionId}`, { getToken });
          if (cancelled) return;
          setSubmission(data.submission);
          setPlan(data.plan);
          setCourses(data.courses || []);
          loadedPlan = data.plan;
        } else {
          const data = await apiFetch(`/api/plans?tenant=${slug}&id=${planId}`, { getToken });
          if (cancelled) return;
          setPlan(data.plan);
          setCourses(data.courses || []);
          loadedPlan = data.plan;
        }
        // F4 step 3 (docs/analytics-spec.md §6). Fired on the LOADED plan, not
        // on mount: a 404 or a permission failure renders this route too, and
        // counting those as views would put plans the advisor never saw in the
        // numerator.
        //
        // `from` is what keeps this from being a second encoding of
        // admin_submission_opened (src/pages/AdminPlans.jsx:82), which fires on
        // the review-queue row click that navigates here. Those two counts
        // otherwise track each other almost exactly, and the difference — plans
        // reached by direct URL or from the coordinator workspace, which no
        // queue click precedes — is the part neither event could show alone.
        //
        // NOT carrying the spec's `time_on_plan_s`: dwell needs an exit, and
        // the only exits available are an unmount (which StrictMode fires
        // spuriously at ~0 s, poisoning the median) and page teardown (which
        // React does not run at all). Left for a follow-up that hangs it off
        // the eventQueue teardown path session_ended already uses.
        if (loadedPlan) {
          trackOncePerSession(`admin_plan:${planId}`, "admin_plan_viewed", {
            plan_id: planId,
            from: submissionId ? "queue" : "direct",
          });
        }
      } catch (err) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [slug, planId, submissionId, getToken]);

  const pageTitle = loading ? "Plan" : plan ? plan.name || "Plan detail" : "Plan detail";

  return (
    <AdminShell slug={slug} title={pageTitle} parentPath={`/admin/${slug}/students/review`} parentLabel="Review queue">
      {loading && (
        <div style={{ color: P.slate3, fontSize: 13, padding: "32px 0", textAlign: "center" }}>Loading plan…</div>
      )}

      {!loading && error && <ErrorBanner message={error} />}

      {!loading && !error && !plan && (
        <div style={{ color: P.slate3, fontSize: 13, padding: "32px 0", textAlign: "center" }}>Plan not found.</div>
      )}

      {!loading && plan && (
        <>
          {/* Evaluation panel (only when opened from a submission) */}
          {submission && !_hideReviewDecisions && (
            <EvaluatePanel
              slug={slug}
              submission={submission}
              getToken={getToken}
              onDecided={async (decision) => {
                setSubmission((s) => ({ ...s, status: decision }));
                try {
                  const data = await apiFetch(`/api/admin/submission?tenant=${slug}&id=${submissionId}`, { getToken });
                  setSubmission(data.submission);
                } catch {
                  // ignore — navigate regardless
                }
                navigate(`/admin/${slug}/students/review`);
              }}
            />
          )}

          {submission && _hideReviewDecisions && (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(3, 1fr)",
                gap: 12,
                background: P.card,
                boxShadow: T.shadowCard,
                borderRadius: T.rCard,
                padding: "14px 16px",
                marginBottom: 20,
              }}
            >
              <MetaField label="Student" value={submission.studentEmail} />
              <MetaField
                label="Submitted"
                value={submission.submittedAt ? new Date(submission.submittedAt).toLocaleString() : "—"}
              />
              <MetaField label={TrackWord} value={submission.trackCode} mono />
            </div>
          )}

          {submission && <SnapshotDiff submission={submission} courses={courses} />}

          {submission && !_hideChat && submission.status !== "pending" && (
            <ThreadPanel
              slug={slug}
              submission={submission}
              getToken={getToken}
              onCommentAdded={(newComment) =>
                setSubmission((s) => ({ ...s, comments: [...(s.comments || []), newComment] }))
              }
            />
          )}

          {/* Plan metadata */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12, marginBottom: 20 }}>
            <MetaField label={TrackWord} value={plan.trackCode} mono />
            <MetaField label="Profile" value={plan.profileCode} mono />
            <div>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  color: P.slate2,
                  textTransform: "uppercase",
                  letterSpacing: 0.5,
                  marginBottom: 4,
                }}
              >
                Variant
              </div>
              <StatusBadge variant={plan.activeVariant || "A"} />
            </div>
            <MetaField label="Last edited" value={plan.updatedAt ? new Date(plan.updatedAt).toLocaleString() : "—"} />
          </div>

          {/* Student context */}
          {(plan.interests || plan.ambitions || plan.skills) && (
            <div
              style={{
                background: P.card,
                boxShadow: T.shadowCard,
                borderRadius: T.rCard,
                marginBottom: 20,
              }}
            >
              <div style={{ padding: "11px 16px", borderBottom: `1px solid ${P.borderLt}` }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: P.ink }}>Student context</div>
              </div>
              <div style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
                {plan.interests && <MetaField label="Interests" value={plan.interests} />}
                {plan.ambitions && <MetaField label="Ambitions" value={plan.ambitions} />}
                {plan.skills && <MetaField label="Skills" value={plan.skills} />}
              </div>
            </div>
          )}

          {!_hideCoachAI && <CoachPanel slug={slug} planId={plan.id} getToken={getToken} />}

          {/* Courses table */}
          <div
            style={{
              background: P.card,
              boxShadow: T.shadowCard,
              borderRadius: T.rCard,
            }}
          >
            <div style={{ padding: "11px 16px", borderBottom: `1px solid ${P.borderLt}` }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: P.ink }}>
                Courses
                <span style={{ marginLeft: 8, fontSize: 12, fontWeight: 400, color: P.slate2 }}>
                  {courses.length} total
                </span>
              </div>
            </div>

            {courses.length === 0 ? (
              <div style={{ padding: "32px", textAlign: "center", color: P.slate3, fontSize: 13 }}>
                No courses in this plan.
              </div>
            ) : (
              <AdminTable>
                <thead>
                  <tr>
                    {["Code", "Name", "EC", "Q", "Type", "Variant"].map((h) => (
                      <th key={h} style={TH_STYLE}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {courses.map((c) => (
                    <tr
                      key={c.id}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.background = P.bg;
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.background = "transparent";
                      }}
                    >
                      <td style={{ ...TD_STYLE, fontFamily: "monospace", fontSize: 12, fontWeight: 600, color: P.ink }}>
                        {c.courseCode}
                      </td>
                      <td style={TD_STYLE}>{c.name || "—"}</td>
                      <td style={TD_STYLE}>{c.ec || "—"}</td>
                      <td style={{ ...TD_STYLE, color: P.slate2 }}>
                        {slug === "tum" ? TUM_QN[c.assignedQ - 1] || c.assignedQ : c.assignedQ}
                      </td>
                      <td style={{ ...TD_STYLE, color: P.slate2 }}>{c.displayType}</td>
                      <td style={TD_STYLE}>
                        <StatusBadge variant={c.variant || "A"} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </AdminTable>
            )}
          </div>

          <div style={{ textAlign: "center", color: P.slate3, fontSize: 11, marginTop: 16 }}>Plan ID: {plan.id}</div>
        </>
      )}
    </AdminShell>
  );
}
