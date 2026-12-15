// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Students → Cohort (/admin/:slug/students): every student account on the
// programme, from GET /api/admin/students. Only admins reach this page:
// AdminGuard asks /api/admin/whoami, which is admin-only, so an advisor is
// turned away before it renders. Advisors use the public coordinator page
// (Coordinator.jsx, /api/coordinator) instead.

import { useAuth } from "@clerk/clerk-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  AdminShell,
  AdminTable,
  ErrorBanner,
  LoadingRows,
  Note,
  segItemStyle,
  segTrackStyle,
  TH_STYLE,
} from "../components/AdminShell.jsx";
import { useAdminTenant } from "../hooks/useAdminTenant.js";
import { cohortFilterFormula, ADMIN_METRICS as M } from "../lib/adminMetrics.js";
import { apiFetch } from "../lib/apiFetch.js";
import { bd, P, T } from "../lib/theme.js";
import { COHORT_CHIPS, cohortFilterFor, filterRoster } from "./adminCohort/filters.js";
import { RosterTable } from "./adminCohort/RosterTable.jsx";

function formatMinsAgo(computedAt) {
  if (!computedAt) return null;
  const mins = Math.round((Date.now() - new Date(computedAt).getTime()) / 60000);
  return mins < 1 ? "Last updated just now" : `Last updated ${mins} min ago`;
}

// The roster reads every student's plan; a cold database can take a few seconds.
const FETCH_TIMEOUT_MS = 15000;

// ── Summary strip ─────────────────────────────────────────────────────────
// Only where the tenant has a submit step: without one both numbers would be
// meaningless, and the chip counts already carry the cohort figures.
function SummaryStrip({ students }) {
  const submitted = students.filter((s) => s.submission).length;
  const notSubmitted = students.filter((s) => s.hasPlan && !s.submission).length;
  const cards = [
    { metric: M.submittedStudents, value: submitted },
    { metric: M.notSubmitted, value: notSubmitted },
  ];
  return (
    <section
      aria-label="Students summary"
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
        gap: 16,
        marginBottom: 20,
      }}
    >
      {cards.map(({ metric, value }) => (
        <div
          key={metric.label}
          title={metric.formula}
          style={{ background: P.card, boxShadow: T.shadowCard, borderRadius: T.rCard, padding: "16px 20px" }}
        >
          <div style={{ fontSize: 13, color: P.slate2, fontWeight: 600, marginBottom: 6 }}>{metric.label}</div>
          <div style={{ fontSize: 28, fontWeight: 700, color: P.ink, fontVariantNumeric: "tabular-nums" }}>{value}</div>
        </div>
      ))}
    </section>
  );
}

// ── Cohort filter chips ───────────────────────────────────────────────────
// Driven by ?filter= so the Overview's "Needs attention" rows can deep-link.
// A link-only narrowing (below-minimum, over-maximum) lights its parent chip
// and says what it narrows to, with a way back to the whole chip. Status
// chips are disabled while the plan check is unavailable.
const FILTER_CSS = "@media(max-width:700px){.coh-filters button{min-height:44px!important}}";

function CohortFilters({ filter, counts, verdictsAvailable, hasPpdBand, shown, onChange }) {
  const activeChip = filter.parent || filter.id;
  const statusOff = filter.needsVerdicts && !verdictsAvailable;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
      <style>{FILTER_CSS}</style>
      <fieldset
        aria-label="Filter students"
        className="coh-filters"
        style={{ ...segTrackStyle(), margin: 0, border: "none", minWidth: 0, alignSelf: "flex-start" }}
      >
        {COHORT_CHIPS.map((c) => {
          const disabled = c.needsVerdicts && !verdictsAvailable;
          const active = activeChip === c.id && !disabled;
          const n = counts?.[c.countKey];
          return (
            <button
              key={c.id}
              type="button"
              aria-pressed={active}
              disabled={disabled}
              onClick={() => onChange(c.id)}
              style={{ ...segItemStyle(active), gap: 6, ...(disabled ? { opacity: 0.45, cursor: "not-allowed" } : {}) }}
            >
              {c.label}
              {!disabled && n != null && <span style={{ color: P.slate3, fontWeight: 500 }}>{n}</span>}
            </button>
          );
        })}
      </fieldset>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 12px", fontSize: 12, color: P.slate3 }}>
        {statusOff ? null : filter.parent ? (
          <span>
            Showing only: <strong style={{ color: P.slate2 }}>{filter.label.toLowerCase()}</strong> ·{" "}
            <button
              type="button"
              onClick={() => onChange(filter.parent)}
              style={{
                border: "none",
                background: "none",
                padding: 0,
                font: "inherit",
                color: P.link,
                cursor: "pointer",
              }}
            >
              Show all {cohortFilterFor(filter.parent).label.toLowerCase()}
            </button>
          </span>
        ) : (
          filter.id !== "all" && <span>{cohortFilterFormula(filter, hasPpdBand)}</span>
        )}
        <span>
          {shown} of {counts?.all ?? shown} {counts?.all === 1 ? "student" : "students"}
        </span>
      </div>
    </div>
  );
}

