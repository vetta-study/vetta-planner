// Module demand forecast panel — split out of AdminCurriculum.jsx (pure
// extraction — no behaviour change) per docs/plans/2026-09-24-code-cleanup-plan.md §3b.

import { useState } from "react";
import { AdminTable, SegTabs, segItemStyle, segTrackStyle, TD_STYLE, TH_STYLE } from "../../components/AdminShell.jsx";
import { Empty, Section } from "../../components/adminCharts.jsx";
import { P, T } from "../../lib/theme.js";
import { ACTIVE_VARIANT_NOTE, K_ANON_NOTE, NO_DATE_CUTOFF_NOTE, PROGRAMME_TERM_NOTE, StatTile } from "./shared.jsx";

// ── Module demand forecast ─────────────────────────────────────────────────
const DEMAND_HELP = `One row per module a student has placed in the selected programme term, counting DISTINCT students — a student who moves the same module twice still counts once. ${ACTIVE_VARIANT_NOTE} ${NO_DATE_CUTOFF_NOTE} This is intent, not registration: nobody has enrolled in anything here. Only student accounts are counted — administrators and advisors trying the tool are left out.

${K_ANON_NOTE} Modules planned by fewer than 5 students are counted in the "hidden" note under the table but never listed.

"Electives only" counts a student only when the module is NOT compulsory for them. That is decided per student, not per module: a module that is core on one track is an elective pick for a student on another track, and a profile module is compulsory only on a matching track and profile. The "Chosen / compulsory" split is withheld (shown as "withheld") whenever either half would describe fewer than 5 students, because the other half plus the total would reveal it. The two halves can add up to slightly more than the total: a student keeping plans on two different tracks counts once in each.

"Seats demanded" is the sum of those per-module student counts, so it is seats, NOT a headcount — one student taking four modules contributes four seats. "Student-EC" is each module's credit value times its student count, summed: the teaching-load proxy you staff against, since 40 students × 5 EC is a different problem from 8 × 5. A module a student placed whose catalogue entry has since been deleted still counts as demand and is shown as "not in catalogue" rather than silently dropped.

Only the busiest 30 modules per programme term are listed; the CSV export carries every one of them.

${PROGRAMME_TERM_NOTE}`;

// null = withheld because one half is under the privacy floor. Showing "<5 / <5"
// would wrongly suggest both halves are small.
function splitLabel(c) {
  if (c.electiveStudents == null) return <span title="one half is under 5 students">withheld</span>;
  return `${c.electiveStudents} / ${c.requiredStudents}`;
}

