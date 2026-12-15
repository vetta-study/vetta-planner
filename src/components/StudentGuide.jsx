// Student-facing guide. Two tenant section sets share this shell: the TUM copy
// written out below, and the TU Delft copy in guide/tudelftSections.jsx —
// picked by sectionsForTenant() at render time. Replaces RulesModal on both:
// RulesModal is a flat 14-item text wall reachable only from the landing page,
// and for TUM it never mentions the SPO module columns, the column minimums,
// the 60 EC column total, the Sem-2 exam deadline or the six category buckets
// — i.e. every TUM-specific blocking rule is absent from it. A tenant with
// neither section set still gets RulesModal (see App.jsx's guide gating).
//
// Two rules govern the copy in here:
//
//   1. It documents what the app ACTUALLY does, including the rough edges. A
//      guide that describes an idealised tool is worse than none — the student
//      hits the contradiction within a minute and stops trusting it. Keep the
//      copy honest about live behaviour ("Choose Plan B" overwrites Plan A; an
//      empty semester raises no warning; the AI's prose is not fact-checked),
//      and when a rough edge gets FIXED, fix the sentence here in the same
//      change — stale reassurance is as damaging as a stale warning.
//   2. The pill/category/column legend is DERIVED, never transcribed — it calls
//      the same pillBg()/pillLabel() the cards call, over the same hydrated
//      tenant config the validator reads. Re-tag a course or re-label a column
//      in tenant config and this legend follows automatically. Hand-written
//      colour swatches would silently rot.

import { useEffect, useRef, useState } from "react";
import { CONTACT_EMAIL } from "../lib/contact.js";
import { pillBg, pillLabel } from "../lib/courseHelpers.js";
import { markGuideSeen } from "../lib/guideSeen.js";
import { t } from "../lib/i18n.js";
import { ecRangeLabel } from "../lib/planHelpers.js";
import {
  _aiInBrowse,
  _hydratedRulesConfig,
  _isTUM,
  _timetable,
  TUM_CATEGORY_MINIMUMS,
  TUM_MODULE_COLUMNS,
} from "../lib/tenantFlags.js";
import { bd, hd, P, T, Z } from "../lib/theme.js";
import { dvh } from "../lib/viewportUnits.js";
import { Bullets, H, LegendRow, Li, Para, RuleRow, Step, UI } from "./guide/guidePrimitives.jsx";
import { TUDELFT_SECTIONS } from "./guide/tudelftSections.jsx";

// ── derived legend data ──────────────────────────────────────────────────────
// Minimal course-shaped objects fed through the real card helpers, so the
// legend can never disagree with what a card renders.

function columnRows() {
  const columns = _hydratedRulesConfig.moduleColumns || TUM_MODULE_COLUMNS;
  return columns.map((col) => {
    const specimen = { category: "mastermodule", tracks: col.track ? [col.track] : [] };
    return {
      key: col.key,
      label: pillLabel(specimen, false, false),
      color: pillBg(specimen, false, false),
      bound: ecRangeLabel(col.min, col.max),
    };
  });
}

function categoryRows() {
  const mins = _hydratedRulesConfig.categoryMinimums || TUM_CATEGORY_MINIMUMS;
  return mins.map((cat) => {
    const specimen = { category: cat.category };
    return {
      key: cat.category,
      // pillLabel() resolves a mastermodule to its COLUMN pill, which is not
      // what this row is about — the category pill is the label the validator
      // and the checklist both use, so read it straight off the rule.
      label: cat.label,
      color: pillBg(specimen, false, false),
      bound: ecRangeLabel(cat.min, cat.max),
    };
  });
}

// ── sections ─────────────────────────────────────────────────────────────────

function SectionStart() {
  return (
    <>
      <H first>{t("What this tool does")}</H>
      <Bullets>
        <Li>{t("Two-year MSc Aerospace Engineering plan: 120 EC across four semesters.")}</Li>
        <Li>{t("Your Thesis (30 EC) is already in Sem 4. You choose the remaining 90 EC.")}</Li>
        <Li>{t("Autosaves. Close the tab any time, pick up where you left off.")}</Li>
        <Li>
          {t(
            "This planner is a pilot, not a TUM system of record. Confirm modules, credits and registration in TUMonline before you act."
          )}
        </Li>
      </Bullets>
      <H>{t("Three steps to a plan")}</H>
      <Step n="1" title={t("About You: Step 1 of 3")}>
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
      <Step n="2" title={t("Select your Master's Modules: Step 2 of 3")}>
        {t(
          "60 EC across seven SPO columns. Pick until each column meets its minimum. Continue unlocks once all are satisfied. No search or descriptions here; swap freely later on the planner."
        )}
      </Step>
      <Step n="3" title={t("The planner")}>
        {t(
          "All four semesters, two at a time (Year 1 / Year 2 tabs). Add the rest, move courses, work the panel to green."
        )}
      </Step>
    </>
  );
}

