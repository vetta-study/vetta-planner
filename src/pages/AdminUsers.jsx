// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

import { useAuth } from "@clerk/clerk-react";
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import {
  AdminShell,
  AdminTable,
  ErrorBanner,
  LoadingRows,
  SegTabs,
  SortBtn,
  StatusBadge,
  TD_STYLE,
  TH_STYLE,
} from "../components/AdminShell.jsx";
import { useAdminFetch } from "../hooks/useAdminFetch.js";
import { useAdminTenant } from "../hooks/useAdminTenant.js";
import { useTableSort } from "../hooks/useTableSort.js";
import { apiFetch } from "../lib/apiFetch.js";
import { bd, P, T } from "../lib/theme.js";

const FILTER_CONTROL_STYLE = {
  fontSize: 12,
  fontFamily: bd,
  fontWeight: 600,
  color: P.ink,
  background: P.card,
  border: `1px solid ${P.border}`,
  borderRadius: T.rMd,
  padding: "4px 8px",
  cursor: "pointer",
};

const BTN_BASE = {
  fontSize: 13,
  fontWeight: 600,
  fontFamily: bd,
  padding: "7px 18px",
  borderRadius: T.rBtn,
  cursor: "pointer",
  border: "none",
  display: "inline-flex",
  alignItems: "center",
};

const TABS = [
  { id: "users", label: "Users" },
  { id: "ai-usage", label: "AI usage" },
  { id: "share-access", label: "Coordinator link" },
];

