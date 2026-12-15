// Track/profile behavioral-correlation panels — split out of
// AdminCurriculum.jsx (pure extraction — no behaviour change) per
// docs/plans/2026-09-24-code-cleanup-plan.md §3b/3c. TrackProfileElectiveMatrix,
// PpdAdherenceByTrackProfile, ElectiveAbandonment and TermLoadByTrackProfile
// now use the shared TableHead.

import { useState } from "react";
import { AdminTable, TableHead, TD_STYLE, TH_STYLE } from "../../components/AdminShell.jsx";
import { Section } from "../../components/adminCharts.jsx";
import { P, T } from "../../lib/theme.js";
import { ACTIVE_VARIANT_NOTE, K_ANON_NOTE, NO_DATE_CUTOFF_NOTE } from "./shared.jsx";

// ── Track/profile behavioral correlations ──────────────────────────────────
// TU Delft's mirror of the module-column correlations, for tenants that run
// track/profile onboarding. Render null when the cohort hasn't tagged a track
// yet (see institution.js — no config flag, data-driven no-op).
export function TrackProfileElectiveMatrix({ data }) {
  if (!data || data.rows.length === 0) return null;
  return (
    <Section
      title="Track × elective choices"
      subtitle="For every specialisation, which electives that cohort actually places, and by how many students"
      help={`One row per (track, profile, elective): how many distinct students in that specialisation have placed that elective. Unlike the module-column panels, the specialisation here is declared by the student at onboarding, not inferred.

Only plans that carry a track are included, and only elective categories are counted — compulsory modules and the thesis never appear. ${ACTIVE_VARIANT_NOTE} ${NO_DATE_CUTOFF_NOTE} A student contributes one row per elective they placed, so the counts do not sum to cohort size.

${K_ANON_NOTE}`}
    >
      <AdminTable>
        <TableHead cols={["Track", "Profile", "Elective", "Category", "Students"]} />
        <tbody>
          {data.rows.map((r) => (
            <tr key={`${r.trackCode}-${r.profileCode}-${r.code}`} style={{ borderBottom: `1px solid ${P.borderLt}` }}>
              <td style={{ ...TD_STYLE, paddingLeft: 14, fontWeight: 600, color: P.ink }}>{r.trackCode}</td>
              <td style={{ ...TD_STYLE, color: P.slate2 }}>{r.profileCode || "—"}</td>
              <td style={TD_STYLE}>
                <span style={{ fontFamily: "monospace", fontWeight: 700, marginRight: 6 }}>{r.code}</span>
                <span style={{ color: P.slate2 }}>{r.name}</span>
              </td>
              <td style={{ ...TD_STYLE, color: P.slate3, fontSize: 11 }}>{r.category}</td>
              <td style={{ ...TD_STYLE, fontWeight: 600, color: P.ink }}>{r.students}</td>
            </tr>
          ))}
        </tbody>
      </AdminTable>
      <div style={{ fontSize: 11, color: P.slate2, marginTop: 10 }}>
        Cells below 5 students are suppressed to avoid identifying an individual in a small cohort.
      </div>
    </Section>
  );
}

