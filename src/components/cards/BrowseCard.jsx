import { useEffect, useRef, useState } from "react";
import { categoryLabel, pillBg, pillLabel, pillVariant } from "../../lib/courseHelpers.js";
import { t } from "../../lib/i18n.js";
import { allowedPeriods, periodForSlot } from "../../lib/planStructure.js";
import { _isCorporate, _isTUM, isYearLayout, labelForPeriod, periodDisplayLabel } from "../../lib/tenantFlags.js";
import { bd, hd, P, T } from "../../lib/theme.js";
import { trackEvent } from "../../lib/track.js";
import { FitDetails, FitLine } from "../browse/FitLine.jsx";
import { Btn } from "../ui/Btn.jsx";
import { Pill } from "../ui/Pill.jsx";
import { DetailsBox } from "./DetailsBox.jsx";
import { PrereqTree } from "./PrereqTree.jsx";

// ── periodLabel ───────────────────────────────────────────────────────────────
// TUM doesn't call its periods "Q1..Q4" (see labelForPeriod in tenantFlags.js —
// e.g. "WS (Sem 5)"); every other tenant just wants "Q{n}". Lifted out of
// QuarterChips's own `chipLabel` so the post-add confirmation below (W2) reuses
// the exact same mapping instead of a second copy that could drift from it.
// Exported for the Browse reason shelves' "Fits {semester} with room".
export function periodLabel(q, periodCount, offset) {
  return _isTUM ? labelForPeriod(q, periodCount, offset) : `Q${q}`;
}

// ── QuarterChips ──────────────────────────────────────────────────────────────
// Shows which semester a course will actually land in when added, and lets the
// student change it before adding — shared by the Browse-electives list (target
// = the semester filter) and AI suggestion cards (target = the AI's intended
// placement, see usePlanAI.js's aiTargetQ). Single-quarter/span courses have no
// placement choice to make, so they keep a plain static label. Sizing/style
// mirrors PlanCard.jsx's QPick "Move to:" chips for visual consistency; the
// highlighted (target) chip is a flat filled color, never a box-shadow — TUM's
// Corporate Design (DESIGN.md) is shadow-free.
function QuarterChips({ course, targetQ, onPickQ, periodCount = 4, offset = 0 }) {
  var reduceMotion = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  // `course.quarters` are CALENDAR slots; a chip is one of the STUDENT's own
  // columns, and `targetQ` (the Browse semester filter) is read as a column by
  // mkPlanEntry. The two coincide only at offset 0 — so under an intake the
  // chips were labelled in one numbering and clicked through in the other, and
  // a student filtering "Q1" got September courses added to column 3.
  //
  // Guarded on `offset`: at offset 0 the mapping is the identity, while
  // allowedPeriods would additionally start honouring span and n > 4, changing
  // what today's autumn students see.
  var columns = offset ? allowedPeriods(course, periodCount, undefined, offset) : course.quarters;
  var chipLabel = (q) => periodLabel(q, periodCount, offset);
  var first = columns[0] ?? course.quarters[0];
  var only = columns[0] ?? (offset ? periodForSlot(course.quarters[0], periodCount, offset) : course.quarters[0]);
  if (course.span > 1) {
    return <span className="tum-num">{`Q${first}-Q${first + course.span - 1}`}</span>;
  }
  if (columns.length <= 1) {
    return <span className="tum-num">{only == null ? "" : chipLabel(only)}</span>;
  }
  var resolvedTarget = targetQ && columns.indexOf(targetQ) >= 0 ? targetQ : columns[0];
  return (
    <span style={{ display: "inline-flex", gap: 3, verticalAlign: "middle" }}>
      {columns.map((q) => {
        var isTarget = q === resolvedTarget;
        var label = chipLabel(q);
        return (
          <button
            type="button"
            key={q}
            className="bc-q-chip"
            aria-pressed={isTarget}
            aria-label={t("Will be added to {quarter}", { quarter: label })}
            onClick={(e) => {
              e.stopPropagation();
              onPickQ?.(q);
            }}
            style={{
              minWidth: 30,
              height: 22,
              borderRadius: T.rSm,
              border: `1.5px solid ${isTarget ? P.cyan : P.border}`,
              background: isTarget ? P.cyanLt : P.card,
              color: isTarget ? P.cyanDk : P.text3,
              fontSize: 9,
              fontWeight: 700,
              cursor: onPickQ ? "pointer" : "default",
              padding: "0 4px",
              fontFamily: bd,
              transition: reduceMotion ? "none" : "background 0.15s ease-out, border-color 0.15s ease-out",
            }}
          >
            {label}
          </button>
        );
      })}
    </span>
  );
}

