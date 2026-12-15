// Printable admin report — /admin/:slug/report?range=30|90|all. The browser's
// own "Save as PDF" makes the file (plan §6: no PDF library, no server render).
// Data: the Overview (GET /api/admin/overview), Courses
// (GET /api/admin/institution) and report-only (GET /api/admin/report)
// payloads, all aggregates only and floored at 5 students. No executive summary and no AI-written text (founder, 2026-09-29).
//
// Rendered outside AdminShell: index.html's print block hides everything but
// #print-report, and the on-screen toolbar is .app-print-hide.

import { useAuth } from "@clerk/clerk-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { apiFetch } from "../lib/apiFetch.js";
import { P } from "../lib/theme.js";
import { AdvisingImpact, CatalogueHealth } from "./adminCurriculum/CatalogueHealth.jsx";
import { ColumnBalance } from "./adminCurriculum/columnPanels.jsx";
import { CategoryCoverage, CohortProgress, PpdCoverage } from "./adminCurriculum/coveragePanels.jsx";
import { ElectivePatterns } from "./adminCurriculum/ElectivePatterns.jsx";
import { demandAnswer, regulationAnswer } from "./adminCurriculum/questions.jsx";
import { termLabelFor } from "./adminCurriculum/shared.jsx";
import { ActivityByType, CohortCodes, ReviewTurnaround } from "./adminReport/extras.jsx";
import { AtAGlance, DemandTables, Empty, ReportSection, WeeklyActive } from "./adminReport/sections.jsx";

const REPORT_RANGES = [
  { key: "30", label: "Last 30 days" },
  { key: "90", label: "Last 90 days" },
  { key: "all", label: "All time" },
];

// A CSS string literal for @page margin boxes: backslashes and quotes escaped.
const cssString = (s) => `"${String(s).replace(/[\\"]/g, "\\$&").replace(/\n/g, " ")}"`;

function reportCss(headerText) {
  return `
.rp{max-width:820px;margin:0 auto;padding:32px 40px 48px;background:#fff;color:#1B2A3D;font-family:var(--font);font-variant-numeric:tabular-nums;font-size:13px;line-height:1.5}
.rp-page{background:var(--page-bg,#F2F4F8);min-height:100vh;padding:24px 16px}
.rp-toolbar{max-width:820px;margin:0 auto 16px;display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}
.rp-toolbar a{color:#1B2A3D;font-size:13px}
.rp-toolbar select{font:inherit;font-size:13px;padding:8px 10px;border:1px solid #CBD5E1;border-radius:8px;background:#fff;min-height:40px}
.rp-print{font:inherit;font-weight:600;font-size:14px;padding:10px 18px;border:none;border-radius:var(--r-btn,8px);background:${P.brandFill};color:#fff;cursor:pointer;min-height:44px}
.rp-print:disabled{opacity:.5;cursor:default}
.rp-title{font-size:24px;font-weight:700;margin:0;letter-spacing:-0.01em}
.rp-meta{color:#475569;margin:4px 0 24px}
.rp-section{margin-top:28px}
.rp-h2{font-size:18px;font-weight:700;margin:0 0 6px;padding-bottom:6px;border-bottom:2px solid #1B2A3D;display:flex;gap:10px;align-items:baseline;break-after:avoid}
.rp-n{color:#64748B;font-weight:600}
.rp-h3{font-size:14px;font-weight:700;margin:18px 0 6px;break-after:avoid}
.rp-lead{color:#475569;margin:0 0 10px}
.rp-headline{font-size:18px;margin:8px 0 2px}
.rp-empty{color:#64748B;font-style:italic;margin:4px 0}
.rp-note{color:#64748B;font-size:11px}
.rp-list{margin:0;padding-left:18px}
.rp-table{width:100%;border-collapse:collapse;font-size:12px}
.rp-table th,.rp-table td{padding:5px 8px;border-bottom:1px solid #E2E8F0;text-align:left;vertical-align:top}
.rp-table thead th{font-size:11px;color:#475569;font-weight:600;border-bottom:1px solid #94A3B8}
.rp-table tr{break-inside:avoid}
.rp-num{text-align:right!important;white-space:nowrap}
.rp-kv th{font-weight:600;width:38%}
.rp-bars th{font-weight:500;width:40%}
.rp-bar-cell{width:45%}
.rp-bar{display:block;height:10px;background:#475569;border-radius:2px}
.rp-keep{break-inside:avoid}
.rp-panels{display:grid;gap:14px}
.rp-panels > div{box-shadow:none!important;border:1px solid #E2E8F0;break-inside:avoid}
@media(max-width:700px){.rp{padding:20px 16px 32px}.rp-page{padding:12px 0}.rp-toolbar{padding:0 16px}}
@media print{
  @page{size:A4;margin:16mm 14mm 16mm;
    @top-left{content:${cssString(headerText)};font-size:8pt;color:#64748B}
    @bottom-right{content:"Page " counter(page) " of " counter(pages);font-size:8pt;color:#64748B}}
  .rp-page{background:#fff!important;padding:0!important}
  .rp{max-width:none;padding:0;font-size:10.5pt}
  #print-report,#print-report *{visibility:visible}
  .rp button{display:none!important}
  .rp a[href]{color:inherit;text-decoration:none}
  .rp-panels > div{padding:10px!important}
}`;
}

