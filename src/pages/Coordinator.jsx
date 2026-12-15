// Coordinator dashboard — /coordinator/:slug?token=...
// Public, read-only, token-gated view of aggregate (anonymised) usage stats
// for program coordinators. No authentication — the token is the capability
// key (see api/coordinator.js + api/_lib/coordinatorAuth.js).

import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { KPICard, Section } from "../components/adminCharts.jsx";
import { ChromeBar } from "../components/ChromeBar.jsx";
import { useAdminTenant } from "../hooks/useAdminTenant.js";
import { apiFetch } from "../lib/apiFetch.js";
import { bd, P, T } from "../lib/theme.js";

// The token is a 30-day capability to a per-student list (names, emails). It
// arrives in the link's query string; it is taken once, dropped from the
// address bar (and so from history, PostHog's $current_url and Sentry's
// request.url), kept for this tab only, and sent as a Bearer header — never
// in a request URL (security register OPEN-39).
const tokenKey = (slug) => `vetta.coordinatorToken.${slug}`;

function takeCoordinatorToken(slug, fromUrl) {
  try {
    if (fromUrl) {
      sessionStorage.setItem(tokenKey(slug), fromUrl);
      return fromUrl;
    }
    return sessionStorage.getItem(tokenKey(slug));
  } catch {
    return fromUrl || null;
  }
}

const authHeader = (token) => ({ Authorization: `Bearer ${token}` });

function Empty() {
  return <div style={{ color: P.slate3, fontSize: 12, fontStyle: "italic" }}>No data yet</div>;
}

function BarRow({ label, value, peak }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
      <div style={{ width: 110, fontSize: 12, color: P.slate, flexShrink: 0 }}>{label}</div>
      <div style={{ flex: 1, background: P.borderLt, borderRadius: 2, height: 8, position: "relative" }}>
        <div
          style={{
            position: "absolute",
            inset: "0 auto 0 0",
            width: `${Math.round((value / (peak || 1)) * 100)}%`,
            background: P.cyan,
            borderRadius: 2,
          }}
        />
      </div>
      <div style={{ fontSize: 12, fontWeight: 600, color: P.ink, width: 28, textAlign: "right", flexShrink: 0 }}>
        {value}
      </div>
    </div>
  );
}

// ── Flag chip ─────────────────────────────────────────────────────────────────

function FlagChip({ active, label, color, bg }) {
  if (!active) return null;
  return (
    <span
      style={{
        display: "inline-block",
        fontSize: 10,
        fontWeight: 700,
        color,
        background: bg,
        border: `1px solid ${color}40`,
        borderRadius: 4,
        padding: "1px 6px",
        marginRight: 4,
        letterSpacing: 0.3,
      }}
    >
      {label}
    </span>
  );
}

function StatusBadge({ status }) {
  const cfg = {
    pending: { label: "Pending", color: P.warn, bg: P.warnLt },
    approved: { label: "Approved", color: P.green, bg: P.greenLt },
    rejected: { label: "Rejected", color: P.red, bg: P.redLt },
  }[status] || { label: status, color: P.slate2, bg: P.borderLt };
  return (
    <span
      style={{
        display: "inline-block",
        fontSize: 10,
        fontWeight: 700,
        color: cfg.color,
        background: cfg.bg,
        borderRadius: 4,
        padding: "2px 7px",
        letterSpacing: 0.3,
      }}
    >
      {cfg.label}
    </span>
  );
}

// ── Cohort view ───────────────────────────────────────────────────────────────