function SectionPlanner() {
  const cats = categoryRows();
  const cols = columnRows();
  return (
    <>
      <H first>{t("Finding courses")}</H>
      <Bullets>
        <Li>
          <UI>{t("Browse Electives")}</UI>{" "}
          {t(
            "= the catalogue. Search names, codes, tags and descriptions. Typos are fine. Add places the course in the semester shown on the card; tap another semester chip to change it."
          )}
        </Li>
        <Li>
          <UI>{t("Filters")}</UI> {t("adds semester, category, column, credits, assessment type.")}
        </Li>
      </Bullets>
      <H>{t("What the pills mean")}</H>
      <Para>{t("Category pill, plus a column pill for master's modules. Colour = the card's left-edge bar.")}</Para>
      <H>{t("Credit categories (all required)")}</H>
      <div>
        {cats.map((c) => (
          <LegendRow key={c.key} color={c.color} label={c.label} bound={c.bound}>
            {CATEGORY_BLURB[c.key] ? t(CATEGORY_BLURB[c.key]) : t("Counts towards this credit bucket.")}
          </LegendRow>
        ))}
      </div>
      <H>{t("The seven master's-module columns")}</H>
      <Para>{t("SPO Appendix 1: 60 EC across these columns. Pillars have a minimum; the last two are capped.")}</Para>
      {/* No per-row blurb for columns 1–5: the label already names the subject
          and the EC cell already carries the bound, so a repeated "master's
          modules tagged to this column" on all seven rows is pure noise. Only
          the two columns that behave differently get a note. */}
      <div>
        {cols.map((c) => (
          <LegendRow key={c.key} color={c.color} label={c.label} bound={c.bound}>
            {COLUMN_BLURB[c.key] ? t(COLUMN_BLURB[c.key]) : null}
          </LegendRow>
        ))}
      </div>
      <H>{t("Other markers")}</H>
      <Bullets>
        <Li>
          {t("Red bar/border = missing or late prerequisite (see the ↳ line). At TUM: advice only, never a block.")}
        </Li>
      </Bullets>
    </>
  );
}

// Only the two columns whose behaviour is not obvious from the label. Keyed by
// the column key in tenant config; every other column renders no blurb.
const COLUMN_BLURB = {
  STUDSPEZ: "Broad, own-programme selection. No minimum, but capped.",
  FLEX: "Catch-all — untagged modules, over half of them.",
};

// Plain-language note per credit bucket, keyed by the category key in tenant
// config. Unknown keys fall back to a generic line, so a tenant adding a
// category never renders a blank cell.
const CATEGORY_BLURB = {
  mastermodule: "Across the seven columns below.",
  ergaenzungen: "Outside your core specialisation.",
  hochschulpraktika: "Lab and practical courses.",
  forschungspraxis: "Exactly one: term, team or practical-research project. Two is an error.",
  schluesselkompetenzen: "Soft-skill courses.",
  thesis: "Sem 4, fixed, not removable.",
};

// The flag-off branch used to describe the "AI Recommendations" accordion,
// deleted in f3b3271 (2026-09-22). With aiInBrowse off there is no Plan A AI
// surface left at all, so the guide says that rather than name a panel that
// is not there. guide/guideLabels.test.js fails if a cited label disappears.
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
        <Li>{t("Recommends courses. It never changes your plan by itself. Nothing moves until you click.")}</Li>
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
          <UI>{t("Ask AI to fix this")}</UI> {t(": on a failing row, sends the exact numbers. Not offered on Step 2.")}
        </Li>
      </Bullets>
    </>
  );
}

