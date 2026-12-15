// Elective-column panels — split out of AdminCurriculum.jsx (pure extraction
// — no behaviour change) per docs/plans/2026-09-24-code-cleanup-plan.md §3b/3c.
// DominantColumnElectives and ColumnTermLoad now use the shared TableHead.

import { AdminTable, TableHead, TD_STYLE, TH_STYLE } from "../../components/AdminShell.jsx";
import { Section } from "../../components/adminCharts.jsx";
import { P, T } from "../../lib/theme.js";
import { ACTIVE_VARIANT_NOTE, K_ANON_NOTE, NO_DATE_CUTOFF_NOTE } from "./shared.jsx";

// ── Elective-column balance ────────────────────────────────────────────────
// With no cohort yet, the supply half of this table is still real and useful
// (how many modules each regulated column actually offers), so the table stays
// — but every demand-derived cell renders "—" rather than a 0 that would read
// as a measurement.
export function ColumnBalance({ balance, hasCohort }) {
  if (!balance || balance.columns.length === 0) return null;
  // Pressure = seats demanded per module offered. Flag the columns where the
  // catalogue is thin relative to how many students the regulation routes
  // through it — the structural problem a curriculum committee can act on.
  const peakPressure = Math.max(1, ...balance.columns.map((c) => c.pressure || 0));
  const dem = (v, suffix = "") => (hasCohort ? `${v}${suffix}` : "—");

  return (
    <Section
      title="Elective column balance"
      subtitle={
        hasCohort
          ? "Demand against catalogue supply for each regulated elective column — where the curriculum is structurally thin"
          : "Catalogue supply per regulated elective column. Demand columns fill in once students start planning."
      }
      help={`One row per elective column declared in this programme's regulations. Both halves are restricted to the one catalogue category the columns partition (${balance.category}) — modules outside it are not counted on either side.

Supply: "Modules offered" is how many distinct catalogue modules carry that column tag. A module tagged for several columns is counted in each, so the column figures do not sum to the catalogue size. A column showing 0 modules against a non-zero EC minimum is flagged red: the regulation demands credits the catalogue cannot currently supply.

Demand: "Students" is distinct students with at least one module from that column in their plan. ${ACTIVE_VARIANT_NOTE} "Cohort reach" is that count over every plan in the tenant — a column carrying a hard minimum but low reach is a compliance risk, not a preference. "Avg EC / student" divides the credits planned in the column by those same students.

"Pressure" is seats demanded per module offered. High pressure means the regulation routes the cohort through few rooms; it is a ratio, not a capacity check, and knows nothing about actual room sizes. The red highlight marks columns within a third of the highest pressure on the page, so it is relative to this cohort, not an absolute threshold.

Modules with no column tag at all are pooled into the catch-all column rather than dropped.`}
    >
      <AdminTable>
        <thead>
          <tr>
            {["Column", "Rule", "Modules offered", "Students", "Avg EC / student", "Cohort reach", "Pressure"].map(
              (h) => (
                <th key={h} style={TH_STYLE}>
                  {h}
                </th>
              )
            )}
          </tr>
        </thead>
        <tbody>
          {balance.columns.map((c) => {
            const thin = hasCohort && c.pressure != null && c.pressure >= peakPressure * 0.66 && c.catalogueCourses > 0;
            const unreachable = c.catalogueCourses === 0 && (c.min ?? 0) > 0;
            return (
              <tr key={c.key} style={{ borderBottom: `1px solid ${P.borderLt}` }}>
                <td style={{ ...TD_STYLE, paddingLeft: 14 }}>
                  <span style={{ fontWeight: 600, color: P.ink }}>
                    {c.n ? `${c.n}. ` : ""}
                    {c.label}
                  </span>
                </td>
                <td style={{ ...TD_STYLE, color: P.slate2, whiteSpace: "nowrap" }}>
                  {c.min != null && c.min > 0 ? `min ${c.min} EC` : "—"}
                  {c.max != null ? ` · max ${c.max}` : ""}
                </td>
                <td style={{ ...TD_STYLE, color: unreachable ? P.redDk : P.ink, fontWeight: unreachable ? 700 : 400 }}>
                  {c.catalogueCourses}
                </td>
                <td style={{ ...TD_STYLE, fontWeight: 600, color: P.ink }}>{dem(c.students)}</td>
                <td style={{ ...TD_STYLE, color: P.slate2 }}>{dem(c.avgEcPerStudent)}</td>
                <td style={TD_STYLE}>
                  {hasCohort ? (
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <div
                        style={{
                          width: 56,
                          height: 6,
                          background: P.borderLt,
                          borderRadius: T.rPill,
                          overflow: "hidden",
                        }}
                      >
                        <div style={{ width: `${c.reachPct ?? 0}%`, height: "100%", background: P.brandFill }} />
                      </div>
                      <span style={{ color: P.slate2 }}>{c.reachPct == null ? "—" : `${c.reachPct}%`}</span>
                    </div>
                  ) : (
                    <span style={{ color: P.slate3 }}>—</span>
                  )}
                </td>
                <td style={{ ...TD_STYLE, color: thin ? P.redDk : P.slate2, fontWeight: thin ? 700 : 400 }}>
                  {hasCohort && c.pressure != null ? `${c.pressure}×` : "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </AdminTable>
      <div style={{ fontSize: 11, color: P.slate2, marginTop: 10, lineHeight: 1.5 }}>
        <strong>Pressure</strong> is seats demanded per module offered in that column. A column carrying a hard EC
        minimum on a small module list routes the whole cohort through the same few rooms — visible here, and nowhere in
        the module handbook.
        {!hasCohort && " Shown once the first plans come in."}
      </div>
    </Section>
  );
}

// ── Module-column behavioral correlations ──────────────────────────────────
// TUM has no track/profile onboarding — a plan's dominant moduleColumn (most
// EC placed in it) is the closest thing to a declared specialisation. All
// four render null for a tenant without moduleColumns configured (TU Delft).
export function DominantColumnElectives({ data }) {
  if (!data || data.rows.length === 0) return null;
  return (
    <Section
      title="Specialisation → supplementary picks"
      subtitle="For each plan's dominant module column (most EC placed), which supplementary electives that cohort actually chooses"
      help={`Students here never declare a specialisation, so one is inferred: each plan is assigned the single elective column in which it has placed the most credits, and that becomes its "dominant column". A plan spread evenly across two columns is still forced into one of them, so treat the grouping as a strong hint, not a declaration.

Each row then says: among plans with that dominant column, how many distinct students also placed this supplementary elective. ${ACTIVE_VARIANT_NOTE} ${NO_DATE_CUTOFF_NOTE} Only supplementary categories appear as the elective — the modules that defined the column are not repeated back as picks.

${K_ANON_NOTE}`}
    >
      <AdminTable>
        <TableHead cols={["Column", "Elective", "Category", "Students"]} />
        <tbody>
          {data.rows.map((r) => (
            <tr key={`${r.col}-${r.code}`} style={{ borderBottom: `1px solid ${P.borderLt}` }}>
              <td style={{ ...TD_STYLE, paddingLeft: 14, fontWeight: 600, color: P.ink }}>{r.col}</td>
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

export function ColumnTermLoad({ data, termLabel }) {
  if (!data || data.rows.length === 0) return null;
  return (
    <Section
      title="Column loading by programme term"
      subtitle="Per-module-column demand rolled up per programme term — the grain a curriculum committee actually staffs against"
      help={`The demand forecast one level up: instead of per module, demand is rolled up to the elective column, per programme term. "Students" counts distinct students with at least one module from that column placed in that term; "EC planned" sums the credits of those placements.

A student appears in every column and every programme term they have placed something in, so neither figure sums to a headcount. Restricted to the catalogue category the columns partition, so supplementary electives and compulsory modules are not in these numbers. ${ACTIVE_VARIANT_NOTE}

${K_ANON_NOTE}`}
    >
      <AdminTable>
        <TableHead cols={["Column", "Programme term", "Students", "EC planned"]} />
        <tbody>
          {data.rows.map((r) => (
            <tr key={`${r.col}-${r.term}`} style={{ borderBottom: `1px solid ${P.borderLt}` }}>
              <td style={{ ...TD_STYLE, paddingLeft: 14, fontWeight: 600, color: P.ink }}>{r.col}</td>
              <td style={TD_STYLE}>{termLabel(r.term)}</td>
              <td style={{ ...TD_STYLE, fontWeight: 600 }}>{r.students}</td>
              <td style={{ ...TD_STYLE, color: P.slate2 }}>{r.ecPlanned}</td>
            </tr>
          ))}
        </tbody>
      </AdminTable>
    </Section>
  );
}
