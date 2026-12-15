import { useMemo, useState } from "react";
import { facetHasAnyMatches } from "../../lib/browse/facetCounts.js";
import { buildGapOptions } from "../../lib/browse/gaps.js";
import { categoryLabel, TUM_CATEGORY_LABELS } from "../../lib/courseHelpers.js";
import { t } from "../../lib/i18n.js";
import { _hideProfileFilter } from "../../lib/tenantFlags.js";
import { bd, P, T } from "../../lib/theme.js";
import { AiSuggestButton } from "./AiSuggestButton.jsx";

// A pill's count is read as a plain number lookup (never a hydration-time
// computation — see src/lib/browse/facetCounts.js), so a facet the parent
// didn't wire a count for (or an option outside the counted set) degrades to
// "no count shown" rather than a crash.
function countOf(counts, key) {
  const n = counts?.[key];
  return Number.isFinite(n) ? n : undefined;
}

// Appends " (n)" to an already-localised pill label — never re-translates,
// since the digit/parenthesis wrapper reads the same in every language this
// app ships (see src/i18n/de.js's "{label} ({count})" entry for the one
// place that IS routed through t(), for tenants where that stops being true).
function withCount(label, count) {
  return count === undefined ? label : t("{label} ({count})", { label, count });
}

// STEP 3 (GitHub issue #124 W4): a zero-count option is disabled and reads
// as visibly inert — muted `P` tokens, no box-shadow (DESIGN.md) — UNLESS it
// is the option the student currently has selected. A selected-but-zero pill
// stays clickable so the student can see why nothing matched and click
// something else; disabling it would hide the very fact that caused the
// empty result.
//
// ONE active style for every filter group. The colour used to be passed in per
// group — cyan for quarter/EC, purple for category/column/profile, green for
// assessment — which put category identity on an interactive fill and gave the
// same "this filter is on" state four different meanings. The active fill is
// now always P.brandFill, the brand hue darkened past WCAG AA so the white
// label is legible (TU Delft's published cyan carries white at 2.83:1).

// ONE geometry/type spec for every pill in the collapsible facet row (QTR/SEM,
// CATEGORY, COLUMN, EC, ASSESSMENT). It used to be re-typed per group and had
// drifted: EC carried "2 EC (11)" inside `padding:"0 10px"` while QTR sat at
// "0 6px" with `minWidth:26`, so the numbers looked squeezed in some groups and
// loose in others (founder report, 2026-09-22). Writing it once is what keeps
// the row reading as one system — widen a pill here or nowhere.
//
// - `fontSize: 11` is DESIGN.md's chip/meta step (TU Delft · Cool mist →
//   Typography). 10 was below the scale and is what made a label-plus-count
//   like "2 EC (11)" read as cramped.
// - `padding: "0 12px"` + `minWidth/minHeight: 44` give every pill the 44px
//   tap target in both dimensions at phone width, with real air around the
//   label rather than just a padded box.
// - Colours are NOT here: `P` is rewritten in place by applyBranding(), so
//   every pill still spreads pillState()'s style after this one.
const FACET_PILL = {
  minWidth: 44,
  minHeight: 44,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "0 12px",
  borderRadius: T.rSm,
  fontSize: 11,
  fontWeight: 700,
  fontFamily: bd,
  whiteSpace: "nowrap",
};

function pillState({ selected, count }) {
  const disabled = count === 0 && !selected;
  const active = P.brandFill;
  return {
    disabled,
    style: {
      border: selected ? `2px solid ${active}` : `1.5px solid ${disabled ? P.borderLt : P.border}`,
      background: selected ? active : disabled ? P.borderLt : P.card,
      color: selected ? "#fff" : P.text3,
      opacity: disabled ? 0.55 : 1,
      cursor: disabled ? "not-allowed" : "pointer",
    },
  };
}

