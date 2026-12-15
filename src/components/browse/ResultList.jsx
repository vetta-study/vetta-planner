import { useEffect, useRef, useState } from "react";
import {
  bestFitOrder,
  bestMatchLabel,
  isSortLocked,
  SORT_MODE_LABELS,
  SORT_MODES,
  sortCourses,
} from "../../lib/browse/sort.js";
import { t } from "../../lib/i18n.js";
import { EMPTY_STATE_VERDICT } from "../../lib/search/rank.js";
import { isYearLayout, periodDisplayLabel } from "../../lib/tenantFlags.js";
import { bd, P, T } from "../../lib/theme.js";
import { BrowseCard, periodLabel } from "../cards/BrowseCard.jsx";
import { MatchWhy } from "../cards/MatchWhy.jsx";

// How long the "Added → … · Undo" line stays after an add from this list.
const ADDED_BANNER_MS = 5000;

// Same label the card itself shows (BrowseCard.jsx): under the year layout the
// REAL period addToPlan chose ("Y2 Q1"), otherwise the calendar slot.
function addedPeriodLabel(period, periodCount, offset) {
  return isYearLayout() ? periodDisplayLabel(period) : periodLabel(period, periodCount, offset);
}

// Results list for BrowseElectives — the "Results" scroll container: the two
// empty states, the main course list, and the rescue "closest courses" block.
// Split out as a pure props-in/callbacks-out component (GitHub issue #124
// W1); markFilter/setFQ are the parent's own state-changers, passed down
// rather than duplicated here. Zero behaviour change from the pre-split
// BrowseElectives.jsx.

// How many cards render before "Show N more", and the step that button adds.
// Module scope, not a const inside the component: the reset effect below reads
// it, and a per-render binding would have to be listed as a dependency of an
// effect that must fire on `resetKey` and nothing else.
const RESULTS_PER_PAGE = 40;

