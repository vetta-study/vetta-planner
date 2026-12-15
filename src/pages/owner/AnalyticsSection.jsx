// Owner Command Center — Analytics section (docs/archive/owner-analytics-dashboard-plan.md).
// Self-fetching, same precedent as ./GrowthSection.jsx's
// GrowthSection: its own useEffect against /api/owner/analytics, decoupled
// from Owner.jsx's eager `ACTIONS` Promise.allSettled burst on purpose — this
// one action alone fans out to ~25 queries server-side, and Owner.jsx has no
// expand/collapse UI anywhere else to gate a "first expand" fetch behind.

import { useEffect, useState } from "react";
import { ErrorBanner, KPISkeleton } from "../../components/AdminShell.jsx";
import { Empty, KPICard, Section } from "../../components/adminCharts.jsx";
import { apiFetch } from "../../lib/apiFetch.js";
import { bd, P } from "../../lib/theme.js";
import { useIsMobile } from "../../lib/useIsMobile.js";

function fmtPct(v) {
  return v == null ? "—" : `${(v * 100).toFixed(0)}%`;
}
function fmtInt(v) {
  return (Number(v) || 0).toLocaleString();
}
function fmtNum1(v) {
  return v == null ? "—" : Number(v).toFixed(1);
}

function ByTenantList({ rows }) {
  if (!rows?.length) return <Empty label="No data yet" />;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      {rows.map((r) => (
        <div key={r.tenantSlug} style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
          <span style={{ color: P.slate2 }}>{r.tenantSlug}</span>
          <span style={{ color: P.ink, fontWeight: 600 }}>{fmtInt(r.count)}</span>
        </div>
      ))}
    </div>
  );
}

// Renders one §10 tile-group. `group` is either the section's data object or
// { error: "unavailable" } (this group's Promise.allSettled entry rejected
// server-side) — the other groups on the page are unaffected.
function TileGroup({ title, subtitle, group, isMobile, children }) {
  if (group?.error) {
    return (
      <Section title={title} subtitle={subtitle}>
        <div style={{ fontSize: 12, color: P.slate3, fontStyle: "italic" }}>
          Not measured — this section's data was unavailable this load.
        </div>
      </Section>
    );
  }
  return (
    <Section title={title} subtitle={subtitle}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: isMobile ? "1fr 1fr" : "repeat(4, 1fr)",
          gap: isMobile ? 8 : 12,
        }}
      >
        {children}
      </div>
    </Section>
  );
}

function FunnelBars({ title, steps }) {
  if (!steps || steps.error) {
    return (
      <Section title={title}>
        <div style={{ fontSize: 12, color: P.slate3, fontStyle: "italic" }}>Not measured — unavailable this load.</div>
      </Section>
    );
  }
  const maxCount = steps[0]?.count || 1;
  return (
    <Section title={title}>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {steps.map((s) => (
          <div key={s.step}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                fontSize: 11,
                color: P.slate2,
                marginBottom: 3,
              }}
            >
              <span>{s.step}</span>
              <span>
                {fmtInt(s.count)}
                {s.conversionFromPrevPct != null && (
                  <span style={{ color: P.slate3, marginLeft: 6 }}>({fmtPct(s.conversionFromPrevPct)} of prev)</span>
                )}
              </span>
            </div>
            <div style={{ height: 8, background: P.bg, borderRadius: 4, overflow: "hidden" }}>
              <div
                style={{
                  height: "100%",
                  width: `${maxCount > 0 ? Math.max(2, (s.count / maxCount) * 100) : 0}%`,
                  background: P.link,
                  borderRadius: 4,
                }}
              />
            </div>
          </div>
        ))}
      </div>
    </Section>
  );
}