// Only listed when featureFlags.timetable is on (sectionsForTenant). The
// "Plan | Timetable" switch itself also needs published times
// (useTimetable's `available`), hence "once times are published". Card and
// checklist cues stay empty until the anchor column is picked, because the
// clash model is only built once there is an anchor.
function SectionTimetable() {
  return (
    <>
      <H first>{t("Opening the timetable")}</H>
      <Bullets>
        <Li>
          <UI>{t("Plan")}</UI> | <UI>{t("Timetable")}</UI>{" "}
          {t(
            "switch above your semesters, once times are published. The timetable shows the courses already in your plan; add or move courses in Plan."
          )}
        </Li>
        <Li>
          {t("First visit: pick which column of your plan is the current term. Every other term follows from it.")}{" "}
          <UI>{t("Change")}</UI> {t("resets it later.")}
        </Li>
      </Bullets>
      <H>{t("Reading the week")}</H>
      <Bullets>
        <Li>
          {t("One chip per term at the top. One block per lecture, tutorial or lab. On a phone: one day at a time.")}
        </Li>
        <Li>{t("Tap a block for its weeks, room and exams. Your exams are listed below the week.")}</Li>
        <Li>
          <UI>{t("Choose group")}</UI>{" "}
          {t(
            "= the course runs several groups. Tap the block and pick one. Until you do, it is not checked for clashes."
          )}
        </Li>
      </Bullets>
      <H>{t("Time clashes")}</H>
      <Bullets>
        <Li>
          <UI color={P.red}>{t("⚠ Time clash")}</UI>{" "}
          {t("= two of your courses meet at the same time in the same week, or two exams overlap.")}
        </Li>
        <Li>
          {t("Shown as a red ring on the block, a red Time clash chip on the course card in Plan, and an amber row in")}{" "}
          <UI color={P.navy}>{t("Plan requirements")}</UI>
          {t(". The card and panel cues appear once you have opened the timetable and picked your term column.")}
        </Li>
        <Li>{t("A warning only. It never blocks your plan.")}</Li>
      </Bullets>
      <H>{t("Fixing a clash")}</H>
      <Bullets>
        <Li>{t("Several groups? Tap the block and choose another group.")}</Li>
        <Li>
          {t("Otherwise move one of the two courses to another semester in Plan, or swap it for another course.")}
        </Li>
        <Li>{t("Times come from published course pages. Confirm them in TUMonline before you register.")}</Li>
      </Bullets>
      <H>{t("Adding it to your calendar")}</H>
      <Para>
        <UI>{t("Add to calendar")}</UI> → <UI>{t("Download .ics")}</UI>{" "}
        {t(
          "= one file with every term of your plan. iPhone: open it and tap Add All. Google Calendar: Settings → Import & export → Import."
        )}
      </Para>
      <Para>{t("It is a snapshot. Download again after you change your plan.")}</Para>
    </>
  );
}

function SectionRules() {
  return (
    <>
      <H first>{t("What your plan is checked against")}</H>
      <Para>
        <UI color={P.navy}>{t("Plan requirements")}</UI>{" "}
        {t("panel updates live. Red = must fix. Amber = advice, won't block.")}
      </Para>
      <div style={{ margin: "0 0 16px" }}>
        <RuleRow blocking>{t("120 EC total. Below 120 = error. 121–124 = warning. Above 124 = error again.")}</RuleRow>
        <RuleRow blocking>
          {t(
            "All six credit categories must hit their minimum. Research practice and thesis must hit their exact figure, not exceed it."
          )}
        </RuleRow>
        <RuleRow blocking>
          {t("All seven module columns: meet minimum, stay under cap, total at least 60 EC combined.")}
        </RuleRow>
        <RuleRow blocking>
          {t(
            "At least one module from columns 1 to 6 in Sem 1 or 2. The examination regulations require one such exam by end of Sem 2."
          )}
        </RuleRow>
        <RuleRow>{t("25 to 35 EC per semester. Outside that band: a warning, not a block.")}</RuleRow>
        <RuleRow>{t("Prerequisites are advisory at TUM and never block. Discuss with your coordinator.")}</RuleRow>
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
          "→ browser print dialog → Save as PDF. Names, credits, totals per semester. No codes, pills or panel. Keep the planner open for advisor discussions."
        )}
      </Para>
      <H>{t("Comparing two plans")}</H>
      <Para>
        <UI color={P.planB}>{t("Build Plan B")}</UI> {t(": a second, editable draft with its own AI panel.")}
      </Para>
      <Para>
        <UI color={P.red}>{t("Choose Plan B")}</UI> {t("overwrites Plan A with Plan B and then deletes Plan B.")}{" "}
        <UI color={P.red}>{t("Choose Plan A")}</UI>{" "}
        {t("deletes Plan B. Neither undoes, and Plan B can't be exported, so export what you want to keep first.")}
      </Para>
      <H>{t("Starting again")}</H>
      <Bullets>
        <Li>
          <UI color={P.navy}>{t("Back")}</UI> {t("(top-left) → About You, courses kept.")}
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