export function ResultList({
  shown,
  searchOut,
  search,
  onAdd,
  plan,
  courses,
  fQ,
  setFQ,
  periodCount,
  offset,
  markFilter,
  // A primitive that changes ONLY when the query or a filter changes — built
  // by BrowseElectives from its own state. See the effect below for why this
  // cannot be derived from `shown`.
  resetKey,
  // code -> number of peers who picked it, already filtered to the >= 3 floor
  // by the caller (issue #124 W6). A Map so the per-card lookup is O(1) rather
  // than a find() over the peer list once per rendered card.
  peerCounts,
  // Reports this component's own view state UP to BrowseElectives, which reads
  // it at browse_searched fire time (#124 W9). `sortMode` and the show-more
  // ceiling live here and nowhere else; see the effect below for why they are
  // reported rather than lifted.
  onViewState,
  // "Will it count?" (browse-relevance spec §6), both absent unless the
  // tenant's browseFit flag is on: code -> fit, and whether the feature is on
  // at all. (Completeness is carried by fitOrder below.)
  fits,
  fitEnabled = false,
  // The last fit map that covered every candidate (useBrowseFit orderFits):
  // what the Best-fit ORDER reads, so it holds still while a new plan's fit
  // lines fill in after an Add.
  fitOrder = null,
}) {
  const [ceiling, setCeiling] = useState(RESULTS_PER_PAGE);
  const [sortMode, setSortMode] = useState(SORT_MODES.BEST_MATCH);

  // Add-destination confirmation + undo, owned HERE and not only by the card:
  // a course that enters the plan leaves this list on the very next render
  // (filterPredicate.js hides in-plan courses), so BrowseCard's own
  // "Added → … · Undo" unmounts before the student ever sees it. Live on
  // 2026-10-22 the card simply vanished and the course landed in a period the
  // student had not read. `{code, name, period, undo}` | null; `undo` is the
  // exact closure addToPlan returned for this course + period.
  const [added, setAdded] = useState(null);
  const addedTimer = useRef(null);
  useEffect(() => {
    return () => {
      if (addedTimer.current) clearTimeout(addedTimer.current);
    };
  }, []);
  function handleAdd(course, source, q) {
    const result = onAdd(course, source, q);
    // A falsy return (rejected add, duplicate) must never confirm something
    // that did not happen.
    if (!result || result.period == null) return result;
    if (addedTimer.current) clearTimeout(addedTimer.current);
    setAdded({ code: course.code, name: course.name, period: result.period, undo: result.undo });
    addedTimer.current = setTimeout(() => {
      addedTimer.current = null;
      setAdded(null);
    }, ADDED_BANNER_MS);
    return result;
  }
  function handleUndoAdd() {
    if (addedTimer.current) {
      clearTimeout(addedTimer.current);
      addedTimer.current = null;
    }
    added?.undo?.();
    setAdded(null);
  }

  // "No results with these filters" used to cover the case where the only
  // match is a course already in the plan — the most common search a student
  // makes, and it read as a broken search box. matchedCourses is the
  // pre-filter list the query matched (useCourseSearch.js).
  const inPlanMatches = Array.isArray(searchOut.matchedCourses)
    ? searchOut.matchedCourses.filter((c) => plan.some((p) => p.course.code === c.code))
    : [];

  // Send the student back to the first 40 when they change what they are
  // looking for, and ONLY then.
  //
  // Keying this on `shown` (the obvious choice) is wrong, and wrong in a way
  // that shows up in use rather than in a test. `shown` is a fresh array on
  // every parent render — `rankFiltered` allocates, and `filt`'s memo depends
  // on `filterCtx`, which carries `plan`. So the effect would fire on every
  // parent render rather than on every filter change. Clicking "Show 40 more"
  // survives, because this component's own state change does not re-render the
  // memoised parent. Adding a course does not: `onAdd` mutates the plan, the
  // parent re-renders, `shown` gets a fresh identity, and the student is thrown
  // back to the top 40 for doing the single most common action in this panel.
  //
  // `resetKey` is the query plus every filter value, so it changes when the
  // intent changes and stays put when only the data moves. Covered by
  // "keeps the ceiling when the plan changes underneath it" in the DOM tests,
  // which fails against the `[shown]` version.
  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey is the trigger, not a value the body reads — the same shape as BrowseElectives.jsx's filterTick. Removing it, as the "unsafe fix" suggests, leaves an empty dependency array: the ceiling would then reset once on mount and never again, so changing the query would silently keep showing the previous query's expanded list.
  useEffect(() => {
    setCeiling(RESULTS_PER_PAGE);
  }, [resetKey]);

  // Apply sort before ceiling: sorting the full set then capping, not sorting
  // only the visible page. This matters when the user clicks "Show 40 more" —
  // the sort order must be stable across the full list, not just the viewport.
  //
  // When a search query is active, sort is locked to BEST_MATCH and the control
  // is disabled. The caller (BrowseElectives.jsx) ensures the input `shown` is
  // already ranked by BM25, so sorting with BEST_MATCH mode returns the input
  // order unchanged.
  //
  // Best fit (P1.3) replaces the default order only with an empty box, and
  // only from a COMPLETE fit map: re-ordering chunk by chunk would move cards
  // under the student's finger. On first open the list keeps its preference /
  // catalogue order until the first complete map; after an Add it keeps the
  // previous complete order until the new one is in (fitOrder).
  const fitOrdered =
    fitEnabled && fitOrder && sortMode === SORT_MODES.BEST_MATCH && !isSortLocked(search)
      ? bestFitOrder(shown, fitOrder)
      : shown;
  const sortedShown = sortCourses(fitOrdered, sortMode, search);
  const cappedShown = sortedShown.slice(0, ceiling);
  const hasMore = sortedShown.length > ceiling;

  // Report, do not lift (#124 W9). `sortMode` and `ceiling` are wanted on the
  // browse_searched payload, but that event is assembled in BrowseElectives,
  // which is memo'd and re-renders on every plan change. Lifting this state
  // there would put the ceiling back inside that render churn — exactly the
  // bug the long comment above `resetKey` exists to prevent, where adding a
  // course throws the student back to the first 40. So the state stays here
  // and only a VALUE crosses the boundary, into a ref on the parent that
  // triggers no render of its own.
  //
  // Keyed on the two values, not on every render: the parent stores them in a
  // ref, so an extra call would be harmless but a changed value must never be
  // missed. `onViewState` is a useCallback on the parent and therefore stable.
  useEffect(() => {
    if (!onViewState) return;
    onViewState({ sortMode, resultCapHit: hasMore });
  }, [sortMode, hasMore, onViewState]);

  return (
    <>
      {/* Results */}
      <div style={{ maxHeight: 480, overflowY: "auto", paddingRight: 4 }}>
        {added && (
          <div
            role="status"
            aria-live="polite"
            data-testid="added-banner"
            style={{
              // Sticky inside the scroll box: an add from result 30 of 40 must
              // still show the confirmation in the visible part of the list.
              position: "sticky",
              top: 0,
              zIndex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              padding: "8px 12px",
              marginBottom: 8,
              fontSize: 13,
              fontFamily: bd,
              color: P.text,
              background: P.cyanLt,
              border: `1px solid ${P.cyanMd}`,
              borderRadius: T.rMd,
            }}
          >
            <span>
              {t("Added {name} → {period} ✓", {
                name: added.name,
                period: addedPeriodLabel(added.period, periodCount, offset),
              })}
            </span>
            <button
              type="button"
              onClick={handleUndoAdd}
              style={{
                background: "none",
                border: "none",
                color: P.cyan,
                fontFamily: bd,
                fontSize: 13,
                fontWeight: 600,
                cursor: "pointer",
                padding: "6px 8px",
                minHeight: 32,
              }}
            >
              {t("Undo")}
            </button>
          </div>
        )}
        {/* Three outcomes, not one (§7). The one that earns its keep is
            FILTERED_OUT: "the catalogue has nothing like this" and "your own
            filters hid the 12 matches" used to render the identical dead end,
            and only the second has a fix the student can already reach. */}
        {shown.length === 0 && searchOut.verdict === EMPTY_STATE_VERDICT.FILTERED_OUT && (
          <p style={{ fontSize: 12, color: P.text3, textAlign: "center", fontFamily: bd, padding: 20 }}>
            {inPlanMatches.length > 0 && inPlanMatches.length >= searchOut.matchCount
              ? inPlanMatches.length === 1
                ? t("{name} is already in your plan.", { name: inPlanMatches[0].name })
                : t("All {n} courses matching '{query}' are already in your plan.", {
                    n: inPlanMatches.length,
                    query: search,
                  })
              : searchOut.matchCount === 1
                ? t("No results with these filters. 1 course matches '{query}'.", { query: search })
                : t("No results with these filters. {n} courses match '{query}'.", {
                    n: searchOut.matchCount,
                    query: search,
                  })}
          </p>
        )}
        {shown.length === 0 && searchOut.verdict !== EMPTY_STATE_VERDICT.FILTERED_OUT && (
          <p style={{ fontSize: 12, color: P.text3, textAlign: "center", fontFamily: bd, padding: 20 }}>
            {t("No matching courses found")}
          </p>
        )}
        {shown.length > 0 && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              marginBottom: 12,
              padding: "0 2px",
            }}
          >
            {ceiling < sortedShown.length && (
              <p style={{ fontSize: 12, color: P.text2, fontFamily: bd, margin: 0 }}>
                {t("Showing {shown} of {total}", { shown: ceiling, total: sortedShown.length })}
              </p>
            )}
            {/* Shows BEST_MATCH while locked, not the student's stored choice.
                Disabling alone left the box reading "A-Z" over a list that was
                actually in relevance order — the control stating one thing
                while the results were another. `sortMode` is deliberately not
                reset, so clearing the query hands the student their own
                selection back (that standing preference is also what
                `sort_mode` reports in browse_searched). */}
            <select
              value={isSortLocked(search) ? SORT_MODES.BEST_MATCH : sortMode}
              onChange={(e) => setSortMode(e.target.value)}
              disabled={isSortLocked(search)}
              title={isSortLocked(search) ? t("Sorting by relevance while searching") : ""}
              style={{
                fontSize: 12,
                fontFamily: bd,
                fontWeight: 500,
                padding: "6px 8px",
                minHeight: 44,
                minWidth: 120,
                background: P.card,
                color: isSortLocked(search) ? P.text3 : P.text1,
                border: `1.5px solid ${P.border}`,
                borderRadius: T.rBtn,
                cursor: isSortLocked(search) ? "not-allowed" : "pointer",
                opacity: isSortLocked(search) ? 0.6 : 1,
              }}
            >
              {Object.entries(SORT_MODES).map(([_key, value]) => (
                <option key={value} value={value}>
                  {t(
                    value === SORT_MODES.BEST_MATCH
                      ? bestMatchLabel({
                          search,
                          preferenceActive: searchOut?.preferenceActive,
                          fitActive: fitEnabled && !!fitOrder,
                        })
                      : SORT_MODE_LABELS[value]
                  )}
                </option>
              ))}
            </select>
          </div>
        )}
        {cappedShown.map((c) => (
          <BrowseCard
            confirmInCard={false}
            key={c.code}
            course={c}
            peerCount={peerCounts?.get(c.code)}
            matchWhy={<MatchWhy snippet={searchOut.snippetFor(c)} />}
            onAdd={(x) => handleAdd(x, c.category === "mastermodule" ? "module-column" : undefined, fQ || undefined)}
            inPlan={!!plan.find((p) => p.course.code === c.code)}
            catalogue={courses}
            fit={fits?.get(c.code)}
            fitPending={fitEnabled && !fits?.has(c.code) && !plan.some((p) => p.course.code === c.code)}
            targetQ={fQ || undefined}
            periodCount={periodCount}
            offset={offset}
            onPickQ={(q) => {
              // The per-card quarter chip writes the SAME fQ filter as the quarter
              // pills above, so it is a filter action and reports as one.
              markFilter("quarter", q);
              setFQ(q);
            }}
          />
        ))}
        {hasMore && (
          <button
            type="button"
            onClick={() => setCeiling((n) => n + RESULTS_PER_PAGE)}
            style={{
              width: "100%",
              padding: "12px 16px",
              marginTop: 8,
              fontSize: 14,
              fontFamily: bd,
              fontWeight: 600,
              color: P.cyan,
              background: P.cyanLt,
              border: `1px solid ${P.cyanMd}`,
              borderRadius: T.rBtn,
              cursor: "pointer",
              minHeight: 44,
            }}
          >
            {t("Show {n} more", { n: RESULTS_PER_PAGE })}
          </button>
        )}
        {/* §7 row 1: the query matched nothing, so offer the closest courses
            rather than a dead end. Already intersected with the active
            filters and capped at five inside the hook, so nothing here is a
            course the filters would have hidden. */}
        {searchOut.rescueResults.length > 0 && (
          <>
            <p
              style={{
                fontSize: 12,
                color: P.text3,
                fontFamily: bd,
                fontWeight: 700,
                margin: "4px 0 8px",
                paddingTop: 16,
                borderTop: `1px solid ${P.borderLt}`,
              }}
            >
              {t("No exact match. Closest courses:")}
            </p>
            {searchOut.rescueResults.map((c) => (
              <BrowseCard
                confirmInCard={false}
                key={c.code}
                course={c}
                peerCount={peerCounts?.get(c.code)}
                matchWhy={<MatchWhy snippet={searchOut.snippetFor(c)} />}
                onAdd={(x) =>
                  handleAdd(x, c.category === "mastermodule" ? "module-column" : undefined, fQ || undefined)
                }
                inPlan={!!plan.find((p) => p.course.code === c.code)}
                catalogue={courses}
                fit={fits?.get(c.code)}
                fitPending={fitEnabled && !fits?.has(c.code) && !plan.some((p) => p.course.code === c.code)}
                targetQ={fQ || undefined}
                periodCount={periodCount}
                offset={offset}
                onPickQ={(q) => {
                  markFilter("quarter", q);
                  setFQ(q);
                }}
              />
            ))}
          </>
        )}
      </div>
    </>
  );
}
