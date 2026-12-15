// Owner-only Command Center — /owner, reachable by URL only (no nav link).
// Cross-tenant analytics for the platform owner (docs/archive/owner-command-center-plan.md).
// Server (api/owner/[action].js) is the sole authority — this page's guard is
// UX only; a 401/403 on the `overview` fetch redirects home.

import { useAuth } from "@clerk/clerk-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AdminTable, ErrorBanner, KPISkeleton, LoadingRows, TD_STYLE, TH_STYLE } from "../components/AdminShell.jsx";
import {
  BarChart,
  Empty,
  KPICard,
  Pill,
  SEVERITY_META,
  Section,
  Sparkline,
  STATUS_META,
} from "../components/adminCharts.jsx";
import { apiFetch } from "../lib/apiFetch.js";
import { formatRelativeTime } from "../lib/relativeTime.js";
import { bd, P, resetBranding } from "../lib/theme.js";
import { useIsMobile } from "../lib/useIsMobile.js";
import AnalyticsSection from "./owner/AnalyticsSection.jsx";
import GrowthSection from "./owner/GrowthSection.jsx";

// /owner keeps the flat look (legacy-flat.css drops shadows), so tables need a border frame.
const OWNER_TABLE_FRAME = { border: `1px solid ${P.borderMd}` };

// DESIGN.md: Data/Tables + Code use IBM Plex Mono (tabular figures).
const MONO = '"IBM Plex Mono", "SFMono-Regular", Consolas, monospace';

const ACTIONS = ["overview", "tenants", "ai-usage", "flags", "incidents", "rate-limits"];

function actionUrl(action) {
  return `/api/owner/${action}`;
}

function fmtUsd(v) {
  return `$${(Number(v) || 0).toFixed(2)}`;
}
function fmtInt(v) {
  return (Number(v) || 0).toLocaleString();
}
function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n;
  let i = -1;
  do {
    v /= 1024;
    i++;
  } while (v >= 1024 && i < units.length - 1);
  return `${v.toFixed(1)} ${units[i]}`;
}

// ── Section content ─────────────────────────────────────────────────────────

// Shared error → loading-table → data gate for the three sections below whose
// loading skeleton is a single "Tenant" header cell (FlagMatrix, IncidentFeed,
// RateLimitTable) — they differ only in the `cols` passed to LoadingRows.
function SectionGate({ section, headers, cols, children }) {
  if (section?.error) return <ErrorBanner message={section.error.message} />;
  if (!section?.data) {
    return (
      <AdminTable style={OWNER_TABLE_FRAME}>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h} style={TH_STYLE}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <LoadingRows cols={cols} rows={3} />
      </AdminTable>
    );
  }
  return children(section.data);
}