// ── PeerBadge ─────────────────────────────────────────────────────────────────
// "Popular in your track" — how many students on the same track (and profile,
// when the student has one) already have this course in their plan. Issue #124
// W6, fed by /api/peer-stats.
//
// The floor is the whole design. api/_lib/peerElectives.js drops any course
// under MIN_STUDENTS = 3 before the endpoint ever answers, so a course that
// reaches this component with a count at all has already cleared the anonymity
// bar — three students is the smallest cohort from which one student cannot be
// identified by elimination. This check is the second belt, not the first: it
// exists so that a future caller that builds the map from somewhere other than
// the endpoint cannot render a 1 or a 2, and so a missing/zero/NaN count
// renders NOTHING at all.
//
// Nothing, specifically — not "0 students", not a greyed-out badge. A zero here
// would read to a student as "nobody wants this course" when it actually means
// "we have no data yet", and in a pre-pilot cohort that is nearly every course.
// An absent badge makes no claim; a zero makes a false one.
const PEER_BADGE_MIN_SAMPLE = 3;

function PeerBadge({ count }) {
  if (!Number.isFinite(count) || count < PEER_BADGE_MIN_SAMPLE) return null;
  return (
    <div
      style={{
        // Its own line rather than a chip in the EC/quarter row: at 390px that
        // row already wraps QuarterChips, and dropping a second variable-width
        // item into it pushes the quarter buttons onto a third line.
        marginTop: 4,
        display: "inline-flex",
        alignItems: "center",
        // 11px is DESIGN.md's chip/meta size, and P.green clears AA on greenLt.
        fontSize: 11,
        fontWeight: 600,
        fontFamily: bd,
        color: P.green,
        background: P.greenLt,
        border: `1px solid ${P.greenBd}`,
        // rSm resolves to 0px under the TUM corporate theme, which is what
        // DESIGN.md's "no rounded pills" rule requires; other tenants keep it.
        borderRadius: T.rSm,
        padding: "2px 8px",
        // Static text, not a control — deliberately NOT a button, so it adds no
        // tap target to a card that already has Add, the quarter chips and
        // Details competing for thumb room at 390px.
      }}
    >
      {t("Popular in your track · {n} students", { n: count })}
    </div>
  );
}