// Primary control row (search, PPD/ME/profile/aerospace toggles, the "Filters
// (N)" disclosure button, the "What I still need" gap picker, Reset) plus the
// collapsible secondary pill row (quarter, category, column, EC, assessment)
// for BrowseElectives. Split out as a props-in/callbacks-out component (GitHub
// issue #124 W1) — every filter VALUE below is a prop read straight from the
// parent's state, and every handler calls back into the parent's setters or
// markFilter. The single piece of local state is `gapsOpen` (W5), which is
// pure disclosure: it holds no filter value and nothing outside this component
// can observe it.
export function FilterBar({
  search,
  setSearch,
  _isTUDelft,
  _isTUM,
  filterPPD,
  setFilterPPD,
  filterME,
  setFilterME,
  filterProfile,
  onFilterProfileToggle,
  filterAerospace,
  setFilterAerospace,
  filtersOpen,
  setFiltersOpen,
  activeHiddenFilterCount,
  hasAnyActiveFilter,
  resetAllFilters,
  markFilter,
  fQ,
  setFQ,
  categoryOptions,
  fCat,
  setFCat,
  _columns,
  fCol,
  setFCol,
  ecOptions,
  // browseEcUpTo flag (P2.4): EC pills read "≤ N EC".
  ecUpTo = false,
  fEC,
  setFEC,
  fAssess,
  setFAssess,
  facetCounts,
  // Opens the custom-course dialog. Optional: the control renders nothing when
  // the parent does not pass it, so this file never assumes the feature is on.
  onOpenCustom = null,
  // A `computePlanConstraints()` result for the student's active plan (GitHub
  // issue #124 W5). Optional and defaulted: until the parent wires it, and for
  // any plan with nothing outstanding, `buildGapOptions` returns [] and the
  // whole control renders nothing — never an empty picker.
  planConstraints = null,
}) {
  const quarterCounts = facetCounts?.quarter;
  const categoryCounts = facetCounts?.category;
  const columnCounts = facetCounts?.column;
  const ecCounts = facetCounts?.ec;
  const assessmentCounts = facetCounts?.assessment;

  // Pure disclosure state for the gap picker — see the component comment.
  const [gapsOpen, setGapsOpen] = useState(false);

  // What the student still owes, as ready-to-apply filter states. All the EC
  // arithmetic lives in src/lib/validation.js and all the mapping in
  // src/lib/browse/gaps.js; this component knows only how to render a label
  // and hand a filter state back to the parent's setters. The tenant-shaped
  // option lists are the ones already passed in for the pills, so a bucket the
  // student cannot browse into never becomes a row.
  const gaps = useMemo(
    () =>
      buildGapOptions(planConstraints, {
        categoryOptions,
        columns: _columns,
        ppdLabel: t("PPD"),
        totalLabel: t("Your plan"),
      }),
    [planConstraints, categoryOptions, _columns]
  );

  // Applies a gap's filter state verbatim. No rule knowledge: every value
  // comes from gaps.js, and the keys are exactly the ones matchesFilters
  // reads. `filterProfile` is not in the set on purpose (gaps.js's comment
  // explains why), so the student's own profile preference survives.
  function applyGap(gap) {
    // One analytics event for the whole multi-facet change, the same shape
    // resetAllFilters uses — diffing the state afterwards would report this
    // as three or four separate filter clicks the student never made.
    markFilter("gap", gap.id);
    const s = gap.filterState;
    setFQ(s.fQ);
    setFEC(s.fEC);
    setFCat(s.fCat);
    setFCol(s.fCol);
    setFAssess(s.fAssess);
    setFilterPPD(s.filterPPD);
    setFilterME(s.filterME);
    setFilterAerospace(s.filterAerospace);
    setGapsOpen(false);
    // Reveal the pill row so the facet this just selected is visible rather
    // than only counted in the "Filters (N)" badge.
    setFiltersOpen(true);
  }

  return (
    <>
      {/* Filter bar */}
      <div
        className="browse-filterbar"
        style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap", alignItems: "center" }}
      >
        {/* type=search + enterKeyHint: the phone keyboard shows a Search key,
            and pressing it closes the keyboard so the results are visible.
            Results already filter as you type; Enter only dismisses. */}
        <input
          type="search"
          enterKeyHint="search"
          aria-label={t("Search courses")}
          data-browse-search=""
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
          }}
          onKeyDown={(e) => {
            // Touch only: on desktop, Enter must not drop keyboard focus.
            if (e.key === "Enter" && window.matchMedia?.("(pointer: coarse)").matches) e.currentTarget.blur();
          }}
          placeholder={t("Search names, codes, tags, descriptions...")}
          style={{
            flex: "1 1 160px",
            padding: "10px 14px",
            borderRadius: T.rMd,
            border: `1.5px solid ${P.border}`,
            fontSize: 13,
            fontFamily: bd,
            color: P.text,
            minWidth: 0,
          }}
        />
        {/* Renders itself to null unless featureFlags.aiInBrowse is on. It
            reads the AI bundle from AiSuggestionsContext, so FilterBar's prop
            count (its ratchet is 10) does not move. */}
        <AiSuggestButton search={search} />
        {/* Everything in a `.browse-filterbar-extra` wrapper folds into the
            "Filters" disclosure at phone width and is `display:contents` above
            it, so the desktop row is byte-for-byte the flat flex row it always
            was (see index.html). Two wrappers rather than one because the
            Filters toggle itself sits between these groups in source order and
            must NOT fold into itself. `.is-open` mirrors `filtersOpen` so the
            phone rule has the panel's state to key on without a JS breakpoint
            (src/lib/useIsMobile.js is deliberately not used on this surface). */}
        <div className={`browse-filterbar-extra${filtersOpen ? " is-open" : ""}`}>
          {_isTUDelft && (
            <button
              type="button"
              onClick={() => {
                markFilter("ppd", !filterPPD);
                setFilterPPD(!filterPPD);
                setFilterME(false);
              }}
              style={{
                padding: "0 14px",
                height: 36,
                borderRadius: T.rSm,
                border: filterPPD ? `2px solid ${P.ppd}` : `1.5px solid ${P.border}`,
                background: filterPPD ? P.ppd : P.card,
                color: filterPPD ? "#fff" : P.text2,
                fontSize: 11,
                fontWeight: 700,
                cursor: "pointer",
                fontFamily: bd,
              }}
            >
              {t("PPD only")}
            </button>
          )}
          {_isTUDelft && (
            <button
              type="button"
              onClick={() => {
                markFilter("me", !filterME);
                setFilterME(!filterME);
                setFilterPPD(false);
              }}
              style={{
                padding: "0 14px",
                height: 36,
                borderRadius: T.rSm,
                border: filterME ? `2px solid ${P.me}` : `1.5px solid ${P.border}`,
                background: filterME ? P.me : P.card,
                color: filterME ? "#fff" : P.text2,
                fontSize: 11,
                fontWeight: 700,
                cursor: "pointer",
                fontFamily: bd,
              }}
            >
              {t("ME only")}
            </button>
          )}
          {!_isTUM && !_hideProfileFilter && (
            <button
              type="button"
              onClick={() => {
                markFilter("profile", !filterProfile);
                onFilterProfileToggle();
              }}
              title={t("Hide profile-specific courses you cannot take")}
              style={{
                padding: "0 14px",
                height: 36,
                borderRadius: T.rSm,
                border: filterProfile ? `2px solid ${P.purple}` : `1.5px solid ${P.border}`,
                background: filterProfile ? P.purple : P.card,
                color: filterProfile ? "#fff" : P.text2,
                fontSize: 11,
                fontWeight: 700,
                cursor: "pointer",
                fontFamily: bd,
              }}
            >
              {filterProfile ? t("My profile") : t("All profiles")}
            </button>
          )}
          {_isTUM && (
            <button
              type="button"
              onClick={() => {
                markFilter("aerospace", !filterAerospace);
                setFilterAerospace(!filterAerospace);
              }}
              title={t("Show only aerospace-discipline courses")}
              style={{
                padding: "0 14px",
                height: 36,
                borderRadius: T.rSm,
                border: filterAerospace ? `2px solid ${P.purple}` : `1.5px solid ${P.border}`,
                background: filterAerospace ? P.purple : P.card,
                color: filterAerospace ? "#fff" : P.text2,
                fontSize: 11,
                fontWeight: 700,
                cursor: "pointer",
                fontFamily: bd,
              }}
            >
              {t("Aerospace only")}
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => {
            setFiltersOpen(!filtersOpen);
          }}
          aria-expanded={filtersOpen}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "0 14px",
            height: 36,
            minHeight: 44,
            borderRadius: T.rSm,
            // At phone width the tenant toggles, "What I still need" and Reset
            // fold in behind this button, so their on-state has nowhere else to
            // show. The accent hairline is the only cue left that something is
            // filtering the list; without it a student can leave "PPD only" on
            // and read the short result list as the whole catalogue.
            border: hasAnyActiveFilter ? `1.5px solid ${P.cyanMd}` : `1.5px solid ${P.border}`,
            background: hasAnyActiveFilter ? P.cyanLt : P.card,
            color: hasAnyActiveFilter ? P.cyanDk : P.text2,
            fontSize: 11,
            fontWeight: 700,
            cursor: "pointer",
            fontFamily: bd,
          }}
        >
          {activeHiddenFilterCount > 0 ? t("Filters ({n})", { n: activeHiddenFilterCount }) : t("Filters")}
          <svg
            width="10"
            height="10"
            viewBox="0 0 14 14"
            fill="none"
            aria-hidden="true"
            style={{ transform: filtersOpen ? "rotate(180deg)" : "none" }}
          >
            <path
              d="M3 5L7 9L11 5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <div className={`browse-filterbar-extra${filtersOpen ? " is-open" : ""}`}>
          {gaps.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setGapsOpen(!gapsOpen);
              }}
              aria-expanded={gapsOpen}
              title={t("Filter to the courses that close a requirement you have not met")}
              style={{
                padding: "0 14px",
                height: 36,
                minHeight: 44,
                borderRadius: T.rSm,
                border: `1.5px solid ${P.warnBd}`,
                background: P.warnLt,
                color: P.warn,
                fontSize: 11,
                fontWeight: 700,
                cursor: "pointer",
                fontFamily: bd,
              }}
            >
              {t("What I still need ({n})", { n: gaps.length })}
            </button>
          )}
          {hasAnyActiveFilter && (
            <button
              type="button"
              onClick={resetAllFilters}
              style={{
                padding: "0 14px",
                height: 36,
                borderRadius: T.rSm,
                border: `1.5px solid ${P.border}`,
                background: "transparent",
                color: P.text2,
                fontSize: 11,
                fontWeight: 700,
                cursor: "pointer",
                fontFamily: bd,
                textDecoration: "underline",
              }}
            >
              {t("Reset filters")}
            </button>
          )}
          {/* Custom course — an ADDITIVE action sitting in a row of filters, so it
            has to read as a different kind of control or students will click it
            expecting the result list to narrow. Three things separate it: it is
            pushed to the far end by its own `marginLeft:auto` (on desktop; the
            row wraps on phone and it simply follows), it carries the `custom`
            ink rather than `--ink-2`, and its border is the matching `40` tint
            instead of the neutral hairline. It is NOT a filled button — mist
            allows one filled primary per surface and Browse does not spend it
            here. Unconditional, unlike "Reset filters" directly above, which
            only exists while a filter is active and therefore cannot be the
            thing this anchors to. */}
          {onOpenCustom && (
            <button
              type="button"
              className="browse-custom-btn"
              onClick={onOpenCustom}
              title={t("Add a course from another Master's programme")}
              style={{
                marginLeft: "auto",
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "0 14px",
                height: 36,
                minHeight: 44,
                borderRadius: T.rSm,
                border: `1.5px solid ${P.customBd}`,
                background: P.card,
                color: P.custom,
                fontSize: 11,
                fontWeight: 700,
                cursor: "pointer",
                fontFamily: bd,
                whiteSpace: "nowrap",
              }}
            >
              <span aria-hidden="true" style={{ fontSize: 13, lineHeight: 1 }}>
                +
              </span>
              {t("Custom course")}
            </button>
          )}
        </div>
      </div>

      {/* "What I still need" picker (GitHub issue #124 W5) — one row per
          unmet requirement, every one of them an EC figure computed by
          src/lib/validation.js. The student picks; nothing is ever applied
          for them, because with several gaps open there is no correct
          silent choice. Column layout (not wrapping chips) so a long
          bucket label stays readable at 390px. */}
      {gapsOpen && gaps.length > 0 && (
        <ul
          aria-label={t("What I still need")}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 6,
            margin: "0 0 14px",
            padding: "16px 0 0",
            listStyle: "none",
            borderTop: `1px solid ${P.borderLt}`,
          }}
        >
          {gaps.map((gap) => (
            <li key={gap.id}>
              <button
                type="button"
                onClick={() => {
                  applyGap(gap);
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  textAlign: "left",
                  width: "100%",
                  minHeight: 44,
                  padding: "10px 12px",
                  borderRadius: T.rSm,
                  border: `1.5px solid ${P.border}`,
                  // Status as a coloured left edge, the same encoding the
                  // module cards use for a bucket that is still short.
                  borderLeftWidth: 4,
                  borderLeftColor: P.warn,
                  background: P.card,
                  color: P.text,
                  fontSize: 12,
                  fontWeight: 600,
                  fontFamily: bd,
                  cursor: "pointer",
                }}
              >
                {t("{label} needs {ec} more EC", { label: gap.label, ec: gap.ec })}
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* Secondary filter pills — collapsed by default to cut choice overload;
          category/column/EC/assessment stay fully functional, just hidden
          behind the "Filters" toggle above.

          One facet group per row (flexDirection:"column" on this container),
          every group treated identically. This used to be a single wrapping
          flex ROW, so which groups shared a line depended on viewport width
          and pill width, not on anything semantic — at desktop width QTR and
          EC happened to fit on one line (reading as a single group) while
          ASSESSMENT wrapped to its own, and at a slightly different width
          the split would land somewhere else. Stacking unconditionally makes
          "one group, one row" true at every width, so nothing here needs a
          phone-width override the way the primary toolbar row does. */}
      {filtersOpen && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 10,
            marginBottom: 14,
            paddingTop: 16,
            borderTop: `1px solid ${P.borderLt}`,
          }}
        >
          {facetHasAnyMatches(quarterCounts) && (
            <div style={{ display: "flex", gap: 3, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ fontSize: 10, color: P.text3, fontFamily: bd, fontWeight: 700, marginRight: 4 }}>
                {_isTUM ? t("SEM") : t("QTR")}
              </span>
              {[0, 1, 2, 3, 4].map((q) => {
                const count = countOf(quarterCounts, q);
                const selected = fQ === q;
                const { disabled, style } = pillState({ selected, count });
                const label = q === 0 ? t("All") : _isTUM ? t("Sem {n}", { n: q }) : t("Q{n}", { n: q });
                return (
                  <button
                    type="button"
                    key={q}
                    disabled={disabled}
                    onClick={() => {
                      markFilter("quarter", q);
                      setFQ(q);
                    }}
                    style={{ ...FACET_PILL, ...style }}
                  >
                    {withCount(label, count)}
                  </button>
                );
              })}
            </div>
          )}
          {_isTUM && categoryOptions.length > 0 && facetHasAnyMatches(categoryCounts) && (
            <div style={{ display: "flex", gap: 3, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ fontSize: 10, color: P.text3, fontFamily: bd, fontWeight: 700, marginRight: 4 }}>
                {t("CATEGORY")}
              </span>
              {(() => {
                const count = countOf(categoryCounts, "");
                const selected = fCat === "";
                const { disabled, style } = pillState({ selected, count });
                return (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      markFilter("category", "");
                      setFCat("");
                    }}
                    style={{ ...FACET_PILL, ...style }}
                  >
                    {withCount(t("All"), count)}
                  </button>
                );
              })()}
              {categoryOptions.map((cat) => {
                const count = countOf(categoryCounts, cat);
                const selected = fCat === cat;
                const { disabled, style } = pillState({ selected, count });
                // The tenant's hydrated display_config carries the German
                // overlay — the cards below already said "Mastermodule" while
                // these pills printed the English constant.
                const label = categoryLabel(cat) || TUM_CATEGORY_LABELS[cat];
                return (
                  <button
                    type="button"
                    key={cat}
                    disabled={disabled}
                    onClick={() => {
                      markFilter("category", cat);
                      setFCat(cat);
                    }}
                    title={label}
                    style={{ ...FACET_PILL, ...style }}
                  >
                    {withCount(label, count)}
                  </button>
                );
              })}
            </div>
          )}
          {_columns.length > 0 && facetHasAnyMatches(columnCounts) && (
            <div style={{ display: "flex", gap: 3, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ fontSize: 10, color: P.text3, fontFamily: bd, fontWeight: 700, marginRight: 4 }}>
                {t("COLUMN")}
              </span>
              {(() => {
                const count = countOf(columnCounts, "");
                const selected = fCol === "";
                const { disabled, style } = pillState({ selected, count });
                return (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      markFilter("column", "");
                      setFCol("");
                    }}
                    style={{ ...FACET_PILL, ...style }}
                  >
                    {withCount(t("All"), count)}
                  </button>
                );
              })()}
              {_columns.map((col) => {
                const count = countOf(columnCounts, col.key);
                const selected = fCol === col.key;
                const { disabled, style } = pillState({ selected, count });
                return (
                  <button
                    type="button"
                    key={col.key}
                    disabled={disabled}
                    onClick={() => {
                      // Clicking the active column clears it — computed once so the
                      // event and the state can never disagree about what happened.
                      var next = fCol === col.key ? "" : col.key;
                      markFilter("column", next);
                      setFCol(next);
                    }}
                    title={col.label}
                    style={{ ...FACET_PILL, ...style }}
                  >
                    {withCount(t("Column {n} · {label}", { n: col.n, label: col.label }), count)}
                  </button>
                );
              })}
            </div>
          )}
          {facetHasAnyMatches(ecCounts) && (
            <div style={{ display: "flex", gap: 3, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ fontSize: 10, color: P.text3, fontFamily: bd, fontWeight: 700, marginRight: 4 }}>
                {t("EC")}
              </span>
              {ecOptions.map((e) => {
                const count = countOf(ecCounts, e);
                const selected = fEC === e;
                const { disabled, style } = pillState({ selected, count });
                // "2 (11)" reads as an unlabelled index, not "2 EC, 11
                // courses" — unlike QTR's "Q1 (42)", the unit was missing.
                // "{ec} EC" is the existing pattern (src/i18n/de.js), reused
                // rather than inventing a new string.
                // ecUpTo (P2.4): the pill keeps every course of at most N EC,
                // and its label says so.
                const label = e === 0 ? t("All") : ecUpTo ? t("≤ {ec} EC", { ec: e }) : t("{ec} EC", { ec: e });
                return (
                  <button
                    type="button"
                    key={e}
                    disabled={disabled}
                    onClick={() => {
                      markFilter("ec", e);
                      setFEC(e);
                    }}
                    // This group is why FACET_PILL exists: "2 EC (11)" is the
                    // longest label in the panel and was the first to look
                    // squeezed. It now gets the same air as every other pill
                    // rather than a one-off widening that would make EC an
                    // outlier the other way.
                    style={{ ...FACET_PILL, ...style }}
                  >
                    {withCount(label, count)}
                  </button>
                );
              })}
            </div>
          )}
          {facetHasAnyMatches(assessmentCounts) && (
            <div style={{ display: "flex", gap: 3, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ fontSize: 10, color: P.text3, fontFamily: bd, fontWeight: 700, marginRight: 4 }}>
                {t("ASSESSMENT")}
              </span>
              {[
                { k: "", l: t("All") },
                // P0.1: one classifier over the English text, so both
                // locales see the same pills. "noexam" was "project"
                // before 2026-10-01 (docs/analytics-spec.md).
                { k: "exam", l: t("Has an exam") },
                { k: "noexam", l: t("No exam") },
              ].map((o) => {
                const count = countOf(assessmentCounts, o.k);
                const selected = fAssess === o.k;
                const { disabled, style } = pillState({ selected, count });
                return (
                  <button
                    type="button"
                    key={o.k || "all"}
                    disabled={disabled}
                    onClick={() => {
                      markFilter("assessment", o.k);
                      setFAssess(o.k);
                    }}
                    style={{ ...FACET_PILL, ...style }}
                  >
                    {withCount(o.l, count)}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </>
  );
}