export function DemandForecast({ demand, termLabel, onExport, hasPlans = false }) {
  const terms = demand?.terms || [];
  const [active, setActive] = useState(terms[0]?.term ?? 1);
  const [electivesOnly, setElectivesOnly] = useState(false);
  const termRow = terms.find((t) => t.term === active) || terms[0];
  // Older payloads have no electives block; fall back to the full view.
  const term = electivesOnly && termRow?.electives ? termRow.electives : termRow;
  const countOf = (c) => (electivesOnly ? c.electiveStudents : c.students);

  if (terms.length === 0) {
    return (
      <Section
        title="Module demand forecast"
        subtitle="How many students plan to take each module, per programme term — months before registration opens"
        help={DEMAND_HELP}
      >
        <Empty
          label={
            hasPlans
              ? "Figures appear once at least 5 students have a plan."
              : "No plans yet — this populates as students place modules."
          }
        />
      </Section>
    );
  }

  // Scale the intensity bar against the busiest module in THIS term, so each
  // term is read on its own terms rather than being flattened by semester 1.
  const peak = Math.max(1, ...(term?.courses || []).map(countOf));

  return (
    <Section
      title="Module demand forecast"
      subtitle="Distinct students who currently plan each module. Forward-looking — this is intent, not registration."
      help={DEMAND_HELP}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
        <SegTabs
          tabs={terms.map((t) => ({ id: t.term, label: termLabel(t.term) }))}
          active={active}
          onChange={setActive}
          label="Term"
          style={{ marginBottom: 0 }}
        />
        <fieldset style={{ ...segTrackStyle(), display: "flex", margin: "0 0 0 auto", minWidth: 0 }}>
          <legend className="sr-only">Which modules to count</legend>
          {[
            [false, "All planned"],
            [true, "Electives only"],
          ].map(([value, label]) => (
            <button
              key={label}
              type="button"
              aria-pressed={electivesOnly === value}
              onClick={() => setElectivesOnly(value)}
              style={segItemStyle(electivesOnly === value)}
            >
              {label}
            </button>
          ))}
        </fieldset>
        <button
          type="button"
          onClick={onExport}
          style={{
            padding: "6px 14px",
            fontSize: 13,
            fontWeight: 600,
            borderRadius: T.rBtn,
            cursor: "pointer",
            border: `1px solid ${P.border}`,
            background: P.card,
            color: P.slate,
          }}
        >
          Export all terms (CSV)
        </button>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
          gap: 10,
          marginBottom: 18,
        }}
      >
        <StatTile label="Modules in demand" value={term.moduleCount} />
        <StatTile label="Seats demanded" value={term.seatCount} sub="sum over modules" />
        <StatTile label="Student-EC" value={term.studentEc} sub="teaching load proxy" />
      </div>

      <AdminTable>
        <thead>
          <tr>
            {[
              "#",
              "Module",
              "EC",
              electivesOnly ? "Chose it" : "Students",
              "Chosen / compulsory",
              "Student-EC",
              "Column",
            ].map((h) => (
              <th key={h} style={TH_STYLE}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {term.courses.map((c, i) => (
            <tr key={c.code} style={{ borderBottom: `1px solid ${P.borderLt}` }}>
              <td style={{ ...TD_STYLE, paddingLeft: 14, color: P.slate3, width: 28 }}>{i + 1}</td>
              <td style={TD_STYLE}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontFamily: "monospace", fontWeight: 700, color: P.ink }}>{c.code}</span>
                  <span
                    style={{
                      color: P.slate2,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      maxWidth: 330,
                    }}
                  >
                    {c.name || <em style={{ color: P.redDk }}>not in catalogue</em>}
                  </span>
                </div>
              </td>
              <td style={{ ...TD_STYLE, color: P.slate2 }}>{c.ec ?? "—"}</td>
              <td style={TD_STYLE}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <div
                    style={{ width: 70, height: 6, background: P.cyanLt, borderRadius: T.rPill, overflow: "hidden" }}
                  >
                    <div style={{ width: `${(countOf(c) / peak) * 100}%`, height: "100%", background: P.brandFill }} />
                  </div>
                  <strong style={{ color: P.ink }}>{countOf(c)}</strong>
                </div>
              </td>
              <td style={{ ...TD_STYLE, color: P.slate2 }}>{splitLabel(c)}</td>
              <td style={{ ...TD_STYLE, color: P.slate2 }}>
                {electivesOnly
                  ? c.ec == null
                    ? "—"
                    : Math.round(c.ec * c.electiveStudents * 10) / 10
                  : (c.studentEc ?? "—")}
              </td>
              <td style={{ ...TD_STYLE, color: P.slate3, fontSize: 11 }}>{(c.columns || []).join(", ") || "—"}</td>
            </tr>
          ))}
        </tbody>
      </AdminTable>
      {term.courses.length === 0 && (
        <div style={{ fontSize: 12, color: P.slate2, padding: "10px 0" }}>
          No module in this programme term has 5 or more students choosing it as an elective yet.
        </div>
      )}
      {term.truncated > 0 && (
        <div style={{ fontSize: 11, color: P.slate2, marginTop: 8 }}>
          Showing the top {term.courses.length} of {term.courses.length + term.truncated} modules with demand this
          programme term — the CSV export carries all of them.
        </div>
      )}
      {termRow.hiddenModules > 0 && (
        <div style={{ fontSize: 11, color: P.slate2, marginTop: 8 }}>
          {termRow.hiddenModules} more module{termRow.hiddenModules === 1 ? " is" : "s are"} planned by fewer than 5
          students and not listed, so no small group can be traced back to an individual.
        </div>
      )}
    </Section>
  );
}
