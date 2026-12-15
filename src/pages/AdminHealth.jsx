// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

import { useAuth } from "@clerk/clerk-react";
import { useCallback, useEffect, useState } from "react";
import { Navigate, useParams } from "react-router-dom";
import { AdminShell, AdminTable, ErrorBanner, TD_STYLE, TH_STYLE } from "../components/AdminShell.jsx";
import { Pill, SEVERITY_META, STATUS_META } from "../components/adminCharts.jsx";
import { useAdminAccess } from "../hooks/useAdminAccess.js";
import { apiFetch } from "../lib/apiFetch.js";
import { P, T } from "../lib/theme.js";

// DESIGN.md: Data/Tables + Code use IBM Plex Mono (tabular figures), not a
// bare generic "monospace" fallback.
const MONO = '"IBM Plex Mono", "SFMono-Regular", Consolas, monospace';

const BREAKER_META = {
  closed: { bg: P.greenLt, color: P.green, label: "closed" },
  "half-open": { bg: P.amberLt, color: P.warn, label: "half-open" },
  open: { bg: P.redLt, color: P.red, label: "open" },
};

function HealthzBadge({ healthz, loading }) {
  if (loading && !healthz) {
    return <Pill label="checking…" meta={{ bg: P.borderLt, color: P.slate2 }} />;
  }
  if (!healthz) return <Pill label="unknown" meta={{ bg: P.borderLt, color: P.slate2 }} />;
  return healthz.ok ? (
    <Pill label={`ok · ${healthz.latencyMs}ms`} meta={{ bg: P.greenLt, color: P.green }} />
  ) : (
    <Pill label={`down${healthz.error ? ` · ${healthz.error}` : ""}`} meta={{ bg: P.redLt, color: P.red }} />
  );
}

function BreakerCard({ dep, state }) {
  const meta = BREAKER_META[state] || BREAKER_META.closed;
  return (
    <div
      style={{
        background: P.card,
        borderRadius: T.rCard,
        boxShadow: T.shadowCard,
        padding: "14px 16px",
        flex: 1,
      }}
    >
      <div
        style={{
          fontSize: 10,
          fontWeight: 700,
          color: P.slate2,
          textTransform: "uppercase",
          letterSpacing: 0.5,
          marginBottom: 8,
        }}
      >
        {dep}
      </div>
      <Pill label={meta.label} meta={meta} />
    </div>
  );
}

// Simple text sparkline of a samples[] error-count history — no charting
// library, mirrors the lightweight-rendering approach api/_lib/notify.js
// uses for email reports.
function sparkline(samples) {
  if (!Array.isArray(samples) || samples.length === 0) return "—";
  const ramp = " .:-=+*#%@";
  const max = Math.max(1, ...samples.map((s) => s.errorCount || 0));
  return samples
    .map((s) => ramp[Math.min(ramp.length - 1, Math.floor(((s.errorCount || 0) / max) * (ramp.length - 1)))])
    .join("");
}

