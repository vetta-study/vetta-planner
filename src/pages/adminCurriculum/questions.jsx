// Question-led layout pieces for the Courses page (plan §5.3): each section is
// headed by the question it answers, with a one-line answer computed from the
// payload by a fixed template. No generated text.

import { useId, useState } from "react";
import { AdminTable, TD_STYLE, TH_STYLE } from "../../components/AdminShell.jsx";
import { Section } from "../../components/adminCharts.jsx";
import { P, T } from "../../lib/theme.js";

// Mirrors MIN_COHORT_K in api/_lib/admin/shared.js (server-only module).
const MIN_STUDENTS = 5;
export const FLOOR_NOTE = `Figures appear once at least ${MIN_STUDENTS} students have a plan.`;
export const NO_MINIMUMS_NOTE = "This programme has no category minimums configured, so there is none to check.";

export function QuestionSection({ question, answer, children }) {
  return (
    <section style={{ marginBottom: 28 }}>
      <h2 style={{ fontSize: 18, fontWeight: 700, color: P.ink, letterSpacing: -0.2, margin: 0 }}>{question}</h2>
      {answer && <p style={{ fontSize: 13, color: P.slate2, margin: "4px 0 14px", lineHeight: 1.5 }}>{answer}</p>}
      {children}
    </section>
  );
}

const UNAVAILABLE = "Elective figures could not be loaded. Reload the page to try again.";

// Worded on electives across all terms, one count per student: the figures the
// Overview tiles show (payload.electiveDemand, getElectiveDemandSummary), so
// the two pages never disagree. null = that query failed; no second method.
export function demandAnswer(demand, hasPlans, electiveDemand) {
  const terms = demand?.terms || [];
  if (terms.length === 0) return hasPlans ? FLOOR_NOTE : "No plans yet, so there is no demand to forecast.";
  if (!electiveDemand) return UNAVAILABLE;
  const { modulesInDemand: modules, topModule: top } = electiveDemand;
  if (!modules) return `No elective has ${MIN_STUDENTS} or more students planning to take it yet.`;
  const busiest = top ? ` The most chosen is ${top.code} with ${top.students} students.` : "";
  const verb = modules === 1 ? "elective has" : "electives have";
  return `${modules} ${verb} ${MIN_STUDENTS} or more students planning to take ${modules === 1 ? "it" : "them"}.${busiest}`;
}

export function pressureAnswer(catalogue, hasCohort, electiveDemand) {
  if (!hasCohort) return "Usage appears here once students start building plans.";
  const parts = [];
  const top = electiveDemand?.topModule;
  if (top) parts.push(`${top.code} is the most planned elective (${top.students} students).`);
  if (catalogue?.neverChosenCount != null) {
    const n = catalogue.neverChosenCount;
    parts.push(`${n} ${n === 1 ? "module has" : "modules have"} never been chosen by any student.`);
  }
  return parts.join(" ") || FLOOR_NOTE;
}

export function regulationAnswer(coverage, hasCohort) {
  if (!hasCohort) return "No plans yet, so there is nothing to compare with the regulation.";
  // null = the tenant has no categoryMinimums (TU Delft), not a floored result.
  if (!coverage?.categories?.length) return NO_MINIMUMS_NOTE;
  const rows = coverage.categories.filter((c) => c.pctMeetingMin != null);
  if (rows.length === 0) return FLOOR_NOTE;
  const lowest = rows.reduce((a, b) => (b.pctMeetingMin < a.pctMeetingMin ? b : a));
  if (lowest.pctMeetingMin >= 100) return "Every plan meets the minimum in every category.";
  return `The category furthest from its minimum is ${lowest.label || lowest.category}, where ${lowest.pctMeetingMin}% of plans meet it.`;
}

// The cross-term list (payload.electiveDemand): the Overview tile's own figures.
export function TopDemand({ electiveDemand }) {
  const rows = electiveDemand?.topModules ?? [];
  return (
    <Section title="Most planned electives" subtitle="Top 10 electives by distinct students planning to take them">
      {rows.length === 0 ? (
        <div style={{ color: P.slate3, fontSize: 12, fontStyle: "italic" }}>
          {electiveDemand ? FLOOR_NOTE : UNAVAILABLE}
        </div>
      ) : (
        <AdminTable>
          <thead>
            <tr>
              {["#", "Module", "Students"].map((h) => (
                <th key={h} style={TH_STYLE}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((c, i) => (
              <tr key={c.code} style={{ borderBottom: `1px solid ${P.borderLt}` }}>
                <td style={{ ...TD_STYLE, paddingLeft: 14, color: P.slate3, width: 28 }}>{i + 1}</td>
                <td style={TD_STYLE}>
                  <span style={{ fontFamily: "monospace", fontWeight: 700, color: P.ink }}>{c.code}</span>{" "}
                  <span style={{ color: P.slate2 }}>{c.name || "not in catalogue"}</span>
                </td>
                <td style={{ ...TD_STYLE, fontWeight: 700, color: P.ink }}>{c.students}</td>
              </tr>
            ))}
          </tbody>
        </AdminTable>
      )}
    </Section>
  );
}

// Collapsed by default; children are not rendered until opened.
export function Disclosure({ label, hint, children }) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  return (
    <section style={{ marginBottom: 28 }}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((v) => !v)}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          gap: 10,
          textAlign: "left",
          background: P.card,
          border: `1px solid ${P.border}`,
          borderRadius: T.rCard,
          padding: "14px 18px",
          cursor: "pointer",
        }}
      >
        <span aria-hidden="true" style={{ color: P.slate3, fontSize: 12 }}>
          {open ? "▾" : "▸"}
        </span>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: "block", fontSize: 18, fontWeight: 700, color: P.ink, letterSpacing: -0.2 }}>
            {label}
          </span>
          {hint && <span style={{ display: "block", fontSize: 13, color: P.slate2, marginTop: 3 }}>{hint}</span>}
        </span>
      </button>
      <div id={bodyId} style={{ marginTop: open ? 16 : 0 }}>
        {open && children}
      </div>
    </section>
  );
}
