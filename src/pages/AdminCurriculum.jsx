// Insights — /admin/:tenant/curriculum
//
// Named "Curriculum & capacity" until 2026-08-28. The outreach drafts had been
// calling this surface "StudyPlanner Insights" to 47 already-emailed
// coordinators, and a recipient who opens a demo should find the name they were
// given. The route keeps its /curriculum path so existing links survive.
//
// The institutional view. Every other admin page answers a product question
// ("is the tool working?"); this one answers the department's questions:
//
//   How many students will sit in each module next term?
//   Which examination-regulation minimum is the cohort failing?
//   Which elective column is structurally oversubscribed?
//   Which modules is nobody taking, and which are missing catalogue data?
//   What advising load has the tool absorbed?
//
// All of it is forward-looking: it describes what students INTEND, months
// before a registration system could know. Backed by GET /api/admin/institution
// (api/_lib/admin/institution.js), aggregate-only — no student is named here.
//
// Panels split into src/pages/adminCurriculum/* per
// docs/plans/2026-09-24-code-cleanup-plan.md §3b (pure extraction, no
// behaviour change) — this file keeps state, fetch and layout only.

import { useAuth } from "@clerk/clerk-react";
import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { AdminShell, ErrorBanner, KPISkeleton } from "../components/AdminShell.jsx";
import { apiFetch } from "../lib/apiFetch.js";
import { P, T } from "../lib/theme.js";
import { AdvisingImpact, CatalogueHealth } from "./adminCurriculum/CatalogueHealth.jsx";
import { ColumnBalance } from "./adminCurriculum/columnPanels.jsx";
import { CategoryCoverage, CohortProgress, PpdCoverage } from "./adminCurriculum/coveragePanels.jsx";
import { DemandForecast } from "./adminCurriculum/DemandForecast.jsx";
import { ElectivePatterns } from "./adminCurriculum/ElectivePatterns.jsx";
import {
  Disclosure,
  demandAnswer,
  pressureAnswer,
  QuestionSection,
  regulationAnswer,
  TopDemand,
} from "./adminCurriculum/questions.jsx";
import { GAP, termLabelFor } from "./adminCurriculum/shared.jsx";

// ── Page ───────────────────────────────────────────────────────────────────
export default function AdminCurriculum() {
  const { slug } = useParams();
  const { getToken, isLoaded, isSignedIn } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn) {
      setError("Sign-in required");
      setLoading(false);
      return;
    }
    let cancelled = false;
    apiFetch(`/api/admin/institution?tenant=${encodeURIComponent(slug)}`, { getToken })
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slug, isLoaded, isSignedIn, getToken]);

  // Term labels come from the tenant's own display config, shipped with the
  // payload — never a hardcoded "Q1"/"Sem 1" on this page.
  const termLabel = useMemo(() => termLabelFor(data?.labels), [data]);

  // The CSV lives behind the same admin auth as everything else, so it can't
  // be a plain <a href> — fetch with the bearer token, then hand the blob to
  // the browser.
  async function exportDemand() {
    setExporting(true);
    try {
      const token = await getToken();
      const res = await fetch(`/api/admin/export?tenant=${encodeURIComponent(slug)}&type=demand`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `module-demand-${slug}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message);
    } finally {
      setExporting(false);
    }
  }

  if (loading) {
    return (
      <AdminShell slug={slug} title="Curriculum">
        <KPISkeleton count={3} />
        <div style={{ color: P.slate3, fontSize: 13, textAlign: "center", paddingTop: 8 }}>
          Loading curriculum data…
        </div>
      </AdminShell>
    );
  }

  if (error && !data) {
    return (
      <AdminShell slug={slug} title="Curriculum">
        <ErrorBanner message={`${error}. Make sure you're signed in as an admin for ${slug}.`} />
      </AdminShell>
    );
  }

  // Every cohort-derived figure on this page is undefined rather than zero
  // before the first plan exists. Rendering them as 0 / 100% would read as a
  // measurement of the programme instead of an absence of students.
  const hasCohort = (data.cohortProgress?.planCount ?? 0) > 0;

  return (
    <AdminShell slug={slug} title="Courses">
      {error && (
        <div style={{ marginBottom: GAP }}>
          <ErrorBanner message={error} />
        </div>
      )}

      {!hasCohort && (
        <div
          style={{
            background: P.cyanLt,
            borderRadius: T.rCard,
            padding: "14px 18px",
            marginBottom: GAP,
            fontSize: 13,
            color: P.cyanDk,
            lineHeight: 1.6,
          }}
        >
          <strong>No student plans yet.</strong> The catalogue and the examination-regulation configuration are loaded
          and shown below. Demand forecasting, regulation coverage and module usage populate automatically as students
          start building plans — nothing further to set up.
        </div>
      )}

      <QuestionSection
        question="What will be demanded next term?"
        answer={demandAnswer(data.demand, hasCohort, data.electiveDemand)}
      >
        <DemandForecast
          demand={data.demand}
          termLabel={termLabel}
          hasPlans={hasCohort}
          onExport={exporting ? () => {} : exportDemand}
        />
      </QuestionSection>

      <QuestionSection
        question="Which courses are under pressure or unused?"
        answer={pressureAnswer(data.catalogue, hasCohort, data.electiveDemand)}
      >
        <div style={{ display: "grid", gap: GAP }}>
          <TopDemand electiveDemand={data.electiveDemand} />
          <CatalogueHealth catalogue={data.catalogue} slug={slug} hasCohort={hasCohort} />
        </div>
      </QuestionSection>

      <QuestionSection
        question="Are students meeting the regulation?"
        answer={regulationAnswer(data.categoryCoverage, hasCohort)}
      >
        <div style={{ display: "grid", gap: GAP }}>
          <CategoryCoverage coverage={data.categoryCoverage} />
          {data.ppdCoverage && <PpdCoverage coverage={data.ppdCoverage} />}
          {data.columnBalance && <ColumnBalance balance={data.columnBalance} hasCohort={hasCohort} />}
        </div>
      </QuestionSection>

      <Disclosure
        label="Elective patterns: deep analysis"
        hint="Which modules and columns students combine, and how plans are shaped."
      >
        <div style={{ display: "grid", gap: GAP }}>
          <ElectivePatterns data={data} termLabel={termLabel} />
          <CohortProgress progress={data.cohortProgress} />
          <AdvisingImpact advising={data.advising} />
        </div>
      </Disclosure>

      <div style={{ textAlign: "center", color: P.slate3, fontSize: 11, marginTop: 24, paddingBottom: 8 }}>
        {slug} · aggregate figures only, no individual student is identified on this page · computed{" "}
        {data.computedAt ? new Date(data.computedAt).toLocaleString() : "—"}
      </div>
    </AdminShell>
  );
}
