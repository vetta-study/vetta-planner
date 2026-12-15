import { useContext, useEffect, useRef, useState } from "react";
import { isPickOne, pillBg, pillLabel, pillVariant, TUM_CATEGORY_LABELS } from "../../lib/courseHelpers.js";
import { isDiscontinued, mergedParts } from "../../lib/courseLifecycle.js";
import { t } from "../../lib/i18n.js";
import { allowedPeriods, effectiveSpan, lastAllowedPeriod } from "../../lib/planStructure.js";
import {
  _isCorporate,
  _isTUM,
  _themeVariant,
  isYearLayout,
  periodLabelFor,
  periodRangeLabel,
  periodUnit,
} from "../../lib/tenantFlags.js";
import { bd, hd, P, T } from "../../lib/theme.js";
import { trackEvent } from "../../lib/track.js";
import { PrereqIssues } from "../PrereqIssues.jsx";
import { TimetableClashContext } from "../timetable/clashContext.js";
import { Btn } from "../ui/Btn.jsx";
import { Pill } from "../ui/Pill.jsx";
import { DetailsBox } from "./DetailsBox.jsx";
import { PrereqTree } from "./PrereqTree.jsx";

// ── QPick ─────────────────────────────────────────────────────────────────────
// `props.quarters` is the caller-computed set of legal move targets — at n===4
// (every tenant today) that's still just `course.quarters` verbatim; beyond
// n===4 (multi-semester plans) the caller passes `allowedPeriods(course, n)`
// instead, which is why the label lookup below has to go through
// `labelForPeriod(q, n)` rather than the fixed-length `qN[]` array. `props.n`
// (periodCount) defaults to 4 so every existing call site — none of which
// pass it — is byte-identical to before.
var QPick = (props) => {
  var n = props.n || 4;
  var movable = props.quarters.filter((q) => q !== props.selected);
  if (movable.length === 0) return null;
  // DESIGN.md a11y acceptance criteria: move chips need >=44px touch targets
  // once there can be more than 4 of them (n>4) — the default 22px/30px chip
  // stays exactly as it renders today for every n===4 plan.
  var big = n > 4;
  // Year layout (IDE spec S3.4): a chip has no year tab around it, so "Y2 Q3".
  var labelFor = (q) => (_isTUM || isYearLayout() ? periodLabelFor(q, n) : `Q${q}`);
  return (
    <div
      className="q-pick-row"
      style={{ display: "flex", gap: big ? 6 : 3, marginTop: 6, flexWrap: "wrap", alignItems: "center" }}
    >
      <span style={{ fontSize: 9, fontWeight: 700, color: P.text3, fontFamily: bd, marginRight: 2 }}>
        {t("Move to:")}
      </span>
      {movable.map((q) => (
        <button
          type="button"
          key={q}
          className="q-pick-btn"
          aria-label={t("Move to {quarter}", { quarter: labelFor(q) })}
          onClick={(e) => {
            e.stopPropagation();
            props.onChange(q);
          }}
          style={{
            minWidth: big ? 44 : 30,
            height: big ? 44 : 22,
            borderRadius: T.rSm,
            border: `1.5px solid ${P.border}`,
            background: P.card,
            color: P.text3,
            fontSize: big ? 11 : 9,
            fontWeight: 700,
            cursor: "pointer",
            padding: big ? "0 8px" : "0 4px",
            fontFamily: bd,
          }}
        >
          {labelFor(q)}
        </button>
      ))}
    </div>
  );
};

// ── StatusChip ────────────────────────────────────────────────────────────────
// The non-provenance status badges the card can carry. One component so the
// card face and the Details disclosure render a byte-identical chip: W4 demotes
// a fact by MOVING its chip, never by restyling or dropping it, which is what
// keeps every demoted fact readable to a screen reader once Details is open.
//
// Tones read P lazily (never snapshotted into a module-level const) because
// applyBranding() mutates P after this module loads. The `#FFDA6A` hairline is
// the amber pair this file has always used — also in DetailsBox's Registration
// row — carried over verbatim so demotion stays purely positional.
function chipTone(tone) {
  if (tone === "amber") return { background: P.amberLt, color: P.amberDk, border: "1px solid #FFDA6A" };
  if (tone === "green") return { background: P.greenLt, color: P.green, border: `1px solid ${P.greenBd}` };
  return { background: P.bg, color: P.text2, border: `1px solid ${P.borderLt}` };
}