export function PpdAdherenceByTrackProfile({ data }) {
  if (!data || data.rows.length === 0) return null;
  return (
    <Section
      title="PPD band adherence by track"
      subtitle="Worst-adherence cohort first — targets advising instead of a blanket nudge"
      help={`The PPD band check above, split by declared specialisation, sorted worst-adherence first so the top row is where advising effort pays most.

"Plans" is every plan in that (track, profile) group, including plans with zero PPD credits — those count as outside the band, not as missing data. "Within band" clears the minimum and stays under the maximum, so a group can score badly by overshooting. ${ACTIVE_VARIANT_NOTE} ${NO_DATE_CUTOFF_NOTE}

The unit is plans, not students: one student holding two plans in the same group contributes twice. Colour is fixed: at least 80% green, 50-79% amber, below 50% red.

${K_ANON_NOTE}`}
    >
      <AdminTable>
        <TableHead cols={["Track", "Profile", "Plans", "Within band", "Avg PPD EC"]} />
        <tbody>
          {data.rows.map((r) => {
            const tone =
              r.pctWithinBand == null
                ? undefined
                : r.pctWithinBand >= 80
                  ? "good"
                  : r.pctWithinBand >= 50
                    ? "warn"
                    : "bad";
            const color = tone === "bad" ? P.redDk : tone === "warn" ? P.amber : tone === "good" ? P.green : P.ink;
            return (
              <tr key={`${r.trackCode}-${r.profileCode}`} style={{ borderBottom: `1px solid ${P.borderLt}` }}>
                <td style={{ ...TD_STYLE, paddingLeft: 14, fontWeight: 600, color: P.ink }}>{r.trackCode}</td>
                <td style={{ ...TD_STYLE, color: P.slate2 }}>{r.profileCode || "—"}</td>
                <td style={{ ...TD_STYLE, color: P.slate2 }}>{r.plans}</td>
                <td style={{ ...TD_STYLE, fontWeight: 700, color }}>
                  {r.withinBand} ({r.pctWithinBand}%)
                </td>
                <td style={{ ...TD_STYLE, color: P.slate2 }}>{r.avgPpdEc ?? "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </AdminTable>
    </Section>
  );
}

// defaultExpanded: the PDF report prints every row (its buttons are hidden).
export function ElectiveUptakeByTrack({ data, defaultExpanded = false }) {
  const [showAll, setShowAll] = useState(defaultExpanded);
  if (!data || data.rows.length === 0) return null;
  const shown = showAll ? data.rows : data.rows.slice(0, 15);
  return (
    <Section
      title="Elective uptake within eligible track"
      subtitle="Lowest uptake first, scoped to the exact track a course is offered to — sharper than a tenant-wide zero"
      help={`Uptake measured against the right denominator. Each elective is paired only with the tracks it is actually offered to, and "Uptake" is plans in that track that picked it, over all plans in that track.

This is the sharper version of the tenant-wide unused-modules count further down: a module offered to one small track looks dead tenant-wide even when everyone eligible takes it, and this panel separates the two cases. Sorted lowest uptake first — the top rows are the electives your students are eligible for and still avoid. ${ACTIVE_VARIANT_NOTE} ${NO_DATE_CUTOFF_NOTE}

Tracks with fewer than 5 plans are excluded entirely, so a brand-new track will not appear. The first 15 rows are shown; the button reveals the rest.`}
    >
      <AdminTable>
        <thead>
          <tr>
            {["Track", "Elective", "Category", "Track plans", "Picked", "Uptake"].map((h) => (
              <th key={h} style={TH_STYLE}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={`${r.trackCode}-${r.code}`} style={{ borderBottom: `1px solid ${P.borderLt}` }}>
              <td style={{ ...TD_STYLE, paddingLeft: 14, fontWeight: 600, color: P.ink }}>{r.trackCode}</td>
              <td style={TD_STYLE}>
                <span style={{ fontFamily: "monospace", fontWeight: 700, marginRight: 6 }}>{r.code}</span>
                <span style={{ color: P.slate2 }}>{r.name}</span>
              </td>
              <td style={{ ...TD_STYLE, color: P.slate3, fontSize: 11 }}>{r.category}</td>
              <td style={{ ...TD_STYLE, color: P.slate2 }}>{r.trackPlans}</td>
              <td style={{ ...TD_STYLE, color: P.slate2 }}>{r.suppressed ? "<5" : r.plansPicked}</td>
              <td
                style={{
                  ...TD_STYLE,
                  fontWeight: 700,
                  color: r.pctUptake != null && r.pctUptake < 20 ? P.redDk : P.ink,
                }}
              >
                {r.pctUptake == null ? "—" : `${r.pctUptake}%`}
              </td>
            </tr>
          ))}
        </tbody>
      </AdminTable>
      {data.rows.length > 15 && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          style={{
            marginTop: 10,
            fontSize: 12,
            fontWeight: 600,
            padding: "6px 14px",
            borderRadius: T.rBtn,
            border: `1px solid ${P.border}`,
            background: P.card,
            color: P.slate,
            cursor: "pointer",
          }}
        >
          {showAll ? "Show fewer" : `Show all ${data.rows.length}`}
        </button>
      )}
    </Section>
  );
}

export function ElectiveAbandonment({ data }) {
  if (!data || data.rows.length === 0) return null;
  return (
    <Section
      title="Opened, then abandoned"
      subtitle="Modules students put into a plan and later took back out — highest share first"
      help={`Source: the planner's own add/remove events, not the saved plan. A plan row shows only its current state, so a module that was tried and dropped leaves no trace in it — this panel is the only place that difference is visible.

The unit is DISTINCT STUDENTS, not events. A student rearranging a plan may add and remove the same module several times; they count once on each side, so indecision does not read as a catalogue problem.

"Backed out" is not a subset of "Added": the two counts are taken over the same ${data.sinceDays}-day window, but a student may have added the module before that window opened. That is why the share is capped at 100%.

Rows where fewer than ${data.minCohort} students added the module, or fewer than ${data.minCohort} backed out, are dropped in the database and never reach this page. A high share here usually means the module reads well in the catalogue and fails on contact with a real plan — a timetable clash, a prerequisite, or an EC total that stops fitting.`}
    >
      <AdminTable>
        <TableHead cols={["Module", "Category", "Added", "Backed out", "Share"]} />
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.code} style={{ borderBottom: `1px solid ${P.borderLt}` }}>
              <td style={{ ...TD_STYLE, paddingLeft: 14 }}>
                <span style={{ fontFamily: "monospace", fontWeight: 700, marginRight: 6 }}>{r.code}</span>
                <span style={{ color: P.slate2 }}>{r.name}</span>
              </td>
              <td style={{ ...TD_STYLE, color: P.slate3, fontSize: 11 }}>{r.category}</td>
              <td style={{ ...TD_STYLE, color: P.slate2 }}>{r.added}</td>
              <td style={{ ...TD_STYLE, color: P.slate2 }}>{r.removed}</td>
              <td style={{ ...TD_STYLE, fontWeight: 700, color: r.abandonRate >= 50 ? P.redDk : P.ink }}>
                {r.abandonRate}%
              </td>
            </tr>
          ))}
        </tbody>
      </AdminTable>
    </Section>
  );
}

