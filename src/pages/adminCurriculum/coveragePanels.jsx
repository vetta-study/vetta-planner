// Regulation-coverage / cohort-progress panels — split out of
// AdminCurriculum.jsx (pure extraction — no behaviour change) per
// docs/plans/2026-09-24-code-cleanup-plan.md §3b.

import { Section } from "../../components/adminCharts.jsx";
import { P, T } from "../../lib/theme.js";
import { ACTIVE_VARIANT_NOTE, Meter, NO_DATE_CUTOFF_NOTE, StatTile } from "./shared.jsx";

// ── Regulation coverage ────────────────────────────────────────────────────
const COVERAGE_HELP = `One row per category minimum configured from this programme's examination regulations. For every plan, the credits placed in that category are summed from the catalogue, then compared against the minimum.

The percentage is plans meeting the minimum over ALL plans — including plans holding zero credits in that category. That is deliberate: a student who has not touched a category has not satisfied it, and averaging only the students who already engaged would flatter every number here. ${ACTIVE_VARIANT_NOTE} ${NO_DATE_CUTOFF_NOTE}

Read it as a forecast of where the cohort currently stands, not as a verdict: an early-semester cohort is supposed to fail most minimums. The cohort average and median sit beneath each bar — a low percentage with a healthy median means a few students are far behind, while a low median means the whole cohort is.

Colour is fixed, not relative: at least 80% is green, 50-79% amber, below 50% red. If plans contain categories your regulations do not mention, they are listed at the bottom — that means the catalogue and the rules configuration have drifted apart, and the affected credits count toward no minimum at all.`;

// One row per rule, not per category: a track-scoped tenant (IDE spec S4.1)
// can carry two rules on one category, e.g. two `theme_spd` minimums.
function ruleKey(c) {
  return `${c.category}:${(c.tracks || []).join(",")}`;
}

export function CategoryCoverage({ coverage }) {
  if (!coverage || coverage.categories.length === 0) return null;
  // With no plans, "0% of the cohort meets this minimum" is arithmetically
  // vacuous but reads as a failing grade. Show the configured rules instead —
  // still useful (it proves the regulations are correctly loaded) without
  // asserting anything about students who do not exist yet.
  if (coverage.planCount === 0) {
    return (
      <Section
        title="Examination-regulation coverage"
        subtitle="Category minimums configured for this programme. Attainment fills in once students start planning."
        help={COVERAGE_HELP}
      >
        {coverage.categories.map((c) => (
          <div
            key={ruleKey(c)}
            style={{
              display: "flex",
              justifyContent: "space-between",
              padding: "8px 0",
              borderBottom: `1px solid ${P.borderLt}`,
              fontSize: 12,
            }}
          >
            <span style={{ color: P.ink, fontWeight: 500 }}>{c.label}</span>
            <span style={{ color: P.slate2, whiteSpace: "nowrap" }}>
              {c.min != null ? `min ${c.min} EC` : "no minimum"}
              {c.max != null ? ` · max ${c.max} EC` : ""}
            </span>
          </div>
        ))}
      </Section>
    );
  }
  return (
    <Section
      title="Examination-regulation coverage"
      subtitle={`Share of the ${coverage.planCount} student${coverage.planCount === 1 ? "" : "s"} whose current plan satisfies each category minimum`}
      help={COVERAGE_HELP}
    >
      {coverage.categories.map((c) => {
        const pct = c.pctMeetingMin;
        const tone = pct == null ? undefined : pct >= 80 ? "good" : pct >= 50 ? "warn" : "bad";
        return (
          <Meter
            key={ruleKey(c)}
            label={c.label}
            pct={pct ?? 0}
            tone={tone}
            right={c.suppressed ? "fewer than 5 students" : pct == null ? "no minimum" : `${pct}%`}
            sub={`${c.min != null ? `min ${c.min} EC · ` : ""}cohort average ${c.avgEc ?? "—"} EC · median ${c.medianEc ?? "—"} EC${
              c.overMax ? ` · ${c.overMax} student(s) over the ${c.max} EC cap` : ""
            }${c.tracks ? ` · ${c.planCount} student(s) on ${c.tracks.join("/")}` : ""}`}
          />
        );
      })}
      {coverage.unmappedCategories.length > 0 && (
        <div style={{ fontSize: 11, color: P.warn, marginTop: 10 }}>
          Modules in student plans carry categories with no configured minimum:{" "}
          <strong>{coverage.unmappedCategories.join(", ")}</strong> — catalogue and regulation config have drifted.
        </div>
      )}
    </Section>
  );
}

// ── PPD balance ─────────────────────────────────────────────────────────────
// The equivalent of CategoryCoverage for a tenant whose degree structure
// expresses one category's EC band via its own dedicated rules_config fields
// (TU Delft's ppdMin/ppdMax) rather than the generic categoryMinimums array —
// same "no minimum" pre-cohort treatment, same Meter presentation.
const PPD_HELP = `The same calculation as the regulation-coverage panel, for the one category this programme expresses as an EC band with both a floor and a ceiling rather than a plain minimum.

For every plan, the credits placed in that category are summed and checked against the band. A plan is "within band" only if it clears the minimum AND stays at or under the maximum, so the percentage falls when students overshoot, not only when they fall short — the sub-line breaks out how many did each. Plans with zero credits in the category are counted as below the minimum, not excluded. ${ACTIVE_VARIANT_NOTE} ${NO_DATE_CUTOFF_NOTE}

This band is the same one that gates real student submissions, so a plan outside it is a plan the student cannot currently submit. Colour is fixed: at least 80% green, 50-79% amber, below 50% red.`;