const TUM_SECTIONS = [
  { id: "start", label: "Getting started", render: SectionStart },
  { id: "planner", label: "Using the planner", render: SectionPlanner },
  // `when` is read at render time: _timetable is a live binding.
  { id: "timetable", label: "Timetable & clashes", render: SectionTimetable, when: () => _timetable },
  { id: "ai", label: "How the AI works", render: SectionAI },
  { id: "rules", label: "Plan requirements", render: SectionRules },
  { id: "finish", label: "Export & finish", render: SectionFinish },
];

// Which curriculum the student is looking at. Deliberately a function, not a
// module-scope const: `_isTUM` is a live binding that hydrateTenantConfig
// reassigns once /api/tenants resolves, so a const evaluated at import time
// would freeze the URL-slug guess and could render the wrong curriculum's
// guide. An `active` id missing from the new set falls back to the first
// section at render. A section with `when` is listed only while it is true.
function sectionsForTenant() {
  return (_isTUM ? TUM_SECTIONS : TUDELFT_SECTIONS).filter((s) => !s.when || s.when());
}

// The scrollable content pane holds no focusable descendant, so without an
// explicit tab stop a keyboard user in Safari cannot scroll the longer
// sections at all. WAI-ARIA APG calls for exactly this on a scrollable region;
// (biome flags tabIndex on non-interactive elements; that rule is a false
// positive for a scroll container, which is why this is a named const.)
const SCROLL_PANE_FOCUSABLE = { tabIndex: 0 };

// Same false positive, same workaround: tabIndex -1 on the dialog shell is the
// standard modal idiom (it is a click target for focus, never a tab stop).
const SHELL_FOCUSABLE = { tabIndex: -1 };

