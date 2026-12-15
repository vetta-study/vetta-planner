// Student-facing guide copy for the TU Delft tenant.
//
// Companion to the TUM section set in StudentGuide.jsx, which renders both:
// same shell, same primitives, different curriculum. TU Delft is a different
// product surface, not a re-labelled TUM — one year of 60 EC across four
// quarters instead of two years of 120 EC across four semesters, and a
// student-chosen track and profile instead of a silent pillar, with PPD/ME
// buckets instead of SPO columns. Branching the TUM copy on _isTUM would have
// produced a sentence-level ternary in almost every paragraph, so the two
// sets are written out separately and share only the primitives.
//
// The same two rules that govern the TUM copy govern this file:
//
//   1. It documents what the app ACTUALLY does, including the rough edges. A
//      guide that describes an idealised tool is worse than none — the student
//      hits the contradiction within a minute and stops trusting it. Keep the
//      copy honest about live behaviour (the Year 2 tab is a fixed picture,
//      the AI's prose is not fact-checked, prerequisites are advisory here
//      too since the 2026-09-18 smoothing pass set prereqsEnforced:false, and
//      export never refuses — it prints a DRAFT banner + Remarks instead),
//      and when a rough edge gets FIXED, fix the sentence here in the same
//      change — stale reassurance is as damaging as a stale warning. This
//      file drifted from that rule once already (206f749/c10efb3 shipped
//      hidePlanB/hidePrereqStrip/hideProfileFilter/prereqsEnforced:false/
//      exportAdvisoryOnly without a matching copy update) — don't repeat it.
//   2. The pill legend and every EC bound are DERIVED, never transcribed. The
//      pills call the same pillBg()/pillLabel() the cards call; the totals and
//      the PPD range are read off the hydrated tenant rulesConfig the
//      validator itself reads; the per-quarter band comes from bandFor(), the
//      function that colours the quarter headers. Re-tag a course or change a
//      bound in tenant config and this page follows.

import { CONTACT_EMAIL } from "../../lib/contact.js";
import { pillBg, pillLabel, pillVariant } from "../../lib/courseHelpers.js";
import { t } from "../../lib/i18n.js";
import { _aiInBrowse, _hydratedRulesConfig, bandFor } from "../../lib/tenantFlags.js";
import { P } from "../../lib/theme.js";
import { Bullets, H, LegendRow, Li, Para, RuleRow, Step, UI } from "./guidePrimitives.jsx";

// ── derived numbers ──────────────────────────────────────────────────────────
// Every figure the copy quotes comes through here, so a tenant-config change
// (or a second Dutch tenant reusing this section set) cannot leave the guide
// quoting a bound the validator no longer enforces.

function rules() {
  const rc = _hydratedRulesConfig || {};
  // Same fallbacks runValidation itself destructures with, so the
  // pre-hydration render (which the catalogueLoading gate means nobody ever
  // sees) still agrees with the validator rather than showing blanks.
  const band = bandFor(0, rc, 4);
  return {
    minTotal: rc.minTotalEC ?? 60,
    maxTotal: rc.maxTotalEC ?? 65,
    ppdMin: rc.ppdMin ?? 4,
    ppdMax: rc.ppdMax ?? 12,
    qLo: band.okLo,
    qHi: band.okHi,
  };
}

// Minimal course-shaped objects fed through the real card helpers, so the
// legend can never disagree with what a card renders. The (inPlan, compulsory)
// pair matters: pillLabel only says "core"/"profile" for a course that is in
// the plan AND compulsory for the chosen track+profile, which is exactly the
// state in which a student sees those two pills.
const PILL_SPECIMENS = [
  {
    key: "core",
    course: { type: "core" },
    inPlan: true,
    compulsory: true,
    blurb: "Compulsory for your track — added automatically.",
  },
  {
    key: "profile",
    course: { type: "profile" },
    inPlan: true,
    compulsory: true,
    blurb: "Compulsory for your profile — also automatic.",
  },
  {
    key: "elective",
    course: { type: "elective" },
    inPlan: false,
    compulsory: false,
    blurb: "Chosen by you, from Browse Electives.",
  },
  {
    key: "ppd",
    course: { category: "ppd" },
    inPlan: false,
    compulsory: false,
    blurb: "Personal Professional Development — a set amount required, see Plan requirements.",
  },
  {
    key: "me",
    course: { category: "me" },
    inPlan: false,
    compulsory: false,
    blurb: "MSc Mechanical Engineering course — addable as an elective.",
  },
];