function TenantTable({ section }) {
  if (section?.error) return <ErrorBanner message={section.error.message} />;
  if (!section?.data) {
    return (
      <AdminTable style={OWNER_TABLE_FRAME}>
        <thead>
          <tr>
            <th style={TH_STYLE}>Slug</th>
            <th style={TH_STYLE}>Name</th>
          </tr>
        </thead>
        <LoadingRows cols={2} rows={4} />
      </AdminTable>
    );
  }
  const tenants = section.data?.tenants || [];
  if (!tenants.length) return <Empty label="No tenants yet" />;
  return (
    <AdminTable style={OWNER_TABLE_FRAME}>
      <thead>
        <tr>
          <th style={TH_STYLE}>Slug</th>
          <th style={TH_STYLE}>Name</th>
          <th style={TH_STYLE}>Created</th>
          <th style={{ ...TH_STYLE, textAlign: "right" }}>Users</th>
          <th style={{ ...TH_STYLE, textAlign: "right" }}>Plans</th>
          <th style={{ ...TH_STYLE, textAlign: "right" }}>MAU</th>
          <th style={{ ...TH_STYLE, textAlign: "right" }}>AI spend mo</th>
          <th style={TH_STYLE}>Last active</th>
        </tr>
      </thead>
      <tbody>
        {tenants.map((t) => (
          <tr key={t.slug}>
            <td style={TD_STYLE}>
              <Link to={`/admin/${t.slug}`} style={{ color: P.link, textDecoration: "none", fontWeight: 600 }}>
                {t.slug}
              </Link>
            </td>
            <td style={TD_STYLE}>{t.name}</td>
            <td style={{ ...TD_STYLE, fontFamily: MONO }}>{String(t.createdAt || "").slice(0, 10) || "—"}</td>
            <td style={{ ...TD_STYLE, fontFamily: MONO, textAlign: "right" }}>{fmtInt(t.userCount)}</td>
            <td style={{ ...TD_STYLE, fontFamily: MONO, textAlign: "right" }}>{fmtInt(t.planCount)}</td>
            <td style={{ ...TD_STYLE, fontFamily: MONO, textAlign: "right" }}>{fmtInt(t.mau)}</td>
            <td style={{ ...TD_STYLE, fontFamily: MONO, textAlign: "right" }}>{fmtUsd(t.aiSpendMonthUsd)}</td>
            <td style={{ ...TD_STYLE, fontFamily: MONO }}>{formatRelativeTime(t.lastActiveAt)}</td>
          </tr>
        ))}
      </tbody>
    </AdminTable>
  );
}

function AiUsageSection({ section, tenantsById, isMobile }) {
  if (section?.error) return <ErrorBanner message={section.error.message} />;
  if (!section?.data) {
    return (
      <div style={{ display: "grid", gap: 16 }}>
        <KPISkeleton count={1} />
      </div>
    );
  }
  const d = section.data;
  const daily = d.daily || [];
  const callsRows = daily.map((r) => ({ day: r.day, count: r.calls }));
  const costRows = daily.map((r) => ({ day: r.day, count: r.costUsd }));
  const byTenantRows = (d.byTenant || [])
    .map((r) => ({
      label: r.tenantId == null ? "(platform)" : tenantsById.get(r.tenantId)?.slug || `tenant #${r.tenantId}`,
      costUsd: r.costUsd,
    }))
    .sort((a, b) => b.costUsd - a.costUsd);
  const byModeRows = [...(d.byMode || [])]
    .map((r) => ({ label: r.mode || "(unknown)", costUsd: r.costUsd }))
    .sort((a, b) => b.costUsd - a.costUsd);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 16 }}>
        <Section title="Daily AI calls" subtitle="Last 60 days">
          <Sparkline rows={callsRows} days={60} />
        </Section>
        <Section title="Daily AI spend" subtitle={`Last 60 days · est. at ${d.pricesAsOf} prices`}>
          <Sparkline rows={costRows} days={60} />
        </Section>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 16 }}>
        <Section title="Spend by tenant" subtitle="This calendar month">
          <BarChart rows={byTenantRows} keyProp="label" valueProp="costUsd" formatValue={fmtUsd} />
        </Section>
        <Section title="Spend by mode" subtitle="This calendar month">
          <BarChart rows={byModeRows} keyProp="label" valueProp="costUsd" formatValue={fmtUsd} />
        </Section>
      </div>
      <Section title="Cache hit rate" subtitle="Suggest-mode calls only (interest, agent:suggest)">
        {d.cacheHitRate ? (
          <div style={{ fontSize: 22, fontWeight: 700, color: P.ink }}>
            {(d.cacheHitRate.rate * 100).toFixed(0)}%
            <span style={{ fontSize: 12, fontWeight: 400, color: P.slate3, marginLeft: 8 }}>
              {d.cacheHitRate.hits} hits / {d.cacheHitRate.misses} misses
            </span>
          </div>
        ) : (
          <Empty label="Collecting since this deploy — no cacheable calls yet" />
        )}
      </Section>
      {d.unknownCostCalls > 0 && (
        <div style={{ fontSize: 11, color: P.slate3 }}>
          {d.unknownCostCalls} call{d.unknownCostCalls === 1 ? "" : "s"} this month had no usable token data (e.g.
          grounded search) and are priced at $0.
        </div>
      )}
      <div style={{ fontSize: 11, color: P.slate3 }}>
        Costs est. at {d.pricesAsOf} prices; calls logged before model-tracking was added are estimated from mode.
      </div>
    </div>
  );
}