function useReportData(slug, range) {
  const { getToken, isLoaded, isSignedIn } = useAuth();
  const [state, setState] = useState({ overview: null, institution: null, extras: null, error: null, loading: true });

  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn) {
      setState({ overview: null, institution: null, extras: null, error: "Sign-in required", loading: false });
      return;
    }
    let stale = false;
    setState((s) => ({ ...s, loading: true, error: null }));
    const q = `tenant=${encodeURIComponent(slug)}`;
    Promise.all([
      apiFetch(`/api/admin/overview?${q}&range=${encodeURIComponent(range)}`, { getToken }),
      apiFetch(`/api/admin/institution?${q}`, { getToken }),
      // Report-only blocks: a failure blanks those sections, not the report.
      apiFetch(`/api/admin/report?${q}&range=${encodeURIComponent(range)}`, { getToken }).catch(() => ({
        failed: true,
      })),
    ])
      .then(([overview, institution, extras]) => {
        if (!stale) setState({ overview, institution, extras, error: null, loading: false });
      })
      .catch((err) => {
        if (!stale) setState({ overview: null, institution: null, extras: null, error: err.message, loading: false });
      });
    return () => {
      stale = true;
    };
  }, [slug, range, isLoaded, isSignedIn, getToken]);

  return state;
}