export var BrowseCard = (props) => {
  var c = props.course,
    inPlan = props.inPlan;
  var [detailOpen, setDetailOpen] = useState(false);
  // Btn.jsx doesn't forward onMouseEnter/onMouseLeave to its <button> (see
  // PlanCard.jsx's own "x" remove button for the same pattern), so the
  // wrapping span below owns the hover state for the outlined "+ Add".
  var [addHover, setAddHover] = useState(false);
  // Post-add confirmation (W2 — add-destination confirmation + undo). Browse
  // covers the whole viewport, so the plan grid is off-screen and this is the
  // only way a student sees which period the course landed in before closing
  // Browse (Shneiderman: the result of an action must be immediately visible
  // and reversible). `{period, undo}` | null; `undo` is the exact closure
  // App.jsx's addToPlan/addToPlanB returned for THIS course+period, not a
  // generic "undo the last add".
  var [confirm, setConfirm] = useState(null);
  var confirmTimer = useRef(null);
  useEffect(() => {
    return () => {
      if (confirmTimer.current) clearTimeout(confirmTimer.current);
    };
  }, []);
  function handleAdd() {
    // ResultList owns the confirmation for the cards it renders (the card
    // leaves the list on the next render, so its own banner never showed);
    // AiSuggestionsBlock / PlanBOverlay still rely on this one.
    if (props.confirmInCard === false) {
      props.onAdd(c);
      return;
    }
    var added = props.onAdd(c);
    // A falsy return (rejected add, e.g. an AI apply-guard block, or a
    // duplicate that mkPlanEntry never ran for) must never show a
    // confirmation for something that didn't actually happen.
    if (!added || added.period == null) return;
    if (confirmTimer.current) clearTimeout(confirmTimer.current);
    setConfirm({ period: added.period, undo: added.undo });
    confirmTimer.current = setTimeout(() => {
      confirmTimer.current = null;
      setConfirm(null);
    }, 4000);
  }
  function handleUndo() {
    if (confirmTimer.current) {
      clearTimeout(confirmTimer.current);
      confirmTimer.current = null;
    }
    confirm?.undo?.();
    setConfirm(null);
  }
  return (
    <div
      style={{
        background: P.card,
        // Corporate tenants render flat (box-shadow stripped in tum-theme.css),
        // so the border is the card's only definition — borderLt is too faint
        // to read as a box once the shadow is gone.
        border: `1px solid ${c.category === "ppd" ? P.ppdBd : c.category === "me" ? P.meBd : _isCorporate ? P.border : P.borderLt}`,
        borderRadius: T.rMd,
        padding: "10px 14px",
        marginBottom: 6,
        opacity: inPlan ? 0.35 : 1,
        position: "relative",
        overflow: "hidden",
      }}
    >
      {_isTUM && (
        <div
          style={{ position: "absolute", top: 0, left: 0, bottom: 0, width: 4, background: pillBg(c, false, false) }}
        />
      )}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: 6,
          marginLeft: _isTUM ? 6 : 0,
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
            {c.category === "mastermodule" && (
              <Pill bg={pillBg(c, false, false)} variant={pillVariant(c, false, false)}>
                {categoryLabel("mastermodule") || t("Master Module")}
              </Pill>
            )}
            <Pill bg={pillBg(c, false, false)} variant={pillVariant(c, false, false)}>
              {pillLabel(c, false, false)}
            </Pill>
            {c.regRequired === true && (
              <span
                style={{
                  fontSize: 9,
                  fontWeight: 700,
                  padding: "2px 7px",
                  borderRadius: T.rMd,
                  background: P.amberLt,
                  color: P.amberDk,
                  border: "1px solid #FFDA6A",
                  fontFamily: bd,
                  letterSpacing: 0.5,
                }}
              >
                {t("Reg. required")}
              </span>
            )}
          </div>
          <div style={{ fontSize: 13, fontWeight: 600, color: P.ink, marginTop: 4, fontFamily: hd }}>{c.name}</div>
          <div
            style={{
              fontSize: 11,
              color: P.text2,
              marginTop: 3,
              fontFamily: bd,
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 5,
            }}
          >
            <span className="tum-num">{`${c.ec} EC`}</span>
            {" · "}
            <QuarterChips
              course={c}
              targetQ={props.targetQ}
              onPickQ={props.onPickQ}
              periodCount={props.periodCount}
              offset={props.offset}
            />
            {c.prereqs && c.prereqs.length > 0 ? ` · ${t("Prereq: {list}", { list: c.prereqs.join(", ") })}` : ""}
          </div>
          {/* Social proof, below the facts and above the Add button's eye line.
              A course prop rather than a node (unlike matchWhy): the count is
              data with one fixed rendering, and the three call sites that have
              no peer data simply pass nothing. */}
          <PeerBadge count={props.peerCount} />
          {/* "Will it count?" (browse-relevance P1.2). Both props are absent
              unless the tenant's browseFit flag is on, so flag-off renders
              nothing here. */}
          <FitLine
            fit={props.fit}
            pending={props.fitPending}
            catalogue={props.catalogue}
            labelPeriod={(q) => periodLabel(q, props.periodCount, props.offset)}
            onMore={() => setDetailOpen(true)}
          />
        </div>
        {(!inPlan || confirm) && (
          // `!inPlan || confirm`, not just `!inPlan`: the parent's `plan`
          // updates (flipping `inPlan` true) on the very next render after a
          // successful add, which would otherwise unmount the confirmation
          // before the student ever saw it.
          <span aria-live="polite" style={{ marginLeft: 10, flexShrink: 0, display: "inline-flex" }}>
            {confirm ? (
              <Btn small outline onClick={handleUndo} style={{ background: P.card }}>
                {t("Added → {period} ✓ · Undo", {
                  // confirm.period is the REAL period addToPlan placed it in, so
                  // under the year layout it names the year ("Y2 Q1"); the chips
                  // above stay calendar slots.
                  period: isYearLayout()
                    ? periodDisplayLabel(confirm.period)
                    : periodLabel(confirm.period, props.periodCount, props.offset),
                })}
              </Btn>
            ) : (
              // Outlined, not filled (DESIGN.md → "One filled button per view
              // region"): a results list renders one of these per row, so a
              // brand fill on every one of them defeated the rule the toolbar's
              // own "For me"/"Browse Electives" controls already follow.
              // biome-ignore lint/a11y/noStaticElementInteractions: hover-only wrapper (no role/keyboard semantics of its own) that just repaints the real <button> inside it — Btn.jsx doesn't forward onMouseEnter/onMouseLeave to its <button>
              <span onMouseEnter={() => setAddHover(true)} onMouseLeave={() => setAddHover(false)}>
                <Btn small outline onClick={handleAdd} style={{ background: addHover ? T.hoverBg : P.card }}>
                  {t("+ Add")}
                </Btn>
              </span>
            )}
          </span>
        )}
      </div>
      {/* Why this course matched the search (docs/course-search-plan.md §8).
          A node, not a course prop: BrowseCard is rendered from four call
          sites and only the Browse list has a search behind it, so the ones
          that do not simply pass nothing. Sits above Details because it
          explains the row you are already looking at, not the expanded
          detail you have yet to ask for. */}
      {props.matchWhy || null}
      <div style={{ marginTop: 5 }}>
        <button
          type="button"
          className="card-inline-btn"
          onClick={() => {
            // Only the false -> true transition is an inspection. Firing on
            // collapse too would double every open/close pair and make
            // "courses inspected" read as twice the real number.
            if (!detailOpen) trackEvent("browse_course_inspected", { course_code: c.code, source: "browse" });
            setDetailOpen(!detailOpen);
          }}
          style={{
            background: "none",
            border: "none",
            cursor: "pointer",
            padding: 0,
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
        {/* Caller-supplied note that belongs with the course, not with the
            card — today the AI's full rationale, whose one-line form is
            truncated above the fold (W8). A node, not a string prop, for the
            same reason as `matchWhy`: three of the four call sites have
            nothing to put here and simply pass nothing. First inside the
            disclosure because it answers the question that made the student
            open it. */}
        {detailOpen && (props.detailsNote || null)}
        {detailOpen && (
          <FitDetails
            fit={props.fit}
            catalogue={props.catalogue}
            labelPeriod={(q) => periodLabel(q, props.periodCount, props.offset)}
          />
        )}
        {detailOpen && <DetailsBox course={c} catalogue={props.catalogue} />}
        {detailOpen && c.prereqs && c.prereqs.length > 0 && props.catalogue && (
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
      </div>
    </div>
  );
};
