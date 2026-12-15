// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Students → At risk (/admin/:slug/students/at-risk): the pacing-risk roster
// from GET /api/admin/pacing-risk, with a recovery plan per at-risk student
// from GET /api/admin/recovery-plan. Only offered where the tenant turned on
// the advisorRecovery flag.

import { useAuth } from "@clerk/clerk-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import {
  AdminShell,
  AdminTable,
  ErrorBanner,
  LoadingRows,
  Note,
  TD_STYLE,
  TH_STYLE,
} from "../components/AdminShell.jsx";
import { useAdminTenant } from "../hooks/useAdminTenant.js";
import { api } from "../lib/api.js";
import { apiFetch } from "../lib/apiFetch.js";
import { phCapture } from "../lib/posthog.js";
import { bd, P, T } from "../lib/theme.js";

// ── Pacing risk tier badge ────────────────────────────────────────────────
const TIER_STYLE = {
  ok: { bg: P.greenLt, color: P.green, label: "On track" },
  watch: { bg: P.amberLt, color: P.warn, label: "Watch" },
  at_risk: { bg: P.redLt, color: P.redDk, label: "At risk" },
};

function TierBadge({ tier }) {
  const s = TIER_STYLE[tier] || TIER_STYLE.ok;
  return (
    <span
      style={{
        fontSize: 11,
        fontWeight: 600,
        padding: "2px 8px",
        borderRadius: T.rPill,
        background: s.bg,
        color: s.color,
        whiteSpace: "nowrap",
      }}
    >
      {s.label}
    </span>
  );
}