function pillRows() {
  return PILL_SPECIMENS.map((s) => ({
    key: s.key,
    label: pillLabel(s.course, s.inPlan, s.compulsory),
    color: pillBg(s.course, s.inPlan, s.compulsory),
    variant: pillVariant(s.course, s.inPlan, s.compulsory),
    blurb: s.blurb,
  }));
}

// ── sections ─────────────────────────────────────────────────────────────────

function SectionStart() {
  return (
    <>
      <H first>{t("What this tool does")}</H>
      <Bullets>
        <Li>{t("Builds the first year of your MSc Aerospace Engineering: courses across four quarters.")}</Li>
        <Li>{t("Year 2, thesis plus the 15 EC block before it, is fixed. Nothing to plan there.")}</Li>
        <Li>{t("Autosaves. Close the tab any time, pick up where you left off.")}</Li>
        <Li>
          {t(
            "This planner is not a TU Delft system of record. Confirm courses, credits and registration in the official study guide and with your track coordinator before you act."
          )}
        </Li>
      </Bullets>
      <H>{t("Three steps to a plan")}</H>
      <Step n="1" title={t("Select your Track: Step 1 of 3")}>
        {t(
          "Five tracks, two or three profiles each. Pick the track, then the profile. Continue appears once both are set. This decides your compulsory courses."
        )}
      </Step>
      <Step n="2" title={t("About You: Step 2 of 3")}>
        {t(
          "Pick a career ambition, describe skills and interests (both optional). A sentence or two sharpens AI suggestions."
        )}{" "}
        <UI>{t("Continue")}</UI>
        {_aiInBrowse ? (
          <>
            {t(" goes to the planner. Ask the AI any time from Browse Electives via ")}
            <span aria-hidden="true">✦</span> <UI color={P.text2}>{t("Suggest for me")}</UI>
            {t(".")}
          </>
        ) : (
          t(" goes to the planner.")
        )}
      </Step>
      <Step n="3" title={t("The planner")}>
        {t(
          "Four quarters, side by side. Compulsory courses already placed. Add electives, move courses, work the panel to green."
        )}
      </Step>
    </>
  );
}

function SectionPlanner() {
  const rows = pillRows();
  return (
    <>
      <H first>{t("Finding courses")}</H>
      <Bullets>
        <Li>
          <UI>{t("Browse Electives")}</UI>{" "}
          {t(
            "= the catalogue. Search names, codes, tags and descriptions. Typos are fine. Add places the course in the quarter shown on the card; tap another quarter chip to change it."
          )}
        </Li>
        <Li>
          <UI color={P.ppd}>{t("PPD only")}</UI> {t("/")} <UI color={P.me}>{t("ME only")}</UI>{" "}
          {t("narrow to those groups (and cancel out).")} <UI>{t("Filters")}</UI>{" "}
          {t("adds quarter, credits, assessment type.")}
        </Li>
      </Bullets>
      <H>{t("What the pills mean")}</H>
      <Para>
        {t(
          "Every course carries one pill: how it got into your plan, or which special group it belongs to. Core, profile and elective share one colour and differ by weight: filled = core, outlined = profile, plain tint = elective. PPD and ME keep their own colour because they're counted against a rule, not just how the course arrived."
        )}
      </Para>
      <div>
        {rows.map((row) => (
          <LegendRow key={row.key} color={row.color} variant={row.variant} label={row.label}>
            {t(row.blurb)}
          </LegendRow>
        ))}
      </div>
      <H>{t("Other markers")}</H>
      <Bullets>
        <Li>
          {t("Red bar/border = missing or late prerequisite (see the ↳ line). At TU Delft: advice only, not a block.")}
        </Li>
        <Li>{t("Amber Reg. required = register yourself, in the Group section on Brightspace.")}</Li>
      </Bullets>
    </>
  );
}