// ── Users tab ──────────────────────────────────────────────────────────────
function UsersTab({ slug, getToken }) {
  const [users, setUsers] = useState([]);
  const [updating, setUpdating] = useState(null);
  const [updateError, setUpdateError] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [deleteError, setDeleteError] = useState(null);
  const { sortCol: sortBy, sortOrder, toggle: handleSort } = useTableSort("email", "asc");
  const [localRoles, setLocalRoles] = useState({});
  const [pendingTrackCodes, setPendingTrackCodes] = useState({});
  const [roleFilter, setRoleFilter] = useState(() => new Set(["student", "advisor", "admin"]));
  const [accessPreset, setAccessPreset] = useState("any");
  const [accessFrom, setAccessFrom] = useState("");
  const [accessTo, setAccessTo] = useState("");
  const [visitGapMinutes, setVisitGapMinutes] = useState(30);

  const { data: fetchedData, loading, error } = useAdminFetch(`/api/admin/users?tenant=${slug}`, { getToken }, [slug]);

  useEffect(() => {
    if (fetchedData) {
      setUsers(fetchedData.users || []);
      if (Number.isFinite(fetchedData.visitGapMinutes)) setVisitGapMinutes(fetchedData.visitGapMinutes);
    }
  }, [fetchedData]);

  const toggleRoleFilter = (role) => {
    setRoleFilter((prev) => {
      const next = new Set(prev);
      if (next.has(role)) next.delete(role);
      else next.add(role);
      return next;
    });
  };

  // Intake correction (spec §7.3). Its own PATCH, separate from the role
  // change: the server re-places every plan the student owns under the new
  // offset and reports back anything it could not place, which is surfaced
  // here rather than swallowed.
  const handleIntakeChange = async (userId, newIntake) => {
    try {
      setUpdating(userId);
      setUpdateError(null);
      const r = await apiFetch(`/api/admin/users?tenant=${slug}`, {
        method: "PATCH",
        body: { userId, intake: newIntake },
        getToken,
      });
      setUsers(users.map((u) => (u.userId === userId ? { ...u, intake: newIntake } : u)));
      if (r?.stranded?.length) {
        setUpdateError(
          `Intake updated, but these courses have no legal term under the new start and were left where they were: ${r.stranded.join(", ")}`
        );
      }
    } catch (e) {
      setUpdateError(e.message || "Failed to update intake");
    } finally {
      setUpdating(null);
    }
  };
  const handleRoleChange = async (userId, newRole) => {
    setLocalRoles((prev) => ({ ...prev, [userId]: newRole }));
    if (newRole === "advisor") {
      // Don't PATCH yet — wait for track code confirmation
      return;
    }
    try {
      setUpdating(userId);
      setUpdateError(null);
      await apiFetch(`/api/admin/users?tenant=${slug}`, {
        method: "PATCH",
        body: { userId, role: newRole },
        getToken,
      });
      setUsers(users.map((u) => (u.userId === userId ? { ...u, role: newRole } : u)));
      setPendingTrackCodes((prev) => {
        const n = { ...prev };
        delete n[userId];
        return n;
      });
      setLocalRoles((prev) => {
        const n = { ...prev };
        delete n[userId];
        return n;
      });
    } catch (err) {
      setUpdateError(err.message);
      setLocalRoles((prev) => {
        const n = { ...prev };
        delete n[userId];
        return n;
      });
    } finally {
      setUpdating(null);
    }
  };

  const handleTrackCodeConfirm = async (userId, trackCode) => {
    try {
      setUpdating(userId);
      setUpdateError(null);
      await apiFetch(`/api/admin/users?tenant=${slug}`, {
        method: "PATCH",
        body: { userId, role: "advisor", trackCode },
        getToken,
      });
      setUsers(users.map((u) => (u.userId === userId ? { ...u, role: "advisor", trackCode } : u)));
      setLocalRoles((prev) => {
        const n = { ...prev };
        delete n[userId];
        return n;
      });
      setPendingTrackCodes((prev) => {
        const n = { ...prev };
        delete n[userId];
        return n;
      });
    } catch (err) {
      setUpdateError(err.message);
    } finally {
      setUpdating(null);
    }
  };

  const handleDelete = async (userId) => {
    try {
      setDeletingId(userId);
      setDeleteConfirm(null);
      setDeleteError(null);
      await apiFetch(`/api/admin/users?tenant=${slug}`, { method: "DELETE", body: { userId }, getToken });
      setUsers(users.filter((u) => u.userId !== userId));
    } catch (err) {
      setDeleteError(err.message);
    } finally {
      setDeletingId(null);
    }
  };

  // The intake column only exists for a tenant that has opted in — the flag
  // is the kill switch, and a tenant without it has nothing to correct.
  // Read from useAdminTenant, NOT tenantFlags.getIntakeConfig(): admin routes
  // never call hydrateTenantConfig(), so that module-level read is always false
  // here and this column could never appear for any tenant.
  const { intakeEnabled } = useAdminTenant(slug);

  // Last-access window. `never` is a real answer, not an empty one — a student
  // who has an account but has never opened the planner is exactly who a
  // coordinator chasing an unstarted cohort is looking for, so it gets its own
  // option rather than falling out of every date range silently.
  const matchesAccess = (u) => {
    const t = u.lastSeenAt ? Date.parse(u.lastSeenAt) : null;
    if (accessPreset === "any") return true;
    if (accessPreset === "never") return t === null;
    if (accessPreset === "custom") {
      if (t === null) return false;
      // The <input type="date"> bounds are inclusive whole days in the reader's
      // own timezone, so the upper bound has to reach the end of that day.
      if (accessFrom && t < new Date(`${accessFrom}T00:00:00`).getTime()) return false;
      if (accessTo && t > new Date(`${accessTo}T23:59:59.999`).getTime()) return false;
      return true;
    }
    const days = Number(accessPreset);
    if (!Number.isFinite(days)) return true;
    return t !== null && t >= Date.now() - days * 86400000;
  };

  const filtered = users.filter((u) => roleFilter.has(u.role) && matchesAccess(u));

  const sorted = [...filtered].sort((a, b) => {
    let av, bv;
    if (sortBy === "email") {
      av = (a.email || "").toLowerCase();
      bv = (b.email || "").toLowerCase();
    } else if (sortBy === "name") {
      av = (a.name || "").toLowerCase();
      bv = (b.name || "").toLowerCase();
    } else if (sortBy === "role") {
      av = a.role || "";
      bv = b.role || "";
    } else if (sortBy === "planCount") {
      av = a.planCount || 0;
      bv = b.planCount || 0;
    } else if (sortBy === "visitCount") {
      av = a.visitCount || 0;
      bv = b.visitCount || 0;
    } else if (sortBy === "lastSeenAt") {
      // Never-accessed sorts as the oldest possible date rather than dropping
      // out of the comparison, so ascending puts those users first.
      av = a.lastSeenAt ? Date.parse(a.lastSeenAt) : 0;
      bv = b.lastSeenAt ? Date.parse(b.lastSeenAt) : 0;
    } else return 0;
    if (av < bv) return sortOrder === "asc" ? -1 : 1;
    if (av > bv) return sortOrder === "asc" ? 1 : -1;
    return 0;
  });

  return (
    <>
      {updateError && <ErrorBanner message={updateError} />}
      {deleteError && <ErrorBanner message={deleteError} />}

      {!loading && !error && users.length > 0 && (
        <div style={{ display: "flex", gap: 10, marginBottom: 14, flexWrap: "wrap", alignItems: "center" }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {["student", "advisor", "admin"].map((role) => {
              const active = roleFilter.has(role);
              return (
                <button
                  key={role}
                  type="button"
                  onClick={() => toggleRoleFilter(role)}
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    fontFamily: bd,
                    padding: "5px 12px",
                    borderRadius: T.rPill,
                    cursor: "pointer",
                    border: `1px solid ${active ? P.cyan : P.border}`,
                    background: active ? P.cyanLt : P.card,
                    color: active ? P.cyanDk : P.slate3,
                  }}
                >
                  {role}
                </button>
              );
            })}
          </div>

          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <label htmlFor="access-filter" style={{ fontSize: 12, color: P.slate3, fontFamily: bd }}>
              Last access
            </label>
            <select
              id="access-filter"
              value={accessPreset}
              onChange={(e) => setAccessPreset(e.target.value)}
              style={FILTER_CONTROL_STYLE}
            >
              <option value="any">Any time</option>
              <option value="1">Last 24 hours</option>
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
              <option value="never">Never accessed</option>
              <option value="custom">Custom range…</option>
            </select>
            {accessPreset === "custom" && (
              <>
                <input
                  type="date"
                  aria-label="Accessed on or after"
                  value={accessFrom}
                  onChange={(e) => setAccessFrom(e.target.value)}
                  style={FILTER_CONTROL_STYLE}
                />
                <span style={{ fontSize: 12, color: P.slate3 }}>→</span>
                <input
                  type="date"
                  aria-label="Accessed on or before"
                  value={accessTo}
                  onChange={(e) => setAccessTo(e.target.value)}
                  style={FILTER_CONTROL_STYLE}
                />
              </>
            )}
          </div>

          <span style={{ fontSize: 12, color: P.slate3, marginLeft: "auto" }}>
            {sorted.length} of {users.length}
          </span>
        </div>
      )}

      {loading ? (
        <AdminTable>
          <thead>
            <tr>
              {["Email", "Name", "Role", "Plans", "Logins", "Last access", "Joined", "Actions"].map((h) => (
                <th key={h} style={TH_STYLE}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <LoadingRows cols={8} rows={8} />
        </AdminTable>
      ) : error ? (
        <ErrorBanner message={error} />
      ) : users.length === 0 ? (
        <div style={{ textAlign: "center", padding: "48px 0", color: P.slate3, fontSize: 13 }}>
          No users in this tenant.
        </div>
      ) : sorted.length === 0 ? (
        <div style={{ textAlign: "center", padding: "48px 0", color: P.slate3, fontSize: 13 }}>
          No users match the selected role and last-access filters.
        </div>
      ) : (
        <AdminTable>
          <thead>
            <tr>
              <SortBtn col="email" sortBy={sortBy} sortOrder={sortOrder} onClick={handleSort}>
                Email
              </SortBtn>
              <SortBtn col="name" sortBy={sortBy} sortOrder={sortOrder} onClick={handleSort}>
                Name
              </SortBtn>
              <SortBtn col="role" sortBy={sortBy} sortOrder={sortOrder} onClick={handleSort}>
                Role
              </SortBtn>
              {intakeEnabled && <th style={TH_STYLE}>Intake</th>}
              <SortBtn col="planCount" sortBy={sortBy} sortOrder={sortOrder} onClick={handleSort}>
                Plans
              </SortBtn>
              <SortBtn col="visitCount" sortBy={sortBy} sortOrder={sortOrder} onClick={handleSort}>
                Logins
              </SortBtn>
              <SortBtn col="lastSeenAt" sortBy={sortBy} sortOrder={sortOrder} onClick={handleSort}>
                Last access
              </SortBtn>
              <th style={TH_STYLE}>Joined</th>
              <th style={TH_STYLE}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((u) => {
              const isMe = u.isSelf === true;
              return (
                <tr
                  key={u.userId}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = P.bg;
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = "transparent";
                  }}
                >
                  <td style={{ ...TD_STYLE, fontWeight: 500, color: P.ink }}>{u.email}</td>
                  <td style={TD_STYLE}>{u.name || "—"}</td>
                  <td style={TD_STYLE}>
                    {isMe ? (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <StatusBadge variant={u.role} />
                        <span style={{ fontSize: 11, color: P.slate3 }}>(you)</span>
                      </span>
                    ) : (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <select
                          value={localRoles[u.userId] ?? u.role}
                          onChange={(e) => handleRoleChange(u.userId, e.target.value)}
                          disabled={updating === u.userId}
                          style={{
                            fontSize: 12,
                            fontFamily: bd,
                            fontWeight: 600,
                            color: P.ink,
                            background: P.card,
                            border: `1px solid ${P.border}`,
                            borderRadius: T.rMd,
                            padding: "3px 8px",
                            cursor: "pointer",
                            opacity: updating === u.userId ? 0.5 : 1,
                          }}
                        >
                          <option value="student">student</option>
                          <option value="advisor">advisor</option>
                          <option value="admin">admin</option>
                        </select>
                        {(localRoles[u.userId] ?? u.role) === "advisor" && (
                          <input
                            type="text"
                            placeholder="e.g. CS"
                            value={pendingTrackCodes[u.userId] ?? u.trackCode ?? ""}
                            onChange={(e) => setPendingTrackCodes((prev) => ({ ...prev, [u.userId]: e.target.value }))}
                            onBlur={(e) => {
                              if (e.target.value.trim()) handleTrackCodeConfirm(u.userId, e.target.value.trim());
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && e.target.value.trim()) {
                                handleTrackCodeConfirm(u.userId, e.target.value.trim());
                              }
                            }}
                            disabled={updating === u.userId}
                            style={{
                              fontSize: 12,
                              fontFamily: bd,
                              color: P.ink,
                              background: P.card,
                              border: `1px solid ${P.border}`,
                              borderRadius: T.rMd,
                              padding: "3px 8px",
                              width: 72,
                              opacity: updating === u.userId ? 0.5 : 1,
                            }}
                          />
                        )}
                      </span>
                    )}
                  </td>
                  {intakeEnabled && (
                    <td style={TD_STYLE}>
                      <select
                        value={u.intake === "spring" ? "spring" : "autumn"}
                        onChange={(e) => handleIntakeChange(u.userId, e.target.value)}
                        disabled={updating === u.userId}
                        style={{
                          fontSize: 12,
                          fontFamily: bd,
                          fontWeight: 600,
                          color: P.ink,
                          background: P.card,
                          border: `1px solid ${P.border}`,
                          borderRadius: T.rMd,
                          padding: "3px 8px",
                          cursor: "pointer",
                          opacity: updating === u.userId ? 0.5 : 1,
                        }}
                      >
                        <option value="autumn">September</option>
                        <option value="spring">February</option>
                      </select>
                    </td>
                  )}
                  <td style={TD_STYLE}>{u.planCount ?? 0}</td>
                  <td style={{ ...TD_STYLE, color: u.visitCount ? P.ink : P.slate3, fontWeight: 500 }}>
                    {u.visitCount ?? 0}
                  </td>
                  <td style={{ ...TD_STYLE, color: P.slate3, whiteSpace: "nowrap" }}>
                    {u.lastSeenAt ? (
                      <span title={new Date(u.lastSeenAt).toLocaleString()}>
                        {new Date(u.lastSeenAt).toLocaleDateString()}
                      </span>
                    ) : (
                      "never"
                    )}
                  </td>
                  <td style={{ ...TD_STYLE, color: P.slate3 }}>
                    {u.createdAt ? new Date(u.createdAt).toLocaleDateString() : "—"}
                  </td>
                  <td style={{ ...TD_STYLE, textAlign: "right", whiteSpace: "nowrap" }}>
                    {isMe ? (
                      <span style={{ fontSize: 11, color: P.slate3 }}>—</span>
                    ) : deleteConfirm === u.userId ? (
                      <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                        <span style={{ fontSize: 11, color: P.redDk, fontWeight: 600 }}>Delete?</span>
                        <button
                          type="button"
                          onClick={() => handleDelete(u.userId)}
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            padding: "3px 9px",
                            borderRadius: T.rSm,
                            border: "none",
                            background: P.red,
                            color: "#fff",
                            cursor: "pointer",
                          }}
                        >
                          Yes
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteConfirm(null)}
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            padding: "3px 9px",
                            borderRadius: T.rSm,
                            border: `1px solid ${P.border}`,
                            background: P.card,
                            color: P.slate,
                            cursor: "pointer",
                          }}
                        >
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setDeleteConfirm(u.userId)}
                        disabled={deletingId === u.userId}
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          padding: "3px 10px",
                          borderRadius: T.rSm,
                          border: "1px solid transparent",
                          background: "transparent",
                          color: deletingId === u.userId ? P.slate3 : P.redDk,
                          cursor: deletingId === u.userId ? "not-allowed" : "pointer",
                          opacity: deletingId === u.userId ? 0.5 : 1,
                        }}
                        onMouseEnter={(e) => {
                          if (deletingId !== u.userId) {
                            e.currentTarget.style.borderColor = P.redBd;
                            e.currentTarget.style.color = P.redDk;
                          }
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.borderColor = "transparent";
                          e.currentTarget.style.color = P.slate;
                        }}
                      >
                        {deletingId === u.userId ? "Removing…" : "Delete"}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </AdminTable>
      )}

      <div
        style={{
          color: P.slate3,
          fontSize: 11,
          lineHeight: 1.65,
          maxWidth: 620,
          margin: "20px auto 0",
          textAlign: "center",
        }}
      >
        Role management · student / advisor / admin
        <p style={{ margin: "8px 0 0", textAlign: "left" }}>
          <strong>Logins</strong> counts separate visits, all-time: a run of activity ends and the next one counts again
          after {visitGapMinutes} minutes of inactivity, so a tab left open all afternoon is one login and coming back
          that evening is a second. It is not a count of sign-ins — students stay signed in between visits.{" "}
          <strong>Last access</strong> is the most recent recorded activity in this tenant. Both read the event log,
          which starts where analytics was first switched on for this tenant, and neither is narrowed by the filter
          above.
        </p>
        <p style={{ margin: "8px 0 0", textAlign: "left" }}>
          <strong>Delete</strong> permanently erases the student's account, plans, submissions, and activity history for
          this tenant — it cannot be undone. Dashboard totals may take up to an hour to fully catch up.
        </p>
      </div>
    </>
  );
}

