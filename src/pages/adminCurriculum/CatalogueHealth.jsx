// Catalogue health, advising-impact and plan-structure panels — split out of
// AdminCurriculum.jsx (pure extraction — no behaviour change) per
// docs/plans/2026-09-24-code-cleanup-plan.md §3b.

import { useState } from "react";
import { Section } from "../../components/adminCharts.jsx";
import { P, T } from "../../lib/theme.js";
import { GAP, K_ANON_NOTE, Meter, StatTile } from "./shared.jsx";

// ── Catalogue health ───────────────────────────────────────────────────────
// defaultExpanded: the PDF report prints the never-chosen list (its buttons are hidden).
export function CatalogueHealth({ catalogue, slug, hasCohort, defaultExpanded = false }) {
  const [showDead, setShowDead] = useState(defaultExpanded);
  if (!catalogue || catalogue.total === 0) return null;
  return (
    <Section
      title="Catalogue health"
      subtitle={
        hasCohort
          ? `${catalogue.total} modules — field completeness and modules no student has ever placed`
          : `${catalogue.total} modules — field completeness`
      }
      help={`Two separate signals, deliberately not blended into one score.

Field completeness measures the catalogue against itself: for each field students actually read, the share of this tenant's ${catalogue.total} modules that carry it. It is a presence check, not a quality check — a one-word description counts as present. "Prerequisites" counts modules with at least one prerequisite recorded, so a module that genuinely has none is indistinguishable from one nobody has filled in. Colour is fixed: at least 90% green, 60-89% amber, below 60% red.

Unused modules are those never placed in any plan by any student. Unlike every other panel on this page, this one looks at all plan variants, not just the active one — a module kept only in someone's alternative Plan B still counts as used, so the figure is a conservative floor for dead weight. Either such a module is mis-tagged and effectively unreachable in the planner, or the demand genuinely is not there; both are worth knowing before the next catalogue revision. The count is exact; the browsable list shows the first 40.`}
    >
      <div style={{ display: "grid", gridTemplateColumns: hasCohort ? "1fr 1fr" : "1fr", gap: GAP }}>
        <div>
          <div style={{ fontSize: 12, fontWeight: 600, color: P.slate2, marginBottom: 4 }}>Field completeness</div>
          {catalogue.fields.map((f) => (
            <Meter
              key={f.key}
              label={f.label}
              pct={f.pct ?? 0}
              tone={f.pct == null ? undefined : f.pct >= 90 ? "good" : f.pct >= 60 ? "warn" : "bad"}
              right={f.pct == null ? "—" : `${f.pct}%`}
              sub={`${f.present} of ${catalogue.total} modules`}
            />
          ))}
        </div>
        {/* "100% of your catalogue is unused" is true and meaningless before
            the first plan exists — and reads as a verdict on the catalogue
            rather than an absence of students. Suppressed entirely until
            there is a cohort to measure against. */}
        {!hasCohort && (
          <div style={{ fontSize: 11, color: P.slate2, marginTop: 12, lineHeight: 1.6 }}>
            Module usage — which modules students actually place, and which none ever do — appears here once the first
            plans come in. Field completeness above is a property of the catalogue itself and is already meaningful: fix
            any of it on the{" "}
            <a href={`/admin/${slug}/settings/catalogue`} style={{ color: P.link }}>
              Courses
            </a>{" "}
            page.
          </div>
        )}
        {hasCohort && (
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: P.slate2, marginBottom: 4 }}>Unused modules</div>
            <div style={{ padding: "4px 0 12px", marginBottom: 10 }}>
              <div
                style={{
                  fontSize: 24,
                  fontWeight: 700,
                  color: catalogue.neverChosenPct > 50 ? P.warn : P.ink,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {catalogue.neverChosenCount}
                <span style={{ fontSize: 13, fontWeight: 500, color: P.slate2 }}>
                  {" "}
                  / {catalogue.total} ({catalogue.neverChosenPct}%)
                </span>
              </div>
              <div style={{ fontSize: 11, color: P.slate2, marginTop: 4, lineHeight: 1.5 }}>
                Modules no student has placed in any plan. Either the module is mis-tagged and effectively unreachable
                in the planner, or the demand genuinely is not there — both are worth knowing before the next catalogue
                revision.
              </div>
            </div>
            {catalogue.neverChosen.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setShowDead((v) => !v)}
                  style={{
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
                  {showDead ? "Hide list" : `Show first ${catalogue.neverChosen.length}`}
                </button>
                {showDead && (
                  <div style={{ marginTop: 10, maxHeight: 260, overflowY: "auto" }}>
                    {catalogue.neverChosen.map((c) => (
                      <div
                        key={c.code}
                        style={{
                          display: "flex",
                          gap: 8,
                          padding: "5px 0",
                          borderBottom: `1px solid ${P.borderLt}`,
                          fontSize: 12,
                        }}
                      >
                        <span style={{ fontFamily: "monospace", fontWeight: 600, color: P.ink, flexShrink: 0 }}>
                          {c.code}
                        </span>
                        <span
                          style={{
                            color: P.slate2,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {c.name}
                        </span>
                        <span style={{ marginLeft: "auto", color: P.slate3, flexShrink: 0 }}>{c.category || "—"}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
            <div style={{ fontSize: 11, color: P.slate2, marginTop: 10 }}>
              Fix any of this on the{" "}
              <a href={`/admin/${slug}/settings/catalogue`} style={{ color: P.link }}>
                Courses
              </a>{" "}
              page — edits take effect for students immediately.
            </div>
          </div>
        )}
      </div>
    </Section>
  );
}

// ── Advising impact ────────────────────────────────────────────────────────
export function AdvisingImpact({ advising }) {
  if (!advising) return null;
  return (
    <Section
      title="Advising load absorbed"
      subtitle="Student questions the planner answered that would otherwise have reached a member of staff"
      help={`An estimate with its assumptions on the table, covering the last ${advising.sinceDays} days.

Only deliberate help-seeking actions count. An AI consultation is valued at ${advising.model.aiMinutes} minutes of staff time — read the question, check the catalogue, write a reply — and an automated regulation check at ${advising.model.validationMinutes} minutes, the cost of checking one plan against the examination regulations by hand. Page views, browsing and course clicks count zero. Exported plans are reported but valued at zero minutes.

Hours saved is simply those two counts times those two rates. The rates are a judgement, not a measurement, and they are deliberately low: the figure is a floor, not an estimate of the true saving. It also assumes every one of these interactions would otherwise have reached a member of staff, which overstates it in the other direction — some students would simply have guessed.`}
    >
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 10 }}>
        <StatTile label="Staff hours saved" value={advising.hoursSaved} sub={`last ${advising.sinceDays} days`} />
        <StatTile label="AI consultations" value={advising.aiInteractions} sub={`× ${advising.model.aiMinutes} min`} />
        <StatTile
          label="Rule checks run"
          value={advising.validations}
          sub={`× ${advising.model.validationMinutes} min`}
        />
        <StatTile label="Plans exported" value={advising.exports} sub="PDF, for advising sessions" />
      </div>
      <div style={{ fontSize: 11, color: P.slate2, marginTop: 12, lineHeight: 1.6 }}>
        <strong>How this is calculated.</strong> Only deliberate help-seeking actions count: an AI consultation is
        valued at {advising.model.aiMinutes} minutes of staff time (read the question, check the catalogue, write a
        reply) and an automated regulation check at {advising.model.validationMinutes} minutes (manually checking a plan
        against the examination regulations). Page views, browsing and course clicks count zero. The figure is
        deliberately conservative — it is a floor, not an estimate.
      </div>
    </Section>
  );
}

// ── Plan-structure distribution ────────────────────────────────────────────
const STRUCTURE_MODE_LABEL = { fullTime: "Full-time", partTime: "Part-time", custom: "Custom" };

export function StructureDistribution({ data }) {
  if (!data || data.rows.length === 0) return null;
  return (
    <Section
      title="Plan structure distribution"
      subtitle="Which pace students actually chose — full-time, part-time, or a custom semester count"
      help={`Each student's most recently CHOSEN structure mode, from the structure_selected event fired by the plan-structure picker. Data starts at v0.23.0.0 — that is when this event was allowlisted into the events table, though it was fired from day one, so any earlier choice is gone and a tenant that adopted multi-semester before that release will undercount.

A later restructure (structure_changed) only changes the semester count within the mode already chosen — it does not change the mode itself — so it is not read here.

${K_ANON_NOTE}`}
    >
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 10 }}>
        {data.rows.map((r) => (
          <StatTile
            key={r.mode}
            label={STRUCTURE_MODE_LABEL[r.mode] || r.mode}
            value={r.students}
            sub={r.pct != null ? `${r.pct}% of shown cohort` : undefined}
          />
        ))}
      </div>
    </Section>
  );
}