function IncidentDrawer({ incident, onClose }) {
  if (!incident) return null;
  const actions = Array.isArray(incident.autoActionTaken) ? incident.autoActionTaken : [];
  const samples = Array.isArray(incident.samples) ? incident.samples : [];
  return (
    <div
      style={{
        position: "fixed",
        top: 0,
        right: 0,
        bottom: 0,
        width: 440,
        background: P.card,
        boxShadow: T.shadowModal,
        padding: 24,
        overflowY: "auto",
        zIndex: 40,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 16 }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 600, color: P.ink }}>Incident {String(incident.id).slice(0, 8)}</div>
          <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
            <Pill label={incident.scope} meta={{ bg: P.borderLt, color: P.slate2 }} />
            <Pill label={incident.severity} meta={SEVERITY_META[incident.severity]} />
            <Pill label={incident.status} meta={STATUS_META[incident.status]} />
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          style={{
            background: "none",
            border: "none",
            cursor: "pointer",
            fontSize: 18,
            color: P.slate2,
            lineHeight: 1,
          }}
        >
          ×
        </button>
      </div>

      <div style={{ fontSize: 12, color: P.slate2, marginBottom: 16 }}>
        <div>Fingerprint: {incident.fingerprint}</div>
        <div>Count: {incident.count}</div>
        <div>First seen: {incident.firstSeen ? new Date(incident.firstSeen).toLocaleString() : "—"}</div>
        <div>Last seen: {incident.lastSeen ? new Date(incident.lastSeen).toLocaleString() : "—"}</div>
        {incident.prUrl && (
          <div>
            PR:{" "}
            <a href={incident.prUrl} target="_blank" rel="noreferrer" style={{ color: P.link }}>
              {incident.prUrl}
            </a>
          </div>
        )}
      </div>

      {samples.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: P.slate2, textTransform: "uppercase", marginBottom: 6 }}>
            Watch history
          </div>
          <div style={{ fontFamily: MONO, fontSize: 16, letterSpacing: 1, color: P.ink }}>{sparkline(samples)}</div>
          <div style={{ fontSize: 11, color: P.slate3, marginTop: 4 }}>{samples.length} samples</div>
        </div>
      )}

      {actions.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: P.slate2, textTransform: "uppercase", marginBottom: 6 }}>
            Timeline
          </div>
          {actions.map((a, i) => (
            <div
              key={`${a.at || i}-${a.action}`}
              style={{ fontSize: 12, color: P.slate, padding: "6px 0", borderBottom: `1px solid ${P.borderLt}` }}
            >
              <div style={{ color: P.slate3, fontSize: 11 }}>{a.at ? new Date(a.at).toLocaleString() : "—"}</div>
              <div style={{ fontWeight: 600 }}>{a.action}</div>
              {a.detail && (
                <div style={{ color: P.slate2 }}>
                  {typeof a.detail === "string" ? a.detail : JSON.stringify(a.detail)}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {incident.reportMd && (
        <div>
          <div style={{ fontSize: 11, fontWeight: 700, color: P.slate2, textTransform: "uppercase", marginBottom: 6 }}>
            Report
          </div>
          <pre
            style={{
              whiteSpace: "pre-wrap",
              fontSize: 12,
              color: P.slate,
              background: P.bg,
              borderRadius: T.rMd,
              padding: 12,
              margin: 0,
            }}
          >
            {incident.reportMd}
          </pre>
        </div>
      )}
    </div>
  );
}

function AdminHealthPage() {
  const { slug } = useParams();
  const { getToken } = useAuth();
  const [healthz, setHealthz] = useState(null);
  const [incidents, setIncidents] = useState([]);
  const [breakers, setBreakers] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(null);

  const fetchHealth = useCallback(async () => {
    try {
      const data = await apiFetch(`/api/admin/monitor-incidents?tenant=${slug}`, { getToken });
      setHealthz(data.healthz || null);
      setIncidents(data.incidents || []);
      setBreakers(data.breakers || null);
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [slug, getToken]);

  useEffect(() => {
    fetchHealth();
    const id = setInterval(fetchHealth, 30_000);
    return () => clearInterval(id);
  }, [fetchHealth]);

  return (
    <AdminShell
      slug={slug}
      title="Health"
      count={!loading ? `${incidents.length} incident${incidents.length !== 1 ? "s" : ""}` : undefined}
    >
      {error && <ErrorBanner message={error} />}

      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
        <span style={{ fontSize: 12, color: P.slate2 }}>API health:</span>
        <HealthzBadge healthz={healthz} loading={loading} />
      </div>

      <div style={{ display: "flex", gap: 12, marginBottom: 20 }}>
        {["ai", "auth"].map((dep) => (
          <BreakerCard key={dep} dep={dep} state={breakers?.[dep] || "closed"} />
        ))}
      </div>

      {loading ? (
        <div style={{ textAlign: "center", padding: "48px 0", color: P.slate3, fontSize: 13 }}>Loading…</div>
      ) : incidents.length === 0 ? (
        <div style={{ textAlign: "center", padding: "48px 0", color: P.slate3, fontSize: 13 }}>
          No incidents recorded.
        </div>
      ) : (
        <AdminTable>
          <thead>
            <tr>
              <th style={TH_STYLE}>Scope</th>
              <th style={TH_STYLE}>Severity</th>
              <th style={TH_STYLE}>Status</th>
              <th style={TH_STYLE}>Fingerprint</th>
              <th style={{ ...TH_STYLE, textAlign: "right" }}>Count</th>
              <th style={{ ...TH_STYLE, whiteSpace: "nowrap" }}>Last seen</th>
            </tr>
          </thead>
          <tbody>
            {incidents.map((inc) => (
              <tr
                key={inc.id}
                onClick={() => setSelected(inc)}
                style={{ cursor: "pointer" }}
                onMouseEnter={(ev) => {
                  ev.currentTarget.style.background = P.bg;
                }}
                onMouseLeave={(ev) => {
                  ev.currentTarget.style.background = "transparent";
                }}
              >
                <td style={{ ...TD_STYLE, paddingLeft: 14 }}>{inc.scope}</td>
                <td style={TD_STYLE}>
                  <Pill label={inc.severity} meta={SEVERITY_META[inc.severity]} />
                </td>
                <td style={TD_STYLE}>
                  <Pill label={inc.status} meta={STATUS_META[inc.status]} />
                </td>
                <td style={{ ...TD_STYLE, color: P.slate2, fontFamily: MONO, fontSize: 12 }}>{inc.fingerprint}</td>
                <td style={{ ...TD_STYLE, textAlign: "right" }}>{inc.count}</td>
                <td style={{ ...TD_STYLE, color: P.slate3, whiteSpace: "nowrap" }}>
                  {inc.lastSeen ? new Date(inc.lastSeen).toLocaleString() : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </AdminTable>
      )}

      {selected && <IncidentDrawer incident={selected} onClose={() => setSelected(null)} />}
    </AdminShell>
  );
}

// monitor-incidents is owner-only server-side; a tenant admin who deep-links
// here would just get a 403, so send them back to their dashboard instead.
export default function AdminHealth() {
  const { slug } = useParams();
  const { isOwner } = useAdminAccess();
  if (!isOwner) return <Navigate to={`/admin/${slug}`} replace />;
  return <AdminHealthPage />;
}
