// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

import { useAuth } from "@clerk/clerk-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  AdminShell,
  AdminTable,
  ErrorBanner,
  LoadingRows,
  SELECT_STYLE,
  SortBtn,
  SubmissionStatusBadge,
  TD_STYLE,
  TH_STYLE,
} from "../components/AdminShell.jsx";
import { useAdminFetch } from "../hooks/useAdminFetch.js";
import { useAdminTenant } from "../hooks/useAdminTenant.js";
import { useTableSort } from "../hooks/useTableSort.js";
import { api } from "../lib/api.js";
import { apiFetch } from "../lib/apiFetch.js";
import { phCapture } from "../lib/posthog.js";
import { getActiveTenantSlug } from "../lib/tenant.js";
import { _hideReviewDecisions } from "../lib/tenantFlags.js";
import { P, T } from "../lib/theme.js";

const STATUS_FILTERS = ["pending", "approved", "rejected", "all"];

export default function AdminPlans() {
  const { slug } = useParams();
  const { getToken } = useAuth();
  const navigate = useNavigate();
  // Dropped from the sidebar on tenants without the review workflow (see
  // AdminShell's NAV_ITEMS) — but the route stays mounted, so a bookmark or a
  // stale link lands here and has to explain itself rather than showing an
  // unexplained empty queue.
  // "track" / "column" — a module-column tenant (TUM) never runs track
  // onboarding, so its advisors read "Track" as a word from another school.
  const { hideSubmit, trackWord } = useAdminTenant(slug);
  const TrackWord = trackWord[0].toUpperCase() + trackWord.slice(1);
  const [submissions, setSubmissions] = useState([]);
  const [trackFilter, setTrackFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState(_hideReviewDecisions ? "all" : "pending");
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [bulkLoading, setBulkLoading] = useState(false);
  const { sortCol: sortBy, sortOrder, toggle: handleSort } = useTableSort("submittedAt", "desc", "desc");

  const {
    data: fetchedData,
    loading,
    error,
  } = useAdminFetch(`/api/admin/submissions?tenant=${slug}&status=${statusFilter}`, { getToken }, [slug, statusFilter]);

  // Copy each new fetch into local state, once. `submissions` is edited locally
  // after a bulk decision, so a render-time "differs from the fetch" check
  // would put the approved rows straight back.
  useEffect(() => {
    if (!fetchedData) return;
    setSubmissions(fetchedData.submissions || []);
    setSelectedIds(new Set());
  }, [fetchedData]);

  const handleOpen = (s) => {
    phCapture("admin_submission_opened", { submission_id: s.id });
    api.logEvent(getActiveTenantSlug(), "admin_submission_opened", { submission_id: s.id }).catch(() => {});
    navigate(`/admin/${slug}/students/review/${s.planId}?submission=${s.id}`);
  };

  const handleBulkAction = async (decision) => {
    const ids = [...selectedIds];
    if (!ids.length) return;
    setBulkLoading(true);
    try {
      await Promise.all(
        ids.map((submissionId) =>
          apiFetch(`/api/admin/review?tenant=${slug}`, { method: "POST", body: { submissionId, decision }, getToken })
        )
      );
      setSubmissions((prev) => prev.filter((s) => !selectedIds.has(s.id)));
      setSelectedIds(new Set());
    } finally {
      setBulkLoading(false);
    }
  };

  const tracks = useMemo(() => [...new Set(submissions.map((s) => s.trackCode).filter(Boolean))].sort(), [submissions]);

  const sorted = [...submissions]
    .filter((s) => trackFilter === "all" || s.trackCode === trackFilter)
    .sort((a, b) => {
      let av, bv;
      if (sortBy === "submittedAt") {
        av = new Date(a.submittedAt || 0).getTime();
        bv = new Date(b.submittedAt || 0).getTime();
      } else if (sortBy === "planName") {
        av = (a.planName || "").toLowerCase();
        bv = (b.planName || "").toLowerCase();
      } else if (sortBy === "email") {
        av = (a.studentEmail || "").toLowerCase();
        bv = (b.studentEmail || "").toLowerCase();
      } else return 0;
      if (av < bv) return sortOrder === "asc" ? -1 : 1;
      if (av > bv) return sortOrder === "asc" ? 1 : -1;
      return 0;
    });

  if (hideSubmit) {
    return (
      <AdminShell slug={slug} title="Submitted Plans">
        <div
          style={{
            background: P.card,
            boxShadow: T.shadowCard,
            borderRadius: T.rCard,
            padding: "22px 24px",
            maxWidth: 620,
          }}
        >
          <div style={{ fontSize: 14, fontWeight: 600, color: P.ink, marginBottom: 8 }}>
            Plan submission is not enabled for this institution
          </div>
          <div style={{ fontSize: 13, color: P.slate, lineHeight: 1.6 }}>
            Students here export their plan as a PDF and bring it to their advisor directly, rather than routing it
            through a review queue in this tool. There is nothing to review on this page.
            <br />
            <br />
            For cohort-level insight, use{" "}
            <a href={`/admin/${slug}/courses`} style={{ color: P.link }}>
              Courses
            </a>{" "}
            or the{" "}
            <a href={`/admin/${slug}`} style={{ color: P.link }}>
              Overview
            </a>
            .
          </div>
        </div>
      </AdminShell>
    );
  }

  return (
    <AdminShell
      slug={slug}
      title={_hideReviewDecisions ? "Submitted Plans" : "Plan Review Queue"}
      count={!loading ? `${submissions.length} submission${submissions.length !== 1 ? "s" : ""}` : undefined}
    >
      {/* ── Filters ─────────────────────────────────────────────────────── */}
      <div style={{ display: "flex", gap: 12, marginBottom: 16, flexWrap: "wrap", alignItems: "flex-end" }}>
        {!_hideReviewDecisions && (
          <div>
            <div
              style={{
                fontSize: 10,
                fontWeight: 700,
                color: P.slate3,
                textTransform: "uppercase",
                letterSpacing: 0.6,
                marginBottom: 4,
              }}
            >
              Status
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              {STATUS_FILTERS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setStatusFilter(s)}
                  style={{
                    padding: "6px 12px",
                    borderRadius: T.rPill,
                    border: `1px solid ${statusFilter === s ? P.navy : P.borderMd}`,
                    background: statusFilter === s ? P.navy : P.card,
                    color: statusFilter === s ? "#fff" : P.slate,
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: "pointer",
                    textTransform: "capitalize",
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {!loading && !error && tracks.length > 0 && (
          <div>
            <label
              htmlFor="track-filter"
              style={{
                display: "block",
                fontSize: 10,
                fontWeight: 700,
                color: P.slate3,
                textTransform: "uppercase",
                letterSpacing: 0.6,
                marginBottom: 4,
              }}
            >
              {TrackWord}
            </label>
            <select
              id="track-filter"
              value={trackFilter}
              onChange={(e) => setTrackFilter(e.target.value)}
              style={SELECT_STYLE}
            >
              <option value="all">All {trackWord}s</option>
              {tracks.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {!_hideReviewDecisions && selectedIds.size > 0 && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            marginBottom: 12,
            padding: "8px 12px",
            background: P.cyanLt,
            border: `1px solid ${P.cyanBd}`,
            borderRadius: T.rMd,
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 600, color: P.cyanDk, flex: 1 }}>{selectedIds.size} selected</span>
          <button
            type="button"
            disabled={bulkLoading}
            onClick={() => handleBulkAction("approved")}
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: "4px 12px",
              borderRadius: T.rBtn,
              border: `1px solid ${P.greenBdAlt}`,
              background: P.greenLt,
              color: P.green,
              cursor: bulkLoading ? "not-allowed" : "pointer",
              opacity: bulkLoading ? 0.6 : 1,
            }}
          >
            {bulkLoading ? "…" : "Approve all"}
          </button>
          <button
            type="button"
            disabled={bulkLoading}
            onClick={() => handleBulkAction("rejected")}
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: "4px 12px",
              borderRadius: T.rBtn,
              border: `1px solid ${P.redBd}`,
              background: P.redLt,
              color: P.redDk,
              cursor: bulkLoading ? "not-allowed" : "pointer",
              opacity: bulkLoading ? 0.6 : 1,
            }}
          >
            {bulkLoading ? "…" : "Reject all"}
          </button>
          <button
            type="button"
            onClick={() => setSelectedIds(new Set())}
            style={{
              fontSize: 11,
              fontWeight: 600,
              padding: "4px 8px",
              borderRadius: T.rBtn,
              border: `1px solid ${P.borderMd}`,
              background: P.card,
              color: P.slate,
              cursor: "pointer",
            }}
          >
            Clear
          </button>
        </div>
      )}

      {loading ? (
        <AdminTable>
          <thead>
            <tr>
              {!_hideReviewDecisions && <th style={{ ...TH_STYLE, width: 32 }}></th>}
              {[
                "Student",
                "Plan",
                TrackWord,
                ...(_hideReviewDecisions ? [] : ["Status"]),
                "Courses",
                "Submitted",
                "",
              ].map((h) => (
                <th key={h} style={TH_STYLE}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <LoadingRows cols={_hideReviewDecisions ? 6 : 8} rows={8} />
        </AdminTable>
      ) : error ? (
        <ErrorBanner message={error} />
      ) : submissions.length === 0 ? (
        <div style={{ textAlign: "center", padding: "48px 0", color: P.slate3, fontSize: 13 }}>
          No {statusFilter === "all" ? "" : statusFilter} submissions found.
        </div>
      ) : sorted.length === 0 ? (
        <div style={{ textAlign: "center", padding: "48px 0", color: P.slate3, fontSize: 13 }}>
          No submissions match the selected filters.
        </div>
      ) : (
        <AdminTable>
          <thead>
            <tr>
              {!_hideReviewDecisions && (
                <th style={{ ...TH_STYLE, width: 32 }}>
                  <input
                    type="checkbox"
                    aria-label="Select all"
                    checked={sorted.length > 0 && sorted.every((s) => selectedIds.has(s.id))}
                    onChange={(e) => {
                      setSelectedIds(e.target.checked ? new Set(sorted.map((s) => s.id)) : new Set());
                    }}
                  />
                </th>
              )}
              <SortBtn col="email" sortBy={sortBy} sortOrder={sortOrder} onClick={handleSort}>
                Student
              </SortBtn>
              <SortBtn col="planName" sortBy={sortBy} sortOrder={sortOrder} onClick={handleSort}>
                Plan
              </SortBtn>
              <th style={TH_STYLE}>{TrackWord}</th>
              {!_hideReviewDecisions && <th style={TH_STYLE}>Status</th>}
              <th style={TH_STYLE}>Courses</th>
              <SortBtn col="submittedAt" sortBy={sortBy} sortOrder={sortOrder} onClick={handleSort}>
                Submitted
              </SortBtn>
              <th style={{ ...TH_STYLE, textAlign: "right" }}></th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((s) => (
              <tr
                key={s.id}
                style={{ cursor: "pointer" }}
                onClick={() => handleOpen(s)}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = P.bg;
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = "transparent";
                }}
              >
                {!_hideReviewDecisions && (
                  <td
                    style={{ ...TD_STYLE, width: 32 }}
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Select ${s.studentEmail || s.planName}`}
                      checked={selectedIds.has(s.id)}
                      onChange={(e) => {
                        setSelectedIds((prev) => {
                          const next = new Set(prev);
                          e.target.checked ? next.add(s.id) : next.delete(s.id);
                          return next;
                        });
                      }}
                    />
                  </td>
                )}
                <td
                  style={{
                    ...TD_STYLE,
                    color: P.slate2,
                    maxWidth: 220,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {s.studentEmail || "—"}
                </td>
                <td style={{ ...TD_STYLE, fontWeight: 500, color: P.ink }}>{s.planName}</td>
                <td style={{ ...TD_STYLE, fontFamily: "monospace", fontSize: 12 }}>{s.trackCode || "—"}</td>
                {!_hideReviewDecisions && (
                  <td style={TD_STYLE}>
                    <SubmissionStatusBadge status={s.status} />
                  </td>
                )}
                <td style={TD_STYLE}>{s.courseCount}</td>
                <td style={{ ...TD_STYLE, color: P.slate3, whiteSpace: "nowrap" }}>
                  {s.submittedAt ? new Date(s.submittedAt).toLocaleDateString() : "—"}
                </td>
                <td style={{ ...TD_STYLE, textAlign: "right" }}>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleOpen(s);
                    }}
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      padding: "3px 10px",
                      borderRadius: T.rBtn,
                      border: `1px solid ${P.borderMd}`,
                      background: P.card,
                      color: P.slate,
                      cursor: "pointer",
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.borderColor = P.cyan;
                      e.currentTarget.style.color = P.cyanDk;
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.borderColor = P.borderMd;
                      e.currentTarget.style.color = P.slate;
                    }}
                  >
                    {!_hideReviewDecisions && s.status === "pending" ? "Evaluate" : "View"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </AdminTable>
      )}
    </AdminShell>
  );
}