// ── AI Usage tab ───────────────────────────────────────────────────────────
function UsageBadge({ status }) {
  const styles = {
    ok: { bg: P.greenLt, color: P.green },
    warning: { bg: P.amberLt, color: P.warn },
    limited: { bg: P.redLt, color: P.redDk },
  };
  const s = styles[status] || styles.ok;
  return (
    <span
      style={{
        fontSize: 11,
        fontWeight: 600,
        padding: "2px 8px",
        borderRadius: T.rSm,
        background: s.bg,
        color: s.color,
        whiteSpace: "nowrap",
      }}
    >
      {status}
    </span>
  );
}

function AIUsageTab({ slug, getToken }) {
  const [users, setUsers] = useState([]);
  const [threshold, setThreshold] = useState(10);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    (async () => {
      try {
        const data = await apiFetch(`/api/admin/rate-limits?tenant=${slug}`, { getToken });
        setUsers(data.users || []);
        setThreshold(data.threshold || 10);
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    })();
  }, [slug, getToken]);

  return (
    <>
      {error && <ErrorBanner message={error} />}

      {loading ? (
        <AdminTable>
          <thead>
            <tr>
              {["Email", "AI Calls This Month", "Status"].map((h) => (
                <th key={h} style={TH_STYLE}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <LoadingRows cols={3} rows={5} />
        </AdminTable>
      ) : !error && users.length === 0 ? (
        <div style={{ textAlign: "center", padding: "48px 0", color: P.slate3, fontSize: 13 }}>
          No AI usage this month.
        </div>
      ) : (
        !error && (
          <AdminTable>
            <thead>
              <tr>
                <th style={TH_STYLE}>Email</th>
                <th style={TH_STYLE}>AI Calls This Month</th>
                <th style={TH_STYLE}>Status</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr
                  key={u.email}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = P.bg;
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = "transparent";
                  }}
                >
                  <td
                    style={{
                      ...TD_STYLE,
                      maxWidth: 280,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {u.email}
                  </td>
                  <td style={TD_STYLE}>
                    {u.aiCallsThisMonth} / {threshold}
                  </td>
                  <td style={TD_STYLE}>
                    <UsageBadge status={u.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </AdminTable>
        )
      )}

      <div style={{ textAlign: "center", color: P.slate3, fontSize: 11, marginTop: 16 }}>
        {loading ? "Loading…" : `Quota: ${threshold} AI calls / month`}
      </div>
    </>
  );
}

// ── Share Access tab (Coordinator link) ───────────────────────────────────
function ShareAccessTab({ slug, getToken }) {
  // "track" / "column" — see useAdminTenant.trackWord.
  const { trackWord } = useAdminTenant(slug);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const [copied, setCopied] = useState(false);

  const dashboardUrl = result ? `${window.location.origin}${result.dashboardUrl}` : null;

  const handleGenerate = async () => {
    try {
      setLoading(true);
      setError(null);
      setCopied(false);
      const data = await apiFetch(`/api/admin/coordinator-token?tenant=${slug}`, { method: "POST", getToken });
      setResult(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleCopy = () => {
    if (!dashboardUrl) return;
    navigator.clipboard?.writeText(dashboardUrl);
    setCopied(true);
  };

  return (
    <>
      {error && <ErrorBanner message={error} />}

      <div style={{ background: P.card, borderRadius: T.rCard, boxShadow: T.shadowCard, padding: 20 }}>
        <div style={{ fontSize: 13, color: P.slate, marginBottom: 14, lineHeight: 1.5 }}>
          Generates a read-only link a program coordinator can open to see aggregate, anonymised usage stats for {slug}{" "}
          · {trackWord} distribution, average EC, top electives, completion rate, weekly active students, and
          new-vs-returning counts. No individual student data is ever shown.
        </div>

        <button
          type="button"
          onClick={handleGenerate}
          disabled={loading}
          style={{
            ...BTN_BASE,
            background: loading ? P.borderLt : P.cyan,
            color: loading ? P.slate3 : "#fff",
            cursor: loading ? "not-allowed" : "pointer",
          }}
          onMouseEnter={(e) => {
            if (!loading) e.currentTarget.style.background = P.cyanDk;
          }}
          onMouseLeave={(e) => {
            if (!loading) e.currentTarget.style.background = P.cyan;
          }}
        >
          {loading ? "Generating…" : result ? "Generate new link (revokes the old one)" : "Generate dashboard link"}
        </button>

        {result && (
          <div style={{ marginTop: 18, paddingTop: 16, borderTop: `1px solid ${P.borderLt}` }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: P.warn, marginBottom: 8 }}>
              This link is shown once. Copy it now — it will not be displayed again.
            </div>
            <div
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                background: P.bg,
                borderRadius: T.rMd,
                padding: "8px 10px",
              }}
            >
              <code style={{ fontSize: 12, color: P.ink, wordBreak: "break-all", flex: 1 }}>{dashboardUrl}</code>
              <button
                type="button"
                onClick={handleCopy}
                style={{
                  ...BTN_BASE,
                  fontSize: 11,
                  padding: "5px 10px",
                  background: copied ? P.greenLt : P.card,
                  color: copied ? P.green : P.slate,
                  border: `1px solid ${copied ? P.green : P.border}`,
                }}
                onMouseEnter={(e) => {
                  if (!copied) {
                    e.currentTarget.style.borderColor = P.cyan;
                    e.currentTarget.style.color = P.cyanDk;
                  }
                }}
                onMouseLeave={(e) => {
                  if (!copied) {
                    e.currentTarget.style.borderColor = P.border;
                    e.currentTarget.style.color = P.slate;
                  }
                }}
              >
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
            <div style={{ fontSize: 11, color: P.slate3, marginTop: 8 }}>
              Expires {new Date(result.expiresAt).toLocaleDateString()}. The previous link (if any) stays valid for 24
              hours so it doesn't break an already-open tab.
            </div>
          </div>
        )}
      </div>
    </>
  );
}

// ── Main component ─────────────────────────────────────────────────────────
export default function AdminUsers() {
  const { slug } = useParams();
  const { getToken } = useAuth();
  const [activeTab, setActiveTab] = useState("users");

  return (
    <AdminShell slug={slug} title="People & access">
      <SegTabs tabs={TABS} active={activeTab} onChange={setActiveTab} label="People and access" />
      {activeTab === "users" && <UsersTab slug={slug} getToken={getToken} />}
      {activeTab === "ai-usage" && <AIUsageTab slug={slug} getToken={getToken} />}
      {activeTab === "share-access" && <ShareAccessTab slug={slug} getToken={getToken} />}
    </AdminShell>
  );
}