export function TermLoadByTrackProfile({ data, termLabel }) {
  if (!data || data.rows.length === 0) return null;
  return (
    <Section
      title="Programme-term loading by track"
      subtitle="Whether a specialisation front- or back-loads a programme term — invisible in the tenant-wide forecast above"
      help={`For each specialisation and programme term: how many plans place anything at all in that programme term, the total credits they place, and the average per plan.

"Avg EC / plan" is the number to read — it says whether a cohort front-loads or back-loads, which the tenant-wide forecast averages away. Every module counts here, compulsory and elective alike, unlike the elective-only panels above. Only plans carrying a track are included. ${ACTIVE_VARIANT_NOTE} ${NO_DATE_CUTOFF_NOTE}

A plan with nothing in a programme term is absent from that row rather than counted as zero, so the average describes students who have planned that programme term, not the whole cohort.

${K_ANON_NOTE}`}
    >
      <AdminTable>
        <TableHead cols={["Track", "Profile", "Programme term", "Plans", "Total EC", "Avg EC / plan"]} />
        <tbody>
          {data.rows.map((r) => (
            <tr key={`${r.trackCode}-${r.profileCode}-${r.term}`} style={{ borderBottom: `1px solid ${P.borderLt}` }}>
              <td style={{ ...TD_STYLE, paddingLeft: 14, fontWeight: 600, color: P.ink }}>{r.trackCode}</td>
              <td style={{ ...TD_STYLE, color: P.slate2 }}>{r.profileCode || "—"}</td>
              <td style={TD_STYLE}>{termLabel(r.term)}</td>
              <td style={{ ...TD_STYLE, fontWeight: 600 }}>{r.plans}</td>
              <td style={{ ...TD_STYLE, color: P.slate2 }}>{r.totalEc}</td>
              <td style={{ ...TD_STYLE, color: P.slate2 }}>{r.avgEcPerPlan}</td>
            </tr>
          ))}
        </tbody>
      </AdminTable>
    </Section>
  );
}