// Same rewrite as the TUM SectionAI: the flag-off branch described the
// accordion f3b3271 deleted, and with aiInBrowse off there is no Plan A AI
// surface left to describe.
function SectionAI() {
  if (!_aiInBrowse) {
    return (
      <>
        <H first>{t("What the AI actually does")}</H>
        <Para>{t("AI suggestions are switched off for your programme.")}</Para>
      </>
    );
  }
  return (
    <>
      <H first>{t("What the AI actually does")}</H>
      <Bullets>
        <Li>
          {t(
            "Recommends courses. It never changes your plan by itself. Nothing moves until you click to add or remove."
          )}
        </Li>
        <Li>
          <span aria-hidden="true">✦</span> <UI>{t("Suggest for me")}</UI>{" "}
          {t(
            "sits next to the search box in Browse Electives. Type first to steer it, or leave it empty for general suggestions."
          )}
        </Li>
      </Bullets>
      <H>{t("The controls")}</H>
      <Bullets>
        <Li>
          {t('Suggestions land as normal cards under "AI suggestions for you":')} <UI color={P.navy}>{t("+ Add")}</UI>{" "}
          {t("accepts, ✕ Not interested dismisses.")}
        </Li>
        <Li>
          {t("Quota,")} <UI color={P.navy}>{t("Undo last AI change")}</UI>{" "}
          {t("and any error sit in one header row above the cards. Type again and press ✦ to refine.")}
        </Li>
        <Li>
          {/* No colour override: the button is no longer red (DESIGN.md → Buttons). */}
          <UI>{t("Ask AI to fix this")}</UI> {t(": on a failing row, sends the exact numbers.")}
        </Li>
      </Bullets>
    </>
  );
}

function SectionRules() {
  const r = rules();
  return (
    <>
      <H first>{t("What your plan is checked against")}</H>
      <Para>
        <UI color={P.navy}>{t("Plan requirements")}</UI>{" "}
        {t(
          "panel updates live. Red rows flag real gaps, but export never refuses: an incomplete plan still prints, with a DRAFT banner and a Remarks page listing what's outstanding."
        )}
      </Para>
      <div style={{ margin: "0 0 16px" }}>
        <RuleRow blocking>
          {t("Between {min} and {max} EC in the year. Below {min} or above {max} is an error.", {
            min: r.minTotal,
            max: r.maxTotal,
          })}
        </RuleRow>
        <RuleRow blocking>
          {t("Between {min} and {max} EC of PPD courses. Too few or too many is an error.", {
            min: r.ppdMin,
            max: r.ppdMax,
          })}
        </RuleRow>
        <RuleRow>
          {t(
            "Prerequisites are advisory and never block. A missing or out-of-order one is flagged, not held against you."
          )}
        </RuleRow>
        <RuleRow>
          {t("Between {lo} and {hi} EC per quarter. Outside that band: a warning, not a block.", {
            lo: r.qLo,
            hi: r.qHi,
          })}
        </RuleRow>
        <RuleRow>{t("A compulsory course you removed, listed by its code.")}</RuleRow>
      </div>
    </>
  );
}

function SectionFinish() {
  return (
    <>
      <H first>{t("Exporting your plan")}</H>
      <Para>
        <UI>{t("Export Plan (PDF)")}</UI>{" "}
        {t(
          "opens the browser print dialog → Save as PDF. Lists course names, credits, totals and your PPD figure per quarter. No course codes, pills or requirements panel. Keep the planner open for coordinator discussions."
        )}
      </Para>
      <Para>{t("Export becomes available once your plan is saved to your account.")}</Para>
      <H>{t("Starting again")}</H>
      <Bullets>
        <Li>
          <UI color={P.navy}>{t("Back")}</UI> {t("(top-left) → the earlier steps, courses kept.")}
        </Li>
        <Li>
          <UI color={P.red}>{t("Start over")}</UI>{" "}
          {t("(home screen) → erases the plan from your account entirely, every device, not just this browser.")}
        </Li>
      </Bullets>
      <H>{t("Something wrong or missing?")}</H>
      <Para>
        {t("Spotted bad data or a confusing rule? Email")}{" "}
        <a
          href={`mailto:${CONTACT_EMAIL}`}
          style={{ color: P.cyanDk, fontWeight: 700, textDecoration: "underline", textUnderlineOffset: 2 }}
        >
          {CONTACT_EMAIL}
        </a>
        .
      </Para>
    </>
  );
}

export const TUDELFT_SECTIONS = [
  { id: "start", label: "Getting started", render: SectionStart },
  { id: "planner", label: "Using the planner", render: SectionPlanner },
  { id: "ai", label: "How the AI works", render: SectionAI },
  { id: "rules", label: "Plan requirements", render: SectionRules },
  { id: "finish", label: "Export & finish", render: SectionFinish },
];