export default function AdminReport() {
  const { slug } = useParams();
  const [params, setParams] = useSearchParams();
  const range = REPORT_RANGES.some((r) => r.key === params.get("range")) ? params.get("range") : "30";
  const rangeLabel = REPORT_RANGES.find((r) => r.key === range).label;
  const { overview, institution, extras, error, loading } = useReportData(slug, range);
  const termLabel = useMemo(() => termLabelFor(institution?.labels), [institution]);

  const name = institution?.tenant?.name || slug;
  const generatedAt = overview?.computedAt ? new Date(overview.computedAt) : null;
  const generated = generatedAt ? generatedAt.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "";
  const ready = overview && institution && !loading;

  useEffect(() => {
    document.title = `${name} admin report · ${rangeLabel}`;
  }, [name, rangeLabel]);

  const hasCohort = (institution?.cohortProgress?.planCount ?? 0) > 0;
  const extra = extras?.failed ? {} : extras || {};
  const showReview = !extras?.failed && extras && !extras.hideSubmit;
  const showCodes = extras?.failed || (extra.cohortCodes?.codes?.length ?? 0) > 0;
  let next = 5;
  const n = () => ++next;

  return (
    <div className="rp-page">
      <style>{reportCss(`${name} · Admin report · ${rangeLabel} · generated ${generated}`)}</style>
      <div className="rp-toolbar app-print-hide">
        <Link to={`/admin/${encodeURIComponent(slug)}`}>← Back to the admin console</Link>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <label style={{ fontSize: 13 }}>
            <span className="sr-only">Time window</span>
            <select value={range} onChange={(e) => setParams({ range: e.target.value }, { replace: true })}>
              {REPORT_RANGES.map((r) => (
                <option key={r.key} value={r.key}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="rp-print" disabled={!ready} onClick={() => window.print()}>
            Save as PDF
          </button>
        </div>
      </div>

      <main id="print-report" className="rp" aria-busy={loading}>
        <h1 className="rp-title">{name}: admin report</h1>
        <p className="rp-meta">
          {rangeLabel} · generated {generated || "…"}
        </p>

        {error && <p role="alert">Could not load the report: {error}.</p>}
        {!error && !ready && <p className="rp-empty">Loading the report…</p>}

        {ready && (
          <>
            <AtAGlance
              overview={overview}
              electiveDemand={institution.electiveDemand}
              rangePhrase={rangeLabel.toLowerCase()}
            />

            <ReportSection
              n={2}
              title="Engagement"
              lead="Students active each week: distinct students with at least one action in the planner."
            >
              <WeeklyActive weeks={overview.weeklyActive} suppressed={overview.cohort.suppressed} />
              <div className="rp-panels" style={{ marginTop: 14 }}>
                <AdvisingImpact advising={institution.advising} />
              </div>
            </ReportSection>

            <ReportSection
              n={3}
              title="Plan progress and the regulation"
              lead={regulationAnswer(institution.categoryCoverage, hasCohort)}
            >
              <div className="rp-panels">
                <CohortProgress progress={institution.cohortProgress} />
                <CategoryCoverage coverage={institution.categoryCoverage} />
                {institution.ppdCoverage && <PpdCoverage coverage={institution.ppdCoverage} />}
                {institution.columnBalance && (
                  <ColumnBalance balance={institution.columnBalance} hasCohort={hasCohort} />
                )}
              </div>
            </ReportSection>

            <ReportSection
              n={4}
              title="Course demand"
              lead={demandAnswer(institution.demand, hasCohort, institution.electiveDemand)}
            >
              {hasCohort ? <DemandTables demand={institution.demand} termLabel={termLabel} /> : <Empty />}
              <div className="rp-panels" style={{ marginTop: 14 }}>
                <CatalogueHealth catalogue={institution.catalogue} slug={slug} hasCohort={hasCohort} defaultExpanded />
              </div>
            </ReportSection>

            <ReportSection n={5} title="Elective patterns">
              {hasCohort ? (
                <div className="rp-panels">
                  <ElectivePatterns data={institution} termLabel={termLabel} expanded />
                </div>
              ) : (
                <Empty />
              )}
            </ReportSection>

            <ReportSection n={n()} title="Activity in the planner">
              <ActivityByType rows={extras?.failed ? null : extra.activityByType} />
            </ReportSection>

            {showReview && (
              <ReportSection n={n()} title="Advising and review">
                <ReviewTurnaround turnaround={extra.reviewTurnaround} />
              </ReportSection>
            )}

            {showCodes && (
              <ReportSection n={n()} title="ID accounts by cohort code">
                <CohortCodes data={extras?.failed ? null : extra.cohortCodes} rangePhrase={rangeLabel.toLowerCase()} />
              </ReportSection>
            )}

            <ReportSection n={n()} title="Privacy and method">
              <ul className="rp-list">
                <li>
                  Figures about groups of students appear only when the group has at least 5 students. Smaller groups
                  are counted but not shown, and print as "&lt;5".
                </li>
                <li>Each student counts once, on their current plan. Staff accounts are not counted.</li>
                <li>ID accounts carry no name or email. This report names no student.</li>
                <li>
                  "Students active" and the weekly figures use the {rangeLabel.toLowerCase()} window. Plan and course
                  figures describe the plans as they stand on {generated}.
                </li>
              </ul>
            </ReportSection>
          </>
        )}
      </main>
    </div>
  );
}
