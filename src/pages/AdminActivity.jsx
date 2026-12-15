// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

import { useAuth } from "@clerk/clerk-react";
import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { AdminShell, AdminTable, ErrorBanner, SELECT_STYLE, TD_STYLE, TH_STYLE } from "../components/AdminShell.jsx";
import { apiFetch } from "../lib/apiFetch.js";
import { P, T } from "../lib/theme.js";
import { eventLabel, TypeBadge } from "./adminActivity/eventMeta.jsx";

// The event types the filter offers (the ones the server logs by name).
const FILTER_TYPES = [
  "plan_created",
  "plan_updated",
  "ai_call",
  "share_link_opened",
  "courses_imported",
  "course_deleted",
  "user_role_changed",
  "plan_validation",
];

const FILTER_LABEL_STYLE = {
  display: "block",
  fontSize: 11,
  fontWeight: 600,
  color: P.slate2,
  marginBottom: 4,
  textTransform: "uppercase",
  letterSpacing: 0.4,
};

function formatPayload(type, payload) {
  if (!payload || Object.keys(payload).length === 0) return "—";
  const p = payload;
  switch (type) {
    case "ai_call":
      return (
        [
          p.mode && `mode: ${p.mode}`,
          p.tenant && `tenant: ${p.tenant}`,
          p.calls_used != null && `call #${p.calls_used}`,
        ]
          .filter(Boolean)
          .join(" · ") || "—"
      );
    case "plan_created":
    case "plan_updated":
      return (
        [
          p.name && `"${p.name}"`,
          p.variant && `variant ${p.variant}`,
          p.courseCount != null && `${p.courseCount} courses`,
        ]
          .filter(Boolean)
          .join(" · ") || "—"
      );
    case "user_role_changed":
      return (
        [p.newRole && `→ ${p.newRole}`, p.targetUserId && `user ${String(p.targetUserId).slice(0, 8)}`]
          .filter(Boolean)
          .join(" · ") || "—"
      );
    case "courses_imported":
      return p.courseCount != null ? `${p.courseCount} courses imported` : "—";
    case "course_deleted":
      return p.courseCode ? `course: ${p.courseCode}` : "—";
    case "share_link_opened":
      return p.planId ? `plan: ${String(p.planId).slice(0, 8)}` : "—";
    case "plan_validation":
      return (
        [p.result && `result: ${p.result}`, p.errors != null && `${p.errors} errors`].filter(Boolean).join(" · ") || "—"
      );
    default:
      return Object.entries(p)
        .slice(0, 3)
        .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
        .join(" · ");
  }
}

export default function AdminActivity() {
  const { slug } = useParams();
  const { getToken } = useAuth();
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [typeFilter, setTypeFilter] = useState("all");
  const [limit, setLimit] = useState(100);
  const [since, setSince] = useState("");

  const fetchActivity = useCallback(
    async (type, lim, sinceDate) => {
      try {
        setLoading(true);
        let url = `/api/admin/activity?tenant=${slug}&type=${type}&limit=${lim}`;
        if (sinceDate) url += `&since=${encodeURIComponent(sinceDate)}`;
        const data = await apiFetch(url, { getToken });
        setEvents(data.events || []);
        setError(null);
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    },
    [slug, getToken]
  );

  useEffect(() => {
    fetchActivity(typeFilter, limit, since);
  }, [typeFilter, limit, since, fetchActivity]);

  return (
    <AdminShell
      slug={slug}
      title="Activity"
      count={!loading ? `${events.length} event${events.length !== 1 ? "s" : ""}` : undefined}
    >
      {/* Filters */}
      <div style={{ display: "flex", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
        <div>
          <label htmlFor="type-filter" style={FILTER_LABEL_STYLE}>
            Event type
          </label>
          <select
            id="type-filter"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            style={SELECT_STYLE}
          >
            <option value="all">All events</option>
            {FILTER_TYPES.map((t) => (
              <option key={t} value={t}>
                {eventLabel(t)}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="limit-select" style={FILTER_LABEL_STYLE}>
            Show last
          </label>
          <select
            id="limit-select"
            value={limit}
            onChange={(e) => setLimit(parseInt(e.target.value, 10))}
            style={SELECT_STYLE}
          >
            <option value={50}>50 events</option>
            <option value={100}>100 events</option>
            <option value={500}>500 events</option>
            <option value={1000}>1000 events</option>
          </select>
        </div>

        <div>
          <label htmlFor="since-input" style={FILTER_LABEL_STYLE}>
            Since
          </label>
          <input
            id="since-input"
            type="date"
            value={since}
            onChange={(e) => setSince(e.target.value)}
            style={{ ...SELECT_STYLE, colorScheme: "light" }}
          />
        </div>
      </div>

      {error && <ErrorBanner message={error} />}

      {loading ? (
        <AdminTable>
          <thead>
            <tr>
              {["Event", "User", "Details", "Time"].map((h) => (
                <th key={h} style={TH_STYLE}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: 10 }).map((_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: skeleton placeholder
              <tr key={i}>
                {[80, 200, 260, 130].map((w, j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: skeleton placeholder
                  <td key={j} style={{ padding: "9px 14px", borderBottom: `1px solid ${P.borderLt}` }}>
                    <div style={{ height: 11, borderRadius: T.rSm, background: P.borderLt, width: w }} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </AdminTable>
      ) : events.length === 0 ? (
        <div style={{ textAlign: "center", padding: "48px 0", color: P.slate3, fontSize: 13 }}>No events found.</div>
      ) : (
        <AdminTable>
          <thead>
            <tr>
              <th style={{ ...TH_STYLE, width: 120 }}>Event</th>
              <th style={TH_STYLE}>User</th>
              <th style={TH_STYLE}>Details</th>
              <th style={{ ...TH_STYLE, whiteSpace: "nowrap" }}>Time</th>
            </tr>
          </thead>
          <tbody>
            {events.map((e) => (
              <tr
                key={e.id}
                onMouseEnter={(ev) => {
                  ev.currentTarget.style.background = P.bg;
                }}
                onMouseLeave={(ev) => {
                  ev.currentTarget.style.background = "transparent";
                }}
              >
                <td style={{ ...TD_STYLE, paddingLeft: 14 }}>
                  <TypeBadge type={e.type} />
                </td>
                <td
                  style={{
                    ...TD_STYLE,
                    maxWidth: 240,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {e.userEmail || "—"}
                </td>
                <td
                  style={{
                    ...TD_STYLE,
                    color: P.slate2,
                    maxWidth: 340,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {formatPayload(e.type, e.payload)}
                </td>
                <td style={{ ...TD_STYLE, color: P.slate3, whiteSpace: "nowrap" }}>
                  {e.createdAt ? new Date(e.createdAt).toLocaleString() : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </AdminTable>
      )}

      <div style={{ textAlign: "center", color: P.slate3, fontSize: 11, marginTop: 16 }}>
        {loading ? "Loading…" : `${events.length} event${events.length !== 1 ? "s" : ""} · append-only log`}
      </div>
    </AdminShell>
  );
}