export function PpdCoverage({ coverage }) {
  if (!coverage) return null;
  if (coverage.planCount === 0) {
    return (
      <Section
        title="PPD balance"
        subtitle="Elective band configured for this programme. Attainment fills in once students start planning."
        help={PPD_HELP}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            padding: "8px 0",
            fontSize: 12,
          }}
        >
          <span style={{ color: P.ink, fontWeight: 500 }}>{coverage.label}</span>
          <span style={{ color: P.slate2, whiteSpace: "nowrap" }}>
            {coverage.min != null ? `min ${coverage.min} EC` : "no minimum"}
            {coverage.max != null ? ` · max ${coverage.max} EC` : ""}
          </span>
        </div>
      </Section>
    );
  }
  const pct = coverage.pctWithinBand;
  const tone = pct == null ? undefined : pct >= 80 ? "good" : pct >= 50 ? "warn" : "bad";
  return (
    <Section
      title="PPD balance"
      subtitle={`Share of the ${coverage.planCount} student${coverage.planCount === 1 ? "" : "s"} whose current plan is within the configured PPD band`}
      help={PPD_HELP}
    >
      <Meter
        label={coverage.label}
        pct={pct ?? 0}
        tone={tone}
        right={coverage.suppressed ? "fewer than 5 students" : pct == null ? "no band" : `${pct}%`}
        sub={`${coverage.min != null ? `min ${coverage.min} EC · ` : ""}${
          coverage.max != null ? `max ${coverage.max} EC · ` : ""
        }cohort average ${coverage.avgEc ?? "—"} EC · median ${coverage.medianEc ?? "—"} EC${
          coverage.belowMin ? ` · ${coverage.belowMin} student(s) under the minimum` : ""
        }${coverage.aboveMax ? ` · ${coverage.aboveMax} student(s) over the ${coverage.max} EC cap` : ""}`}
      />
    </Section>
  );
}

// ── Cohort progress ────────────────────────────────────────────────────────
export function CohortProgress({ progress }) {
  if (!progress || progress.planCount === 0) return null;
  const peak = Math.max(1, ...progress.buckets.map((b) => b.count ?? 0));
  return (
    <Section
      title="Cohort progress"
      subtitle={`Total planned credits per student (current plan) against the ${progress.target ?? "degree"} EC degree total`}
      help={`Each student's current plan (the one they saved most recently), its total planned credits summed from the catalogue plus any custom courses, shown as a distribution in fixed 20 EC bands plus an overflow band at the top. Bands are fixed rather than derived from the data so the histogram shape stays comparable term over term.

"Complete plans" means a plan that has reached the degree minimum AND has not exceeded the ceiling students are actually allowed to submit — which is the hard cap where this programme sets one, not the softer target shown on the planner. So a plan slightly over the soft target still counts as complete if a student could submit it today. ${ACTIVE_VARIANT_NOTE} ${NO_DATE_CUTOFF_NOTE}

The unit is students: one plan each, so a student's extra drafts never count twice. Bands holding fewer than 5 students show "<5" instead of a number. Credits a student has already completed are not stored on the plan and are not included. Empty and barely-started plans are included and pull the average down, which is why the median is shown next to it: a gap between them means a handful of drafts, not a struggling cohort. Plans clustered low are either early drafts or students who cannot find modules that satisfy a category — the regulation-coverage panel says which.`}
    >
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
          gap: 10,
          marginBottom: 16,
        }}
      >
        <StatTile label="Students" value={progress.planCount} />
        <StatTile
          label="Complete plans"
          value={progress.pctComplete == null ? "—" : `${progress.pctComplete}%`}
          sub={progress.suppressed ? "fewer than 5 students" : `${progress.completePlans} at ${progress.target} EC`}
        />
        <StatTile label="Average" value={progress.avgEc == null ? "—" : `${progress.avgEc} EC`} />
        <StatTile label="Median" value={`${progress.medianEc ?? "—"} EC`} />
      </div>
      <div style={{ display: "flex", alignItems: "flex-end", gap: 8, height: 90 }}>
        {progress.buckets.map((b) => (
          <div
            key={b.label}
            style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}
          >
            <span style={{ fontSize: 11, fontWeight: 700, color: P.ink }}>{b.suppressed ? "<5" : b.count}</span>
            <div
              style={{
                width: "100%",
                height: Math.max(4, Math.round(((b.count ?? 0) / peak) * 58)),
                background: b.hi == null ? P.brandFill : P.cyanMd,
                borderRadius: `${T.rSm} ${T.rSm} 0 0`,
              }}
            />
            <span style={{ fontSize: 10, color: P.slate2, whiteSpace: "nowrap" }}>{b.label}</span>
          </div>
        ))}
      </div>
      <div style={{ fontSize: 11, color: P.slate2, marginTop: 10 }}>
        Credits planned per student, in 20 EC bands. Plans clustered low are either early drafts or students who have
        not yet found modules that satisfy a category — the coverage panel above says which.
      </div>
    </Section>
  );
}