function FlagMatrix({ section }) {
  return (
    <SectionGate section={section} headers={["Tenant"]} cols={1}>
      {(data) => {
        const tenants = data?.tenants || [];
        if (!tenants.length) return <Empty label="No tenants yet" />;
        const flagKeys = [...new Set(tenants.flatMap((t) => Object.keys(t.featureFlags || {})))].sort();
        if (!flagKeys.length) return <Empty label="No feature flags configured on any tenant" />;
        return (
          <AdminTable style={OWNER_TABLE_FRAME}>
            <thead>
              <tr>
                <th style={TH_STYLE}>Tenant</th>
                {flagKeys.map((k) => (
                  <th key={k} style={{ ...TH_STYLE, textAlign: "center" }}>
                    {k}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tenants.map((t) => (
                <tr key={t.slug}>
                  <td style={TD_STYLE}>{t.slug}</td>
                  {flagKeys.map((k) => (
                    <td
                      key={k}
                      style={{ ...TD_STYLE, textAlign: "center", color: t.featureFlags?.[k] ? P.green : P.slate3 }}
                    >
                      {t.featureFlags?.[k] ? "✓" : "—"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </AdminTable>
        );
      }}
    </SectionGate>
  );
}

function IncidentFeed({ section }) {
  return (
    <SectionGate section={section} headers={["Tenant"]} cols={1}>
      {(data) => {
        const incidents = data?.incidents || [];
        if (!incidents.length) return <Empty label="No incidents yet" />;
        return (
          <AdminTable style={OWNER_TABLE_FRAME}>
            <thead>
              <tr>
                <th style={TH_STYLE}>Tenant</th>
                <th style={TH_STYLE}>Scope</th>
                <th style={TH_STYLE}>Severity</th>
                <th style={TH_STYLE}>Status</th>
                <th style={TH_STYLE}>Signature</th>
                <th style={{ ...TH_STYLE, textAlign: "right" }}>Count</th>
                <th style={TH_STYLE}>Last seen</th>
              </tr>
            </thead>
            <tbody>
              {incidents.map((inc) => (
                <tr key={inc.id}>
                  <td style={TD_STYLE}>
                    {inc.tenantSlug ? (
                      <Link to={`/admin/${inc.tenantSlug}/health`} style={{ color: P.link, textDecoration: "none" }}>
                        {inc.tenantSlug}
                      </Link>
                    ) : (
                      <span style={{ color: P.slate3 }}>(platform)</span>
                    )}
                  </td>
                  <td style={TD_STYLE}>{inc.scope}</td>
                  <td style={TD_STYLE}>
                    <Pill label={inc.severity} meta={SEVERITY_META[inc.severity]} />
                  </td>
                  <td style={TD_STYLE}>
                    <Pill label={inc.status} meta={STATUS_META[inc.status]} />
                  </td>
                  <td
                    style={{
                      ...TD_STYLE,
                      fontFamily: MONO,
                      fontSize: 12,
                      maxWidth: 240,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                    title={inc.errorSignature || ""}
                  >
                    {inc.errorSignature || "—"}
                  </td>
                  <td style={{ ...TD_STYLE, fontFamily: MONO, textAlign: "right" }}>{fmtInt(inc.count)}</td>
                  <td style={{ ...TD_STYLE, fontFamily: MONO }}>{formatRelativeTime(inc.lastSeen)}</td>
                </tr>
              ))}
            </tbody>
          </AdminTable>
        );
      }}
    </SectionGate>
  );
}

function RateLimitTable({ section }) {
  return (
    <SectionGate section={section} headers={["Tenant"]} cols={2}>
      {(data) => {
        const rows = data?.tenants || [];
        const total = rows.reduce((s, r) => s + (Number(r.count) || 0), 0);
        if (total === 0) {
          return <Empty label="No rate-limit hits since this instrumentation shipped" />;
        }
        return (
          <AdminTable style={OWNER_TABLE_FRAME}>
            <thead>
              <tr>
                <th style={TH_STYLE}>Tenant</th>
                <th style={{ ...TH_STYLE, textAlign: "right" }}>Hits (30d)</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.slug}>
                  <td style={TD_STYLE}>{r.slug}</td>
                  <td style={{ ...TD_STYLE, fontFamily: MONO, textAlign: "right" }}>{fmtInt(r.count)}</td>
                </tr>
              ))}
            </tbody>
          </AdminTable>
        );
      }}
    </SectionGate>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────

export default function Owner() {
  const { getToken, isLoaded, isSignedIn } = useAuth();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const [sections, setSections] = useState({});
  const [loadedAt, setLoadedAt] = useState(null);
  const [denied, setDenied] = useState(null);

  // Owner's Command Center must never wear a tenant's brand — P is a
  // runtime-mutable singleton (src/lib/theme.js) and the last tenant page
  // visited in this SPA session may have already overwritten it.
  useEffect(() => {
    resetBranding();
  }, []);

  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn) {
      navigate("/");
      return;
    }
    let cancelled = false;

    async function loadAll() {
      const results = await Promise.allSettled(ACTIONS.map((action) => apiFetch(actionUrl(action), { getToken })));
      if (cancelled) return;

      const overviewResult = results[0];
      if (overviewResult.status === "rejected" && [401, 403].includes(overviewResult.reason?.status)) {
        setDenied(overviewResult.reason.message);
        return;
      }

      const next = {};
      results.forEach((res, i) => {
        next[ACTIONS[i]] =
          res.status === "fulfilled" ? { data: res.value, error: null } : { data: null, error: res.reason };
      });
      setSections(next);
      setLoadedAt(new Date().toLocaleTimeString());
    }

    loadAll();
    return () => {
      cancelled = true;
    };
  }, [isLoaded, isSignedIn, getToken, navigate]);

  if (denied) {
    return (
      <div style={{ padding: 32, fontFamily: bd, color: P.slate2 }}>
        Owner access required. <Link to="/">Back to planner</Link>
      </div>
    );
  }

  const overview = sections.overview?.data;
  const tenants = sections.tenants?.data?.tenants || [];
  const tenantsById = new Map(tenants.map((t) => [t.id, t]));
  const plansDelta = overview ? overview.plansMoM.thisMonth - overview.plansMoM.lastMonth : 0;
  const plansDeltaLabel =
    plansDelta === 0
      ? "flat vs last month"
      : plansDelta > 0
        ? `+${plansDelta} vs last month`
        : `${plansDelta} vs last month`;

  return (
    <div style={{ minHeight: "100vh", background: P.bg, fontFamily: bd }}>
      <header
        style={{
          minHeight: 48,
          borderBottom: `1px solid ${P.borderMd}`,
          background: P.card,
          display: "flex",
          alignItems: "center",
          flexWrap: isMobile ? "wrap" : "nowrap",
          padding: isMobile ? "8px 12px" : "0 24px",
          rowGap: 6,
          gap: 12,
          position: "sticky",
          top: 0,
          zIndex: 20,
        }}
      >
        <h1 style={{ margin: 0, fontSize: 14, fontWeight: 600, color: P.ink, letterSpacing: -0.1 }}>Command Center</h1>
        {overview?.appVersion && (
          <span style={{ fontSize: 11, color: P.slate3, fontFamily: MONO }}>v{overview.appVersion}</span>
        )}
        <span style={{ flex: 1 }} />
        {loadedAt && !isMobile && <span style={{ fontSize: 11, color: P.slate3 }}>data as of {loadedAt}</span>}
        <Link
          to="/"
          style={{
            fontSize: 12,
            color: P.slate2,
            textDecoration: "none",
            padding: "10px 0",
            minHeight: 44,
            display: "flex",
            alignItems: "center",
          }}
        >
          Back to planner
        </Link>
      </header>

      <main style={{ padding: isMobile ? "16px 12px" : "24px 28px" }}>
        <div
          style={{
            maxWidth: 1080,
            margin: "0 auto",
            display: "flex",
            flexDirection: "column",
            gap: isMobile ? 16 : 20,
          }}
        >
          {sections.overview?.error && (
            <ErrorBanner message={`Failed to load platform overview: ${sections.overview.error.message}`} />
          )}

          {!overview && !sections.overview?.error ? (
            <KPISkeleton count={isMobile ? 2 : 5} />
          ) : overview ? (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: isMobile ? "repeat(2, 1fr)" : "repeat(5, 1fr)",
                gap: isMobile ? 8 : 12,
              }}
            >
              <div
                style={{
                  background: P.card,
                  border: `1px solid ${overview.openIncidents > 0 ? P.redBd : P.borderMd}`,
                  borderRadius: 7,
                  padding: "14px 16px",
                  borderTop: overview.openIncidents > 0 ? `3px solid ${P.red}` : `1px solid ${P.borderMd}`,
                }}
              >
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
                  Open incidents
                </div>
                <div
                  style={{
                    fontSize: 22,
                    fontWeight: 700,
                    color: overview.openIncidents > 0 ? P.red : P.ink,
                    letterSpacing: -0.5,
                  }}
                >
                  {overview.openIncidents}
                </div>
                <div style={{ fontSize: 11, color: P.slate3, marginTop: 5 }}>
                  {overview.openIncidents > 0 ? "needs attention" : "all clear"}
                </div>
              </div>
              <KPICard
                label="AI spend MTD"
                value={fmtUsd(overview.aiSpendMonthUsd)}
                sub={`${fmtInt(overview.aiTokensMonth)} tokens · est. at ${overview.pricesAsOf} prices`}
              />
              <KPICard
                label="Active users 7d"
                value={fmtInt(overview.activeUsers.wau)}
                sub={`DAU ${overview.activeUsers.dau} · MAU ${overview.activeUsers.mau}`}
              />
              <KPICard label="New plans this month" value={fmtInt(overview.plansMoM.thisMonth)} sub={plansDeltaLabel} />
              <KPICard label="DB size" value={fmtBytes(overview.dbSizeBytes)} />
            </div>
          ) : null}

          <Section
            title="Tenants"
            subtitle={
              overview
                ? `${overview.totalTenants} tenants · ${overview.totalUsers} users · ${overview.totalPlans} plans`
                : undefined
            }
          >
            <TenantTable section={sections.tenants} />
          </Section>

          <Section title="AI usage">
            <AiUsageSection section={sections["ai-usage"]} tenantsById={tenantsById} isMobile={isMobile} />
          </Section>

          <Section title="Incidents" subtitle="Latest 50, all tenants">
            <IncidentFeed section={sections.incidents} />
          </Section>

          <Section title="Feature flags" subtitle="Adoption matrix across tenants">
            <FlagMatrix section={sections.flags} />
          </Section>

          <Section title="Rate-limit hits" subtitle="Last 30 days">
            <RateLimitTable section={sections["rate-limits"]} />
          </Section>

          <AnalyticsSection getToken={getToken} />

          <div style={{ borderTop: `1px solid ${P.borderMd}`, paddingTop: 20 }}>
            <h2 style={{ fontSize: 13, fontWeight: 600, color: P.ink, margin: "0 0 12px" }}>Growth</h2>
            <GrowthSection getToken={getToken} />
          </div>
        </div>
      </main>
    </div>
  );
}