export var StudentGuide = (props) => {
  const sections = sectionsForTenant();
  const [active, setActive] = useState(sections[0].id);
  const shellRef = useRef(null);
  const pressedBackdrop = useRef(true);
  const closeRef = useRef(null);
  const open = props.open;

  // Focus management. This modal AUTO-OPENS on a student's first arrival at the
  // planner, so it is the one overlay in the app that appears without the user
  // asking — which makes the usual "aria-modal is good enough" shortcut wrong:
  // with focus still on <body>, a screen reader announces nothing and keeps
  // reading the planner behind the scrim, and a keyboard user tabs into
  // controls hidden underneath it (aria-modal does not remove background
  // elements from the tab order). Move focus in on open, put it back on close.
  // Pattern follows ComparePlans.jsx, which focuses its close button on mount.
  // The one-time flag is burned HERE, on the guide actually mounting — not in
  // App.jsx's openGuide(). The auto-open effect runs above App's
  // catalogueLoading / catalogueError / "no track selected" early returns, none
  // of which render this component, and `step` is persisted — so every existing
  // TUM student's first render after this ships is step 3 with the catalogue
  // still in flight. Marking on the open *request* burned their only auto-open
  // behind a "Loading programme…" screen; marking on mount means a slow, failed
  // or guarded render just defers it to the next visit.
  useEffect(() => {
    if (!open) return undefined;
    markGuideSeen();
    const previouslyFocused = typeof document !== "undefined" ? document.activeElement : null;
    closeRef.current?.focus();
    return () => {
      if (previouslyFocused && typeof previouslyFocused.focus === "function") previouslyFocused.focus();
    };
  }, [open]);

  // Minimal Tab trap. Without it, Tab walks straight out of an auto-opened
  // dialog into the planner underneath, where the focus ring is invisible
  // beneath a 55%-opacity backdrop.
  function trapTab(e) {
    const root = shellRef.current;
    if (!root) return;
    const focusable = root.querySelectorAll(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  if (!open) return null;
  const current = sections.find((s) => s.id === active) || sections[0];
  const Body = current.render;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: modal backdrop — close on outside click, same idiom as RulesModal
    <div
      role="presentation"
      // A click event is dispatched at the common ancestor of mousedown and
      // mouseup, so selecting a sentence in the content pane and releasing past
      // the 900px shell edge produces a click whose target is this backdrop —
      // the shell's stopPropagation is not in that path. Closing there discards
      // the student's selection mid-copy. Only close when the press STARTED on
      // the backdrop. Defaults to true so a bare click (no preceding mousedown)
      // still closes.
      onMouseDown={(e) => {
        pressedBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={() => {
        if (pressedBackdrop.current) props.onClose();
      }}
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: "rgba(12,35,64,0.55)",
        zIndex: Z.modal,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="guide-title"
        ref={shellRef}
        // Focusable so a click on the shell's own non-focusable chrome (the
        // title, the subtitle, the rule, the header/rail padding) lands on an
        // ancestor that CAN hold focus. Without it the browser clears focus to
        // <body>, the onKeyDown below stops firing, and Tab walks straight out
        // into the planner — the exact escape trapTab exists to prevent.
        {...SHELL_FOCUSABLE}
        onClick={(e) => {
          e.stopPropagation();
        }}
        // Escape and Tab are handled HERE, not left to App.jsx's window-level
        // key handler. React 18 delegates events to the root container, so a
        // blanket e.stopPropagation() on this dialog (the idiom RulesModal
        // uses) also stops the native event and the window listener never
        // fires — which silently broke the very Escape the guide's own
        // Keyboard section documents, as soon as focus was inside the dialog
        // (i.e. after the first click on a section-rail button).
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            props.onClose();
            return;
          }
          if (e.key === "Tab") trapTab(e);
        }}
        className="guide-shell"
        style={{
          background: P.card,
          border: `1px solid ${P.border}`,
          borderRadius: T.rCard,
          width: "100%",
          maxWidth: 900,
          maxHeight: dvh(86),
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          position: "relative",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 16,
            padding: "20px 24px 16px",
            borderBottom: `1px solid ${P.border}`,
            flexShrink: 0,
          }}
        >
          <div>
            <div style={{ width: 32, height: 3, background: P.cyan, marginBottom: 12 }} />
            <h2
              id="guide-title"
              style={{ fontSize: 20, fontWeight: 700, color: P.navy, fontFamily: hd, margin: 0, letterSpacing: -0.3 }}
            >
              {t("How to use the study planner")}
            </h2>
            <p style={{ fontSize: 12.5, color: P.text2, fontFamily: bd, margin: "6px 0 0" }}>
              {t("The essentials in about five minutes. Reopen it any time from the Guide button on the planner.")}
            </p>
          </div>
          <button
            type="button"
            onClick={props.onClose}
            ref={closeRef}
            aria-label={t("Close guide")}
            className="tap-44"
            style={{
              flexShrink: 0,
              background: "none",
              border: `1px solid ${P.border}`,
              borderRadius: T.rSm,
              width: 30,
              height: 30,
              fontSize: 15,
              lineHeight: 1,
              cursor: "pointer",
              color: P.text2,
              fontFamily: bd,
              fontWeight: 700,
            }}
          >
            ×
          </button>
        </div>

        <div className="guide-body" style={{ display: "flex", minHeight: 0, flex: 1 }}>
          <nav
            className="guide-rail"
            aria-label={t("Guide sections")}
            style={{
              flex: "0 0 208px",
              borderRight: `1px solid ${P.border}`,
              background: P.bg,
              padding: "12px 0",
              overflowY: "auto",
            }}
          >
            {sections.map((s, i) => {
              const on = s.id === active;
              return (
                <button
                  key={s.id}
                  type="button"
                  id={`guide-tab-${s.id}`}
                  aria-current={on ? "true" : undefined}
                  onClick={() => setActive(s.id)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    width: "100%",
                    textAlign: "left",
                    padding: "10px 20px",
                    border: "none",
                    borderLeft: `3px solid ${on ? P.cyan : "transparent"}`,
                    background: on ? P.card : "transparent",
                    color: on ? P.navy : P.text2,
                    fontSize: 13,
                    fontWeight: on ? 700 : 500,
                    fontFamily: bd,
                    cursor: "pointer",
                  }}
                >
                  <span className="tum-num" style={{ fontSize: 11, color: on ? P.cyan : P.text3, fontWeight: 700 }}>
                    {i + 1}
                  </span>
                  {t(s.label)}
                </button>
              );
            })}
          </nav>

          {/* tabIndex 0: the pane scrolls but holds no focusable descendant, so
              without it a keyboard user in Safari can never scroll the longer
              sections. role/aria-labelledby pair it to the active rail button. */}
          <section
            className="guide-content"
            {...SCROLL_PANE_FOCUSABLE}
            aria-labelledby={`guide-tab-${current.id}`}
            style={{ flex: 1, overflowY: "auto", padding: "22px 28px 28px", minWidth: 0 }}
          >
            <Body />
          </section>
        </div>
      </div>
    </div>
  );
};