var StatusChip = (props) => (
  <span
    data-testid={props.testId}
    style={{
      fontSize: 9,
      fontWeight: 700,
      padding: "2px 7px",
      borderRadius: T.rMd,
      fontFamily: bd,
      letterSpacing: 0.5,
      ...chipTone(props.tone),
    }}
  >
    {props.children}
  </span>
);

// ── PlanCard ──────────────────────────────────────────────────────────────────
export var PlanCard = (props) => {
  var entry = props.entry,
    c = entry.course,
    aQ = entry.assignedQ;
  var n = props.periodCount || 4;
  // The student's intake offset (0 = autumn = today's behaviour). The quarter
  // picker below is fed ONLY legal columns, which is what makes an illegal
  // placement impossible to select — there is no "move rejected" path anywhere.
  var offset = props.offset || 0;
  // effectiveSpan reads entry.spanOverride (thesis split) before falling back
  // to course.span — the single accessor every span read site uses, so a
  // split thesis renders as two half-EC occupied semesters everywhere at
  // once (this card, the continuation marker on the other half, validation).
  var span = effectiveSpan(entry);
  // Resolved once: the face chip and DetailsBox both need the count, and this
  // walks the whole catalogue per part.
  var partCount = mergedParts(c, props.catalogue).length;
  var conflict = (props.conflicts || []).find((x) => x.code === c.code);
  // Timetable clash (a warning): shares the red ring and gets its own chip,
  // but never joins `conflict`, which feeds blocking and the submit gate.
  var ttClash = useContext(TimetableClashContext).get(c.code);
  // Cool mist reshapes this card: chip instead of stripe, ring instead of a
  // recoloured hairline (DESIGN.md -> "Module card - three signals").
  var mist = _themeVariant === "mist";
  // FPSO §46: the thesis is not an elective pick — every student writes one.
  // Never removable, so its 30 EC silently and permanently satisfy the
  // "thesis" credit bucket without needing its own categoryMinimums check.
  var thesisLocked = c.category === "thesis";
  // Removal only (IDE spec S6): a thesis added from another programme
  // (compulsory:false) can be removed. thesisLocked keeps its meaning for the
  // split rule, the move picker and the split hint.
  var removeLocked = thesisLocked && entry.compulsory !== false;
  // Thesis split (docs/archive/multi-semester-structure-plan.md §11): only
  // offered on n>4 plans, for tenant-configured splittable course codes.
  // Disabled (with a reason shown) when the would-be second half spills past
  // the plan's own period count.
  var isSplit = (props.splitCourseCodes || []).indexOf(c.code) >= 0;
  var canSplit = n > 4 && (props.splittableCourseCodes || []).indexOf(c.code) >= 0 && !!props.onToggleSplit;
  // A pinned thesis already sits in the last period, so "would the second half
  // overflow" is the wrong question for it — App.jsx's toggleThesisSplit
  // slides it back to n-1 as part of the same toggle. The split is offered
  // only when those final two periods can actually host it: a thesis the
  // catalogue offers in one slot only (quarters [4] at n=8) would otherwise
  // jump silently from Sem 8 back to Sem 4 on toggle. Any other span course is
  // where the student put it, so the original guard still applies.
  var splitWouldOverflow = thesisLocked ? lastAllowedPeriod(c, n, 2, offset) !== n - 1 : aQ + 1 > n;
  // No legal column at all under THIS student's start term — the quarter
  // picker below renders empty, so without this the card looks entirely
  // normal and the student is never told why it cannot be moved anywhere.
  //
  // Only reachable at a non-zero offset: at offset 0 every catalogue slot maps
  // to a column of the same number, so the set is empty only for a course with
  // an explicitly empty `quarters`, which no catalogue has. Guarded on
  // `offset` anyway so an autumn card is byte-identical to today's.
  //
  // Real today for five TU Delft two-quarter courses under a February start
  // (springOffset 2): they are only offered starting in that student's last
  // column, so the second half falls past the end of the plan. Warned, not
  // blocked — the student may still choose to plan one and finish late.
  var noLegalPeriod = offset > 0 && allowedPeriods(c, n, undefined, offset).length === 0;
  var [detailOpen, setDetailOpen] = useState(false);
  var [prereqOpen, setPrereqOpen] = useState(false);
  var [flashed, setFlashed] = useState(false);
  // Red is reserved for genuine conflicts (the ring/chip above) — the
  // delete control is neutral by default (DESIGN.md W3), so its hover state
  // has to be driven from here: Btn.jsx has no :hover CSS hook and doesn't
  // forward onMouseEnter/onMouseLeave to its <button>, so the wrapping span
  // below owns the hover state and Btn just renders whatever style it gets.
  var [removeHover, setRemoveHover] = useState(false);
  var prevQRef = useRef(aQ);
  var cardRef = useRef(null);
  useEffect(() => {
    if (prevQRef.current !== aQ) {
      prevQRef.current = aQ;
      setFlashed(true);
      const t = setTimeout(() => setFlashed(false), 600);
      return () => clearTimeout(t);
    }
  }, [aQ]);
  // Click-to-focus from a prerequisite-conflict banner/checklist elsewhere on
  // the page: scroll the offending card into view and pulse an outline.
  useEffect(() => {
    if (props.focused && cardRef.current) {
      cardRef.current.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [props.focused]);

  // ── W4 · cap the chip row at two ───────────────────────────────────────────
  // (docs/design/friction-reduction-plan-2026-09-22.md). This face used to carry
  // up to SEVEN chips on a 9px-padded card. Hue variety is the dominant term in
  // Rosenholtz's Feature Congestion measure and the categorical-hue ceiling is
  // 6-8 — a budget TUM already spends entirely on course categories — so the
  // face now shows exactly two things: the provenance pill, and the single
  // highest-priority status chip.
  //
  // Priority is strict and the order of this array IS the rule:
  //   Conflict > Time clash > No longer offered > Reg. required > n parts > Passed.
  // Everything below the winner is demoted into the Details disclosure that was
  // already on this card. Demoted means MOVED, not removed: the loser renders
  // the same element inside DetailsBox, so it stays in the accessibility tree
  // one keyboard-reachable button away, and nothing a student needs is deleted.
  //
  // The Conflict chip stays mist-only, as it was: the flat variants say it in
  // the red left stripe AND the red hairline (see the border below), so adding
  // a third flat channel would not add information — while letting "No longer
  // offered" take the chip slot there does. The conflict itself is never
  // demoted in either variant: the red ring, and the PrereqIssues block on the
  // face below, both stay exactly where they were.
  var categoryChip =
    c.category === "mastermodule" ? (
      <Pill key="mastermodule" bg={pillBg(c, true, entry.compulsory)} variant={pillVariant(c, true, entry.compulsory)}>
        {TUM_CATEGORY_LABELS.mastermodule || t("Master Module")}
      </Pill>
    ) : null;
  var statusChips = [
    // Conflict as its own chip, not only as the card's ring — a ring alone is
    // invisible to anyone who cannot separate red from grey, and unreadable on
    // a phone screenshot.
    mist && conflict ? (
      <Pill key="conflict" bg={P.red}>
        {t("Conflict")}
      </Pill>
    ) : null,
    // Timetable clash — BOTH variants, unlike Conflict above: neither flat
    // channel (stripe, hairline) says "clash" on its own, so the chip is the
    // only text cue. Ranked right under Conflict.
    ttClash ? (
      <Pill key="tt-clash" bg={P.red}>
        {t("Time clash")}
      </Pill>
    ) : null,
    // Retired by the university (migration 0039). Amber, not red — the course
    // still counts, so this is a heads-up and not a validation failure.
    isDiscontinued(c) ? (
      <StatusChip key="discontinued" testId="plan-card-discontinued" tone="amber">
        {t("No longer offered")}
      </StatusChip>
    ) : null,
    c.regRequired === true ? (
      <StatusChip key="reg" testId="plan-card-reg" tone="amber">
        {t("Reg. required")}
      </StatusChip>
    ) : null,
    // A merged course is the one card whose title tells the student nothing
    // about its size: AE4ASM010 is 15 EC — a fifth of the degree — in one
    // quarter under one generic name. Neutral, not amber: nothing is wrong
    // here, there is just more inside than the title admits.
    partCount > 0 ? (
      <StatusChip key="parts" testId="plan-card-parts" tone="neutral">
        {t("{n} parts", { n: partCount })}
      </StatusChip>
    ) : null,
    // Imported-progress reader (docs/archive/imported-progress-reader-scope.md
    // §3) — badge only, no EC-math implication: an already-in-plan course
    // already counts via the normal plan path.
    props.completed ? (
      <StatusChip key="passed" testId="plan-card-passed" tone="green">
        {t("Passed")}
      </StatusChip>
    ) : null,
  ].filter(Boolean);
  // The TUM category pill is always demoted: it is a third always-on chip, and
  // the provenance pill beside it already names the same bucket (pillLabel()
  // returns "Column N · …", or literally "Master's modules" on a tenant with no
  // moduleColumns configured).
  var demotedChips = [categoryChip, ...statusChips.slice(1)].filter(Boolean);
  // Real <button>s, one pointer-down each, tab-reachable (WCAG 2.5.7) —
  // drag-and-drop is never the only way to move a course.
  //
  // No move chips on the thesis: it is pinned to the last semester
  // (planStructure.js's lastAllowedPeriod) and follows the structure, so
  // offering "Move to Sem 1" would just be a way to break the rule.
  var movePicker =
    isPickOne(c) && !thesisLocked ? (
      <QPick quarters={allowedPeriods(c, n, undefined, offset)} selected={aQ} n={n} onChange={props.onChangeQ} />
    ) : null;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keyboard Delete handler for card accessibility
    <div
      id={`plan-card-${c.code}`}
      ref={cardRef}
      onKeyDown={(e) => {
        if (!removeLocked && (e.key === "Delete" || e.key === "Backspace") && !e.target.matches("input,textarea")) {
          e.preventDefault();
          props.onRemove();
        }
      }}
      tabIndex={0}
      className="plan-card"
      style={{
        background: flashed ? P.cyanLt : P.card,
        transition: "background 0.4s, outline-color 0.3s",
        // Corporate tenants render flat (box-shadow stripped in tum-theme.css),
        // so the border is the card's only definition — borderLt is too faint
        // to read as a box once the shadow is gone.
        //
        // Cool mist gives the conflict its own channel instead: a 1.5px red
        // ring around the whole card, not a hairline the eye reads as "this
        // card has a slightly different border" (DESIGN.md → three signals).
        border: mist
          ? `${conflict || ttClash ? 1.5 : 1}px solid ${conflict || ttClash ? P.red : P.border}`
          : `1px solid ${conflict || ttClash ? P.redBd : c.category === "custom" ? P.customBd : _isCorporate ? P.border : P.borderLt}`,
        borderRadius: T.rCard,
        padding: mist ? "10px 12px" : "9px 11px",
        marginBottom: 6,
        position: "relative",
        overflow: "hidden",
        outline: props.focused ? `2px solid ${P.cyanMd}` : "2px solid transparent",
        outlineOffset: 2,
      }}
    >
      {/* Category stripe — the flat variants' category signal. Cool mist drops
          it: the chip below already carries the category in the same colour,
          and two channels for one fact is what made the card look busy. */}
      {!mist && (
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            bottom: 0,
            width: _isTUM ? 4 : 3,
            background: conflict ? P.red : props.accent || pillBg(c, true, entry.compulsory),
            borderRadius: `${T.rCard} 0 0 ${T.rCard}`,
          }}
        />
      )}
      <div
        style={{
          marginLeft: mist ? 0 : 6,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: 6,
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          {/* Exactly two children, always: the provenance pill and at most one
              status chip. Every other chip this card can produce is in
              `demotedChips`, rendered inside Details below. */}
          <div
            data-testid="plan-card-chips"
            style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}
          >
            <Pill
              bg={props.accent || pillBg(c, true, entry.compulsory)}
              variant={props.accent ? null : pillVariant(c, true, entry.compulsory)}
            >
              {pillLabel(c, true, entry.compulsory)}
            </Pill>
            {statusChips[0] || null}
          </div>
          <div style={{ fontSize: 13, fontWeight: 600, color: P.ink, marginTop: 4, lineHeight: 1.45, fontFamily: hd }}>
            {c.name}
          </div>
          <div style={{ fontSize: 11, color: P.text2, marginTop: 3, fontFamily: bd }}>
            {/* The period unit is the tenant's own (TUM says "Sem", TU Delft
                "Q"). Hardcoding "Q" made a split TUM thesis read
                "15.0 EC/Q · Q7-Q8" in a UI that calls everything else a
                semester. */}
            <span className="tum-num">
              {span > 1 ? `${(c.ec / span).toFixed(1)} EC/${periodUnit()}` : `${c.ec} EC`}
            </span>
            {span > 1 ? ` · ${periodRangeLabel(aQ, aQ + span - 1)}` : ""}
          </div>
          {conflict && (
            <div style={{ marginTop: 4 }}>
              <PrereqIssues items={[conflict]} catalogue={props.catalogue} variant="compact" />
            </div>
          )}
          {noLegalPeriod && (
            <div
              style={{
                marginTop: 4,
                fontSize: 10,
                fontWeight: 600,
                fontFamily: bd,
                color: P.redDk,
                background: P.redLt,
                border: `1px solid ${P.redBd}`,
                borderRadius: T.rSm,
                padding: "5px 9px",
                lineHeight: 1.5,
              }}
            >
              {t("Not offered in your start term. It would run past the end of your plan.")}
            </div>
          )}
          {/* Action row: Details · Prereqs. Study Guide moved inside Details
              (docs/plans/2026-09-18-tudelft-smoothing.md) — declutters the
              card face; see DetailsBox above. */}
          <div style={{ marginTop: 5, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="card-inline-btn"
              aria-label={t("Toggle course details")}
              // W4 put facts behind this disclosure that used to be on the
              // face, so a screen reader has to be told it IS a disclosure and
              // whether it is open — otherwise "demoted" reads as "gone".
              aria-expanded={detailOpen}
              onClick={() => {
                // Open only — a collapse is not an inspection. See BrowseCard.
                if (!detailOpen) trackEvent("browse_course_inspected", { course_code: c.code, source: "plan" });
                setDetailOpen(!detailOpen);
              }}
              style={{
                background: "none",
                border: "none",
                cursor: "pointer",
                padding: "4px 0",
                display: "inline-flex",
                alignItems: "center",
                gap: 3,
                fontSize: 10,
                fontWeight: 700,
                color: detailOpen ? P.navy : P.text3,
                fontFamily: bd,
              }}
            >
              <svg
                width="10"
                height="10"
                viewBox="0 0 10 10"
                fill="none"
                aria-hidden="true"
                style={{ transition: "transform 0.15s", transform: detailOpen ? "rotate(180deg)" : "rotate(0deg)" }}
              >
                <path
                  d="M2 3.5L5 6.5L8 3.5"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              {t("Details")}
            </button>
            {c.prereqs && c.prereqs.length > 0 && props.catalogue && (
              <button
                type="button"
                className="card-inline-btn"
                aria-label={t("Toggle prerequisite chain")}
                onClick={() => setPrereqOpen(!prereqOpen)}
                style={{
                  background: "none",
                  border: "none",
                  cursor: "pointer",
                  padding: "4px 0",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 3,
                  fontSize: 10,
                  fontWeight: 700,
                  color: prereqOpen ? P.navy : P.text3,
                  fontFamily: bd,
                }}
              >
                <svg
                  width="10"
                  height="10"
                  viewBox="0 0 10 10"
                  fill="none"
                  aria-hidden="true"
                  style={{ transition: "transform 0.15s", transform: prereqOpen ? "rotate(180deg)" : "rotate(0deg)" }}
                >
                  <path
                    d="M2 3.5L5 6.5L8 3.5"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                {t("Prereqs")}
              </button>
            )}
          </div>
          {detailOpen && <DetailsBox course={c} catalogue={props.catalogue} chips={demotedChips} />}
          {prereqOpen && c.prereqs && c.prereqs.length > 0 && props.catalogue && (
            <div style={{ marginTop: 6, background: P.bg, border: `1px solid ${P.borderLt}`, padding: "8px 10px" }}>
              <div
                style={{
                  fontSize: 9,
                  fontWeight: 800,
                  color: P.text3,
                  fontFamily: bd,
                  letterSpacing: 1,
                  textTransform: "uppercase",
                  marginBottom: 4,
                }}
              >
                {t("Prereq chain")}
              </div>
              <PrereqTree prereqs={c.prereqs} catalogue={props.catalogue} />
            </div>
          )}
          {/* "Move to:" stays on the face. W4 demoted it into Details on
              2026-09-22 and that was reverted the same day after a look at a
              real plan: only 1 of 12 planned courses is movable at all (the
              rest are single-period or the pinned thesis), so a student would
              have had to open all twelve disclosures one by one to discover
              which single card offered the control. The density it cost on the
              face is small for exactly the same reason — most cards never
              render it. Chip capping and the demoted chips inside Details
              stay; this one control does not. */}
          {movePicker}
          {canSplit && (
            <div style={{ marginTop: 6, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <button
                type="button"
                disabled={!isSplit && splitWouldOverflow}
                aria-label={
                  isSplit ? t("Unsplit: one semester, full EC") : t("Split across two semesters: half EC each")
                }
                onClick={(e) => {
                  e.stopPropagation();
                  props.onToggleSplit(c.code);
                }}
                style={{
                  minHeight: 28,
                  borderRadius: T.rSm,
                  border: `1.5px solid ${isSplit ? P.navy : P.border}`,
                  background: isSplit ? P.navy : P.card,
                  color: isSplit ? "#fff" : P.text3,
                  fontSize: 10,
                  fontWeight: 700,
                  cursor: !isSplit && splitWouldOverflow ? "not-allowed" : "pointer",
                  opacity: !isSplit && splitWouldOverflow ? 0.5 : 1,
                  padding: "4px 10px",
                  fontFamily: bd,
                }}
              >
                {isSplit ? t("Split across 2 semesters") : t("Split thesis across 2 semesters")}
              </button>
              {!isSplit && splitWouldOverflow && (
                <span style={{ fontSize: 9, color: P.text3, fontFamily: bd, fontStyle: "italic" }}>
                  {thesisLocked
                    ? t("Not offered across the plan's last two semesters")
                    : t("Second half would land past the plan's last semester")}
                </span>
              )}
            </div>
          )}
        </div>
        {!removeLocked && (
          // Reclaim red for conflicts only (DESIGN.md W3): this control used
          // to be `danger`-red on every card, so a 9-course plan showed 9 red
          // marks and red stopped meaning "prerequisite/rule conflict". Now
          // neutral — card surface, hairline border, secondary ink — with the
          // same size/position/aria-label so it stays an obvious button.
          // biome-ignore lint/a11y/noStaticElementInteractions: hover-only wrapper (no role/keyboard semantics of its own) that just repaints the real <button> inside it — Btn.jsx doesn't forward onMouseEnter/onMouseLeave to its <button>
          <span onMouseEnter={() => setRemoveHover(true)} onMouseLeave={() => setRemoveHover(false)}>
            <Btn
              small
              aria-label={t("Remove course")}
              onClick={props.onRemove}
              className="card-remove-btn"
              style={{
                opacity: entry.compulsory ? 0.5 : 1,
                background: removeHover ? T.hoverBg : P.card,
                color: P.textSub,
                border: `1px solid ${P.border}`,
              }}
            >
              x
            </Btn>
          </span>
        )}
      </div>
    </div>
  );
};