// ── One student's recovery plan, expanded inline under their roster row ────
function RecoveryPlanDetail({ recovery, loading, error }) {
  if (loading) {
    return <div style={{ fontSize: 12, color: P.slate3, padding: "10px 0" }}>Computing recovery plan…</div>;
  }
  if (error) return <ErrorBanner message={error} />;
  if (!recovery) return null;

  const { feasible, changes, before, after } = recovery;
  const noChanges = changes.adds.length === 0 && changes.removes.length === 0 && changes.moves.length === 0;

  return (
    <div
      style={{
        background: P.bg,
        border: `1px solid ${P.borderMd}`,
        borderRadius: T.rMd,
        padding: 14,
        marginTop: 8,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
        <span
          style={{
            fontSize: 11,
            fontWeight: 600,
            padding: "2px 8px",
            background: feasible ? P.greenLt : P.redLt,
            color: feasible ? P.green : P.redDk,
          }}
        >
          {feasible ? "Fully solvable" : "No full fix found"}
        </span>
        <span style={{ fontSize: 11, color: P.slate3 }}>
          {before.blockingCount} blocking finding{before.blockingCount === 1 ? "" : "s"} → {after.blockingCount}{" "}
          remaining
        </span>
      </div>

      {noChanges ? (
        <div style={{ fontSize: 12, color: P.slate2 }}>
          No changes needed — plan already clears every blocking rule.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {changes.adds.map((c) => (
            <div key={`add-${c.code}`} style={{ fontSize: 12, color: P.ink }}>
              <span style={{ color: P.green, fontWeight: 600 }}>+ add</span> {c.code}: {c.reason}
            </div>
          ))}
          {changes.removes.map((c) => (
            <div key={`rem-${c.code}`} style={{ fontSize: 12, color: P.ink }}>
              <span style={{ color: P.redDk, fontWeight: 600 }}>− remove</span> {c.code}: {c.reason}
            </div>
          ))}
          {changes.moves.map((c) => (
            <div key={`mov-${c.code}`} style={{ fontSize: 12, color: P.ink }}>
              <span style={{ color: P.warn, fontWeight: 600 }}>↔ move</span> {c.code}: period {c.from} → {c.to}:{" "}
              {c.reason}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Data hooks ────────────────────────────────────────────────────────────
function usePacingRoster(slug, getToken) {
  const [state, setState] = useState({ status: "loading", rows: [], rosterMode: null });
  const viewedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await apiFetch(`/api/admin/pacing-risk?tenant=${slug}`, { getToken });
        if (cancelled) return;
        setState({ status: "ready", rows: data.rows, rosterMode: data.rosterMode });
        if (!viewedRef.current) {
          viewedRef.current = true;
          phCapture("admin_pacing_risk_viewed", { row_count: data.rows.length, roster_mode: data.rosterMode });
          api.logEvent(slug, "admin_pacing_risk_viewed", { rowCount: data.rows.length }).catch(() => {});
        }
      } catch (err) {
        if (!cancelled) setState({ status: "error", error: err.message, rows: [], rosterMode: null });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [slug, getToken]);

  return state;
}

// One expanded row at a time; each plan is fetched once, then collapse/expand only.
function useRecoveryPlans(slug, getToken) {
  const [expanded, setExpanded] = useState(null); // planId currently expanded, or null
  const [recoveryByPlan, setRecoveryByPlan] = useState({}); // planId -> {status, recovery, error}

  const toggleRow = async (planId) => {
    if (expanded === planId) {
      setExpanded(null);
      return;
    }
    setExpanded(planId);
    if (recoveryByPlan[planId]) return; // already fetched — collapse/expand only

    setRecoveryByPlan((s) => ({ ...s, [planId]: { status: "loading" } }));
    try {
      const data = await apiFetch(`/api/admin/recovery-plan?tenant=${slug}&planId=${encodeURIComponent(planId)}`, {
        getToken,
      });
      setRecoveryByPlan((s) => ({ ...s, [planId]: { status: "ready", recovery: data } }));
      const eventType = data.feasible ? "admin_recovery_plan_generated" : "admin_recovery_plan_infeasible";
      phCapture(eventType, { plan_id: planId });
      api.logEvent(slug, eventType, { planId }).catch(() => {});
    } catch (err) {
      setRecoveryByPlan((s) => ({ ...s, [planId]: { status: "error", error: err.message } }));
    }
  };

  return { expanded, recoveryByPlan, toggleRow };
}

// ── Pacing risk panel ─────────────────────────────────────────────────────
// Advisor-facing "detect at-risk pacing, produce a compliant recovery plan"
// workflow (docs/archive/advisor-recovery-workflow-plan.md). The roster query
// only runs once the panel mounts, so a flag-off tenant pays zero extra cost.
function PanelSection({ children }) {
  return (
    <div style={{ marginTop: 24 }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: P.ink, marginBottom: 12 }}>Pacing Risk</div>
      {children}
    </div>
  );
}

function PacingLoading() {
  return (
    <AdminTable>
      <thead>
        <tr>
          {["Student", "Track", "Tier", ""].map((h) => (
            <th key={h} style={TH_STYLE}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <LoadingRows cols={4} rows={3} />
    </AdminTable>
  );
}

function PacingEmpty() {
  return (
    <div
      style={{
        textAlign: "center",
        padding: "32px 24px",
        color: P.slate3,
        fontSize: 13,
        border: `1px solid ${P.borderMd}`,
        background: P.card,
      }}
    >
      No students in this roster yet.
    </div>
  );
}

function PacingRow({ row, isExpanded, recovery, onToggle }) {
  return (
    <Fragment>
      <tr>
        <td style={{ ...TD_STYLE, fontWeight: 500, color: P.ink }}>{row.userName || "—"}</td>
        <td style={{ ...TD_STYLE, fontFamily: "monospace", fontSize: 12 }}>{row.trackCode || "—"}</td>
        <td style={TD_STYLE}>
          <TierBadge tier={row.tier} />
          {row.reasons?.length > 0 && (
            <div style={{ fontSize: 11, color: P.slate3, marginTop: 4 }}>
              {row.reasons.map((r) => r.detail).join("; ")}
            </div>
          )}
        </td>
        <td style={{ ...TD_STYLE, textAlign: "right" }}>
          {row.tier !== "ok" && (
            <button
              type="button"
              onClick={onToggle}
              style={{
                fontSize: 11,
                fontWeight: 600,
                fontFamily: bd,
                padding: "3px 10px",
                borderRadius: T.rBtn,
                border: `1px solid ${P.borderMd}`,
                background: P.card,
                color: P.slate,
                cursor: "pointer",
              }}
            >
              {isExpanded ? "Hide recovery plan" : "View recovery plan"}
            </button>
          )}
        </td>
      </tr>
      {isExpanded && (
        <tr>
          <td colSpan={4} style={{ ...TD_STYLE, borderTop: "none" }}>
            <RecoveryPlanDetail
              recovery={recovery?.recovery}
              loading={recovery?.status === "loading"}
              error={recovery?.status === "error" ? recovery.error : null}
            />
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function PacingRiskPanel({ slug, getToken }) {
  const state = usePacingRoster(slug, getToken);
  const { expanded, recoveryByPlan, toggleRow } = useRecoveryPlans(slug, getToken);

  if (state.status === "loading") {
    return (
      <PanelSection>
        <PacingLoading />
      </PanelSection>
    );
  }

  if (state.status === "error") {
    return (
      <PanelSection>
        <ErrorBanner message={state.error} />
      </PanelSection>
    );
  }

  if (state.rows.length === 0) {
    return (
      <PanelSection>
        <PacingEmpty />
      </PanelSection>
    );
  }

  return (
    <PanelSection>
      <AdminTable>
        <thead>
          <tr>
            <th style={TH_STYLE}>Student</th>
            <th style={TH_STYLE}>Track</th>
            <th style={TH_STYLE}>Tier</th>
            <th style={{ ...TH_STYLE, textAlign: "right" }} />
          </tr>
        </thead>
        <tbody>
          {state.rows.map((row) => (
            <PacingRow
              key={row.planId}
              row={row}
              isExpanded={expanded === row.planId}
              recovery={recoveryByPlan[row.planId]}
              onToggle={() => toggleRow(row.planId)}
            />
          ))}
        </tbody>
      </AdminTable>
    </PanelSection>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────
export default function AdminAtRisk() {
  const { slug } = useParams();
  const { featureFlags } = useAdminTenant(slug);
  const { getToken } = useAuth();
  return (
    <AdminShell slug={slug} title="At risk">
      {featureFlags.advisorRecovery ? (
        <PacingRiskPanel slug={slug} getToken={getToken} />
      ) : (
        <Note>The pacing check is not turned on for this programme.</Note>
      )}
    </AdminShell>
  );
}