function RefreshBar({ slug, loading, lastUpdated, onRefresh }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap",
        marginBottom: 20,
        gap: 12,
      }}
    >
      <Link to={`/admin/${slug}/settings`} style={{ fontSize: 12, color: P.link, textDecoration: "none" }}>
        Coordinator link is in Settings → Share access
      </Link>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        {lastUpdated && <span style={{ fontSize: 11, color: P.slate3 }}>{lastUpdated}</span>}
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          style={{
            fontSize: 12,
            fontWeight: 600,
            fontFamily: bd,
            padding: "5px 12px",
            borderRadius: T.rBtn,
            border: `1px solid ${P.borderMd}`,
            background: P.card,
            color: loading ? P.slate3 : P.slate,
            cursor: loading ? "not-allowed" : "pointer",
          }}
          onMouseEnter={(e) => {
            if (!loading) {
              e.currentTarget.style.borderColor = P.cyan;
              e.currentTarget.style.color = P.cyanDk;
            }
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.borderColor = P.borderMd;
            e.currentTarget.style.color = P.slate;
          }}
        >
          {loading ? "Refreshing…" : "Refresh"}
        </button>
      </div>
    </div>
  );
}

function useRoster(slug) {
  const { getToken } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const abortRef = useRef(null);

  const fetchRoster = useCallback(async () => {
    if (abortRef.current) abortRef.current.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setLoading(true);
    setError(null);

    const timeout = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const d = await apiFetch(`/api/admin/students?tenant=${encodeURIComponent(slug)}`, {
        getToken,
        signal: ctrl.signal,
      });
      setData(d);
    } catch (err) {
      setError(err.name === "AbortError" ? "The student list took too long to load. Please refresh." : err.message);
    } finally {
      clearTimeout(timeout);
      setLoading(false);
    }
  }, [slug, getToken]);

  useEffect(() => {
    fetchRoster();
    return () => abortRef.current?.abort();
  }, [fetchRoster]);

  return { data, loading, error, fetchRoster };
}

// ── Cohort tab (/admin/:slug/students) ────────────────────────────────────
function CohortView({ slug }) {
  // "track" / "column" — see useAdminTenant.trackWord.
  const { trackWord, hideSubmit } = useAdminTenant(slug);
  const TrackWord = trackWord[0].toUpperCase() + trackWord.slice(1);
  const { data, loading, error, fetchRoster } = useRoster(slug);
  const [searchParams, setSearchParams] = useSearchParams();
  const filter = cohortFilterFor(searchParams.get("filter"));

  const setFilter = (id) => {
    const next = new URLSearchParams(searchParams);
    if (id === "all") next.delete("filter");
    else next.set("filter", id);
    setSearchParams(next, { replace: true });
  };

  const verdictsAvailable = data?.verdictsAvailable !== false;
  const students = data ? filterRoster(data.students || [], filter, { verdictsAvailable }) : [];

  return (
    <AdminShell slug={slug} title="Cohort">
      <RefreshBar slug={slug} loading={loading} lastUpdated={formatMinsAgo(data?.computedAt)} onRefresh={fetchRoster} />

      {error && <ErrorBanner message={error} />}

      {loading && !data ? (
        <AdminTable>
          <thead>
            <tr>
              {["Student", TrackWord, "Credits (EC)", "Status", "Last active", ""].map((h) => (
                <th key={h} style={TH_STYLE}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <LoadingRows cols={6} rows={5} />
        </AdminTable>
      ) : data ? (
        <>
          {!hideSubmit && <SummaryStrip students={data.students || []} />}
          <CohortFilters
            filter={filter}
            counts={data.counts}
            verdictsAvailable={verdictsAvailable}
            hasPpdBand={data.hasPpdBand}
            shown={students.length}
            onChange={setFilter}
          />
          {!verdictsAvailable && <Note>Plan checks are temporarily unavailable.</Note>}
          {students.length === 0 ? (
            <Note>
              {(data.students || []).length === 0
                ? "No students have an account on this programme yet."
                : "No students match this filter."}
            </Note>
          ) : (
            <RosterTable students={students} slug={slug} trackLabel={TrackWord} ecMin={data.ecMin} ecMax={data.ecMax} />
          )}
        </>
      ) : null}
    </AdminShell>
  );
}

export default function AdminCohort() {
  const { slug } = useParams();
  return <CohortView slug={slug} />;
}