function CohortView({ slug, token }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey is a trigger-only dep, not read in body
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const json = await apiFetch(`/api/coordinator?tenant=${encodeURIComponent(slug)}&view=cohort`, {
          signal: controller.signal,
          headers: authHeader(token),
        });
        setData(json);
      } catch (err) {
        if (err.name !== "AbortError") setError(err.message);
        else setError("Request timed out. Please try again.");
      } finally {
        clearTimeout(timeout);
        setLoading(false);
      }
    })();
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [slug, token, refreshKey]);

  if (loading) return <div style={{ color: P.slate2, fontSize: 13, padding: 24 }}>Loading cohort data…</div>;
  if (error) {
    const isExpired = error === "Invalid or expired token";
    return (
      <div
        style={{
          color: P.redDk,
          fontSize: 13,
          padding: "16px 20px",
          background: P.redLt,
          borderRadius: T.rMd,
          border: `1px solid ${P.redBd}`,
        }}
      >
        {isExpired
          ? "Access link expired. Ask your administrator to generate a new link from Admin → Coordinator Workspace."
          : error}
      </div>
    );
  }

  const { cohort } = data;
  const { rows, summary, rules } = cohort;

  const hasFlags = (r) => r.flags.ecOutOfRange || r.flags.noProfileCourse || r.flags.noSubmission;

  return (
    <div>
      {/* Summary bar */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
          gap: 12,
          marginBottom: 20,
        }}
      >
        <KPICard label="Submitted plans" value={summary.submittedPlans} sub={`of ${summary.totalPlans} total`} />
        <KPICard
          label="Not yet submitted"
          value={summary.notSubmittedCount}
          sub={
            summary.semesterStartAt
              ? `since ${new Date(summary.semesterStartAt).toLocaleDateString()}`
              : "semester start not set"
          }
        />
        <KPICard label="EC range" value={`${rules.minTotalEC}–${rules.maxTotalEC}`} sub="EC target for this tenant" />
        <KPICard label="At-risk students" value={rows.filter(hasFlags).length} sub="one or more flags raised" />
      </div>

      {rows.length === 0 ? (
        <div
          style={{
            background: P.card,
            border: `1px solid ${P.borderMd}`,
            borderRadius: T.rCard,
            padding: "32px 24px",
            textAlign: "center",
            color: P.slate3,
            fontSize: 13,
          }}
        >
          No submitted plans yet. Students will appear here once they submit for review.
        </div>
      ) : (
        <div
          style={{
            background: P.card,
            border: `1px solid ${P.borderMd}`,
            borderRadius: T.rCard,
            overflowX: "auto",
          }}
        >
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, minWidth: 560 }}>
            <thead>
              <tr style={{ borderBottom: `1px solid ${P.borderMd}`, background: P.bg }}>
                {["Student", "Track / Profile", "EC", "Status", "Submitted", "Flags"].map((h) => (
                  <th
                    key={h}
                    style={{
                      textAlign: "left",
                      padding: "10px 14px",
                      fontSize: 11,
                      fontWeight: 700,
                      color: P.slate,
                      textTransform: "uppercase",
                      letterSpacing: 0.5,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const flagged = hasFlags(r);
                return (
                  <tr
                    key={r.submissionId || r.userId}
                    style={{
                      borderBottom: i < rows.length - 1 ? `1px solid ${P.borderLt}` : "none",
                      background: flagged ? `${P.warn}08` : "transparent",
                    }}
                  >
                    <td style={{ padding: "10px 14px" }}>
                      <div style={{ fontWeight: 600, color: P.ink }}>{r.userName || "—"}</div>
                      <div style={{ fontSize: 11, color: P.slate3 }}>{r.userEmail}</div>
                    </td>
                    <td style={{ padding: "10px 14px", color: P.slate }}>
                      <div>{r.trackCode || "—"}</div>
                      {r.profileCode && <div style={{ fontSize: 11, color: P.slate3 }}>{r.profileCode}</div>}
                    </td>
                    <td style={{ padding: "10px 14px", fontWeight: 600 }}>
                      <span
                        style={{
                          color:
                            r.flags.ecOutOfRange === true ? P.red : r.flags.ecOutOfRange === false ? P.green : P.ink,
                        }}
                      >
                        {r.totalEc !== null ? `${Math.round(r.totalEc * 10) / 10} EC` : "—"}
                      </span>
                    </td>
                    <td style={{ padding: "10px 14px" }}>
                      {r.submissionStatus ? <StatusBadge status={r.submissionStatus} /> : "—"}
                    </td>
                    <td style={{ padding: "10px 14px", color: P.slate2, fontSize: 12, whiteSpace: "nowrap" }}>
                      {r.submittedAt ? new Date(r.submittedAt).toLocaleDateString() : "—"}
                    </td>
                    <td style={{ padding: "10px 14px" }}>
                      {!flagged && <span style={{ color: P.slate3, fontSize: 11 }}>—</span>}
                      <FlagChip active={r.flags.ecOutOfRange === true} label="EC" color={P.red} bg={P.redLt} />
                      <FlagChip
                        active={r.flags.noProfileCourse === true}
                        label="No specialization"
                        color={P.warn}
                        bg={P.warnLt}
                      />
                      <FlagChip
                        active={r.flags.noSubmission === true}
                        label="Not submitted"
                        color={P.warn}
                        bg={P.warnLt}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ fontSize: 11, color: P.slate3, marginTop: 12, display: "flex", alignItems: "center", gap: 12 }}>
        <span>
          Last updated {new Date(cohort.computedAt).toLocaleString()} · Only students who have submitted a plan are
          shown.
        </span>
        <button
          type="button"
          onClick={() => setRefreshKey((k) => k + 1)}
          style={{
            fontSize: 11,
            color: P.blue,
            background: "none",
            border: "none",
            cursor: "pointer",
            padding: 0,
            textDecoration: "underline",
          }}
        >
          Refresh
        </button>
      </div>
    </div>
  );
}

// ── Tab bar ───────────────────────────────────────────────────────────────────

function TabBar({ active, onChange }) {
  const tabs = [
    { id: "aggregate", label: "Overview" },
    { id: "cohort", label: "Cohort" },
  ];
  return (
    <div style={{ display: "flex", gap: 2, marginBottom: 20, borderBottom: `1px solid ${P.borderMd}` }}>
      {tabs.map((t) => (
        <button
          type="button"
          key={t.id}
          onClick={() => onChange(t.id)}
          style={{
            background: "none",
            border: "none",
            borderBottom: active === t.id ? `2px solid ${P.cyan}` : "2px solid transparent",
            padding: "8px 16px",
            fontSize: 14,
            fontWeight: active === t.id ? 700 : 500,
            color: active === t.id ? P.cyan : P.slate2,
            cursor: "pointer",
            marginBottom: -1,
            fontFamily: bd,
          }}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function Coordinator() {
  const { slug } = useParams();
  // "Track" / "Column" — see useAdminTenant.trackWord. The tenant row this
  // reads is public (/api/tenants), so the token-only coordinator view can
  // use the same vocabulary as the signed-in admin console.
  const { trackWord } = useAdminTenant(slug);
  const [searchParams, setSearchParams] = useSearchParams();
  const [token] = useState(() => takeCoordinatorToken(slug, searchParams.get("token")));
  useEffect(() => {
    if (!searchParams.has("token")) return;
    const next = new URLSearchParams(searchParams);
    next.delete("token");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState("aggregate");

  useEffect(() => {
    if (!token) {
      // Expected for a bookmark or a new tab: the token is kept per tab only.
      setError(
        "Missing access token. Open the dashboard link from your email again — for security, it is not kept in bookmarks or new tabs."
      );
      setLoading(false);
      return;
    }
    (async () => {
      try {
        const json = await apiFetch(`/api/coordinator?tenant=${encodeURIComponent(slug)}`, {
          headers: authHeader(token),
        });
        setData(json);
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    })();
  }, [slug, token]);

  if (loading) {
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: bd,
          color: P.slate2,
        }}
      >
        Loading…
      </div>
    );
  }

  if (error) {
    const isExpired = error === "Invalid or expired token";
    return (
      <div
        style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: bd }}
      >
        <div
          style={{
            background: P.redLt,
            color: P.redDk,
            border: `1px solid ${P.redBd}`,
            borderRadius: T.rMd,
            padding: "20px 24px",
            maxWidth: 400,
            textAlign: "center",
          }}
        >
          {isExpired ? (
            <>
              <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 8 }}>Access link expired</div>
              <div style={{ fontSize: 13, lineHeight: 1.6, marginBottom: 12 }}>
                Coordinator access links expire periodically. Ask your program administrator to generate a new link from
                the Admin panel under <strong>Coordinator Workspace</strong>.
              </div>
            </>
          ) : (
            error
          )}
        </div>
      </div>
    );
  }

  const stats = data.stats;
  const trackPeak = Math.max(...stats.trackDistribution.map((r) => r.count), 1);
  const electivePeak = Math.max(...stats.topElectives.map((r) => r.count), 1);

  return (
    <div style={{ minHeight: "100vh", background: P.bg, fontFamily: bd, display: "flex", flexDirection: "column" }}>
      <ChromeBar />
      <div style={{ flex: 1, padding: "32px 24px" }}>
        <div style={{ maxWidth: 960, margin: "0 auto" }}>
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 20, fontWeight: 700, color: P.ink }}>
              {data.tenant.name} · Coordinator Dashboard
            </div>
            <div style={{ fontSize: 12, color: P.slate3, marginTop: 4 }}>
              {tab === "aggregate"
                ? "Aggregate, anonymised usage stats. No individual student data is shown."
                : "Per-student cohort view. Only students who have submitted a plan are listed."}
            </div>
          </div>

          <TabBar active={tab} onChange={setTab} />

          {tab === "aggregate" && (
            <>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
                  gap: 12,
                  marginBottom: 20,
                }}
              >
                <KPICard label="Avg. EC per plan" value={stats.avgEc ?? "—"} />
                <KPICard
                  label="Plan completion rate"
                  value={stats.completionRate !== null ? `${stats.completionRate}%` : "—"}
                />
                <KPICard label="New students (this week)" value={stats.newVsReturning.new} />
                <KPICard label="Returning students (this week)" value={stats.newVsReturning.returning} />
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                  gap: 16,
                  marginBottom: 16,
                }}
              >
                <Section title={`${trackWord[0].toUpperCase() + trackWord.slice(1)} distribution`}>
                  {stats.trackDistribution.length === 0 ? (
                    <Empty />
                  ) : (
                    stats.trackDistribution.map((r) => (
                      <BarRow
                        key={r.trackCode || "unset"}
                        label={r.trackCode || "(unset)"}
                        value={r.count}
                        peak={trackPeak}
                      />
                    ))
                  )}
                </Section>

                <Section title="Top electives">
                  {stats.topElectives.length === 0 ? (
                    <Empty />
                  ) : (
                    stats.topElectives.map((r) => (
                      <BarRow key={r.courseCode} label={r.courseCode} value={r.count} peak={electivePeak} />
                    ))
                  )}
                </Section>
              </div>

              <Section title="Weekly active students (last 8 weeks)">
                {stats.wauTrend.length === 0 ? (
                  <Empty />
                ) : (
                  <div style={{ display: "flex", alignItems: "flex-end", gap: 6, height: 80 }}>
                    {stats.wauTrend.map((w) => {
                      const peak = Math.max(...stats.wauTrend.map((r) => r.wau), 1);
                      return (
                        <div key={w.week} style={{ flex: 1, textAlign: "center" }}>
                          <div
                            style={{
                              background: P.cyan,
                              borderRadius: "3px 3px 0 0",
                              height: `${Math.max(4, Math.round((w.wau / peak) * 64))}px`,
                            }}
                            title={`${w.wau} active`}
                          />
                          <div style={{ fontSize: 10, color: P.slate3, marginTop: 4 }}>{w.wau}</div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Section>

              <div style={{ fontSize: 11, color: P.slate3, marginTop: 16, textAlign: "center" }}>
                Last updated {new Date(stats.computedAt).toLocaleString()}
              </div>
            </>
          )}

          {tab === "cohort" && <CohortView slug={slug} token={token} />}
        </div>
      </div>
    </div>
  );
}