export default function AnalyticsSection({ getToken }) {
  const isMobile = useIsMobile();
  const [state, setState] = useState({ data: null, error: null });

  useEffect(() => {
    let cancelled = false;
    apiFetch("/api/owner/analytics", { getToken })
      .then((data) => {
        if (!cancelled) setState({ data, error: null });
      })
      .catch((error) => {
        if (!cancelled) setState({ data: null, error });
      });
    return () => {
      cancelled = true;
    };
  }, [getToken]);

  if (state.error) {
    return (
      <div style={{ borderTop: `1px solid ${P.borderMd}`, paddingTop: 20 }}>
        <h2 style={{ fontSize: 13, fontWeight: 600, color: P.ink, margin: "0 0 12px" }}>Analytics</h2>
        <ErrorBanner message={`Failed to load analytics: ${state.error.message}`} />
      </div>
    );
  }
  if (!state.data) {
    return (
      <div style={{ borderTop: `1px solid ${P.borderMd}`, paddingTop: 20, fontFamily: bd }}>
        <h2 style={{ fontSize: 13, fontWeight: 600, color: P.ink, margin: "0 0 12px" }}>Analytics</h2>
        <KPISkeleton count={isMobile ? 2 : 4} />
      </div>
    );
  }

  const d = state.data;
  const acq = d.acquisition?.error ? null : d.acquisition;
  const eng = d.engagement?.error ? null : d.engagement;
  const plans = d.plans?.error ? null : d.plans;
  const ai = d.ai?.error ? null : d.ai;
  const review = d.review?.error ? null : d.review;
  const retention = d.retention?.error ? null : d.retention;
  const quality = d.quality?.error ? null : d.quality;

  return (
    <div
      style={{
        borderTop: `1px solid ${P.borderMd}`,
        paddingTop: 20,
        display: "flex",
        flexDirection: "column",
        gap: 16,
      }}
    >
      <h2 style={{ fontSize: 13, fontWeight: 600, color: P.ink, margin: 0 }}>Analytics</h2>

      <TileGroup title="🟢 Acquisition" group={d.acquisition} isMobile={isMobile}>
        <div>
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: P.slate,
              textTransform: "uppercase",
              letterSpacing: 0.6,
              marginBottom: 5,
            }}
          >
            New sign-ups (7d)
          </div>
          <ByTenantList rows={acq?.newSignupsByTenant} />
        </div>
        <KPICard label="Activation rate (7d)" value={fmtPct(acq?.activationRate)} />
        <KPICard label="AI-on-entry rate (7d)" value={fmtPct(acq?.aiOnEntryRate)} />
      </TileGroup>

      <TileGroup title="🔵 Engagement" group={d.engagement} isMobile={isMobile}>
        <div>
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: P.slate,
              textTransform: "uppercase",
              letterSpacing: 0.6,
              marginBottom: 5,
            }}
          >
            WAU (7d)
          </div>
          <ByTenantList rows={eng?.wauByTenant} />
        </div>
        <KPICard
          label="Stickiness (DAU/MAU)"
          value={eng?.stickiness != null ? `${fmtNum1(eng.stickiness * 100)}%` : "—"}
        />
        <KPICard label="Returning users (7d)" value={fmtPct(eng?.returningRate)} />
        <KPICard
          label="Median session (7d)"
          value={eng?.medianSessionDurationS != null ? `${Math.round(eng.medianSessionDurationS)}s` : "—"}
        />
      </TileGroup>

      <TileGroup title="📋 Plans" group={d.plans} isMobile={isMobile}>
        <KPICard label="Plans created (7d)" value={fmtInt(plans?.plansCreatedThisWeek)} />
        <KPICard
          label="Time to first plan"
          value={
            plans?.medianTimeToFirstPlanMinutes != null ? `${Math.round(plans.medianTimeToFirstPlanMinutes)} min` : "—"
          }
        />
        <KPICard label="Submission rate (30d)" value={fmtPct(plans?.submissionRate30d)} />
        <KPICard
          label="Validation block rate (7d)"
          value={fmtPct(plans?.validationBlockRate)}
          help="Of validation attempts, not submission attempts"
        />
      </TileGroup>

      <TileGroup title="🤖 AI" group={d.ai} isMobile={isMobile}>
        <div>
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: P.slate,
              textTransform: "uppercase",
              letterSpacing: 0.6,
              marginBottom: 5,
            }}
          >
            Calls by mode (7d)
          </div>
          {ai?.callsByMode?.length ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {ai.callsByMode.map((m) => (
                <div
                  key={m.mode || "unknown"}
                  style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}
                >
                  <span style={{ color: P.slate2 }}>{m.mode || "(unknown)"}</span>
                  <span style={{ color: P.ink, fontWeight: 600 }}>{fmtInt(m.count)}</span>
                </div>
              ))}
            </div>
          ) : (
            <Empty label="No AI calls this week" />
          )}
        </div>
        <KPICard label="Accept rate (7d)" value={fmtPct(ai?.acceptRate)} />
        <KPICard
          label="AI-assisted lift"
          value={ai?.assistedSubmissionLift != null ? fmtPct(ai.assistedSubmissionLift) : "—"}
        />
        <KPICard label="AI error rate (7d)" value={fmtPct(ai?.errorRate)} />
      </TileGroup>

      <TileGroup title="📬 Review" group={d.review} isMobile={isMobile}>
        <KPICard label="Submissions pending" value={fmtInt(review?.submissionsPending)} />
        <KPICard label="Approval rate (30d)" value={fmtPct(review?.approvalRate30d)} />
        <KPICard
          label="Median turnaround"
          value={review?.medianTurnaroundHours != null ? `${Math.round(review.medianTurnaroundHours)}h` : "—"}
        />
        <div>
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: P.slate,
              textTransform: "uppercase",
              letterSpacing: 0.6,
              marginBottom: 5,
            }}
          >
            Advisor WAU (7d)
          </div>
          <ByTenantList rows={review?.advisorWauByTenant} />
        </div>
      </TileGroup>

      <TileGroup title="📈 Retention" group={d.retention} isMobile={isMobile}>
        <KPICard label="D1 retention" value={fmtPct(retention?.d1Retention)} />
        <KPICard label="D7 retention" value={fmtPct(retention?.d7Retention)} />
        <KPICard label="D30 retention" value={fmtPct(retention?.d30Retention)} />
        <KPICard label="Healthy student cohort" value={fmtInt(retention?.healthyStudentCohortSize)} />
      </TileGroup>

      <TileGroup title="🔧 Quality" group={d.quality} isMobile={isMobile}>
        <KPICard label="API errors (7d)" value={fmtInt(quality?.apiErrors7d)} />
      </TileGroup>

      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 16 }}>
        <FunnelBars title="F1 · Student core" steps={d.funnelF1} />
        <FunnelBars title="F2 · Activation micro-funnel" steps={d.funnelF2} />
        <FunnelBars title="F3 · AI value funnel" steps={d.funnelF3} />
        <FunnelBars title="F4 · Advisor funnel" steps={d.funnelF4} />
      </div>
    </div>
  );
}
