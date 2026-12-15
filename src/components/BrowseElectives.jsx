// Browse Electives panel — owns all filter/search/custom-course form state so
// App.jsx does not need to manage it. Receives only the stable props it needs.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AiSuggestionsProvider } from "../hooks/AiSuggestionsContext.jsx";
import { useBrowseFit } from "../hooks/useBrowseFit.js";
import { useCourseSearch } from "../hooks/useCourseSearch.js";
import { computeFacetCounts } from "../lib/browse/facetCounts.js";
import { matchesFilters } from "../lib/browse/filterPredicate.js";
import { buildGapOptions } from "../lib/browse/gaps.js";
import { preferenceQuery, preferenceTerms } from "../lib/browse/preference.js";
import { buildShelves } from "../lib/browse/shelves.js";
import { SORT_MODES } from "../lib/browse/sort.js";
import {
  activeFilterKeys,
  buildFilterProps,
  buildSearchProps,
  SEARCH_DEBOUNCE_MS,
  shouldTrackSearch,
} from "../lib/browseSearch.js";
import { TUM_CATEGORY_LABELS } from "../lib/courseHelpers.js";
import { publishBrowseState, recallBrowseFilters, rememberBrowseFilters } from "../lib/guideHandoff.js";
import { t } from "../lib/i18n.js";
import { scopeRulesToTrack } from "../lib/scopeRules.js";
import { resolveSearchConfig } from "../lib/search/fields.js";
import { getActiveTenantSlug } from "../lib/tenant.js";
import {
  _aiInBrowse,
  _browseEcUpTo,
  _browseShelves,
  _hydratedRulesConfig,
  // biome-ignore lint/correctness/noUnusedImports: used in JSX map + placeholder below
  _isTUM,
  _moduleColumnsPage,
  TUM_MODULE_COLUMNS,
} from "../lib/tenantFlags.js";
import { bd, hd, P, T } from "../lib/theme.js";
import { trackEvent } from "../lib/track.js";
import { computePlanConstraints } from "../lib/validation.js";
import { AiSuggestionsBlock } from "./browse/AiSuggestionsBlock.jsx";
import { CustomCourseDialog } from "./browse/CustomCourseDialog.jsx";
import { FilterBar } from "./browse/FilterBar.jsx";
import { ResultList } from "./browse/ResultList.jsx";
import { Shelves } from "./browse/Shelves.jsx";
import { periodLabel } from "./cards/BrowseCard.jsx";

// Stable defaults for omitted props: a fresh Set/array per render would
// invalidate every memo keyed on them (useBrowseFit's in particular).
const NO_PASSED_CODES = new Set();
const NO_COMPLETED_CREDITS = [];
const NO_COLUMNS = [];

export const BrowseElectives = memo(function BrowseElectives({
  courses,
  plan,
  filterProfile,
  onFilterProfileToggle,
  track,
  profile,
  _isTUDelft,
  _isTUM,
  onAdd,
  // Adds a custom course (a module from another Master's programme) to the
  // plan. Optional: without it the "+ Custom course" control never renders, so
  // any caller that has not wired it simply does not offer the feature.
  onAddCustom = null,
  planLabel = "Plan A",
  // Stable panel identity for analytics (analytics-coverage-plan W3). This
  // component is rendered TWICE — the Plan A panel and the Plan B panel — and
  // without this every browse_searched/browse_filtered row from the two panels
  // would merge into one indistinguishable series.
  // Deliberately NOT derived from planLabel: that prop is already localised at
  // the call site (planLabel={t("Plan B")}), so it is "Plan B" in English and
  // "Plan B"/"Zweitplan" depending on src/i18n/de.js — a German student's rows
  // would land in a different bucket than an English student's for the same
  // panel. An opaque "a"/"b" cannot drift with a translation.
  panel = "a",
  // Codes the student has already passed, excluded from Browse entirely.
  // Always empty since the grade import was removed (2026-09-23).
  passedCodes = NO_PASSED_CODES,
  // The EC the student has already earned outside this plan, same array
  // App.jsx hands runValidation. Needed ONLY by the "What I still need"
  // gap list (#124 W5): computePlanConstraints adds these credits to the
  // category totals, so passing `[]` here would report a student as short
  // in a category they have already satisfied and send them shopping for
  // courses they do not need. `passedCodes` alone is not a substitute —
  // that is the 5th argument and carries no EC values.
  completedCredits = NO_COMPLETED_CREDITS,
  // The student's plan shape. `fQ` (the semester filter, and what gets handed
  // to mkPlanEntry as `targetQ`) is one of the STUDENT's own columns, while
  // `course.quarters` are CALENDAR slots — the two coincide only at offset 0.
  // Without these the filter matched a column against a slot, so a spring
  // student filtering "Q1" was shown September courses.
  periodCount = 4,
  offset = 0,
  // The student's own words about what they want out of the degree, assembled
  // in src/App.jsx from the "About You" answers (career goal, the selected
  // role's skills, the free-text detail, the skills box) as ONE
  // newline-separated string — issue #124 W7. Each line is tokenized
  // separately; see src/lib/browse/preference.js on why the newlines matter.
  // Empty string (the default) is the whole feature off: no toggle, no chips,
  // catalogue order exactly as before.
  preferenceText = "",
  // "Will it count?" (browse-relevance spec §6): built in App.jsx, null unless
  // the tenant's browseFit flag is on, and never passed to the Plan B panel.
  // Absent = no fit lines, no "Best fit": the panel renders as before.
  fitContext = null,
  // Keep the filters across closing and reopening Browse in this tab
  // (browse-relevance P2.4). App.jsx sets it on the Plan A panel when Browse
  // can close at all (not browseAlwaysOpen); off by default.
  rememberFilters = false,
  // "Popular in your track" counts, code -> peer count (issue #124 W6). Built
  // in App.jsx from /api/peer-stats and ALREADY filtered to the k>=3 anonymity
  // floor there; Browse only forwards it. Undefined for anonymous students and
  // for any tenant whose cohort is too small to clear the floor, in which case
  // every card simply renders no badge.
  peerCounts,
  // A ready-made AI question to drop into the search box — today only the
  // "Change structure" question from usePlanEdits, Plan A panel only. The box
  // IS the prompt for ✦ Suggest for me (AiSuggestButton.jsx), so this is how
  // that question reaches the AI now the accordion's refine input is gone.
  // Applied once, then handed back through onSeedConsumed(null) so closing and
  // reopening Browse does not re-apply a stale question. Absent by default.
  seedSearch = null,
  onSeedConsumed,
  // Study guide hand-off (06-spec §4.4, S-16), Plan A panel only. seedCodes
  // restricts the list to a shortlist sent from the guide, shown as one
  // removable chip; onSeedCodesCleared(null) is called when it is removed.
  // initialState is a saved { search, filters, scrollY } from before the
  // student followed a guide link; applied once, handed back like seedSearch.
  seedCodes = null,
  onSeedCodesCleared,
  initialState = null,
  onInitialStateConsumed,
}) {
  var [search, setSearch] = useState("");
  var panelRef = useRef(null);
  // The seed exactly as applied. Until the student edits it, it is not a
  // search they ran, so browse_searched skips it (see that effect below).
  var seededTextRef = useRef(null);
  useEffect(() => {
    if (!seedSearch) return;
    seededTextRef.current = seedSearch;
    setSearch(seedSearch);
    // The restructure dialog closes with Browse further down the page; a
    // silently pre-filled box off-screen is not a feature (0211d9c did the
    // same scroll + focus for the old refine input).
    var box = panelRef.current?.querySelector(".browse-filterbar input");
    if (box) {
      box.scrollIntoView?.({ behavior: "smooth", block: "center" });
      box.focus();
    }
    onSeedConsumed?.(null);
  }, [seedSearch, onSeedConsumed]);
  // Filters remembered from the last time this panel closed (browse-relevance
  // P2.4, rememberFilters): read once, as the INITIAL state, so the first
  // render is already filtered and no mount effect can race the save. A guide
  // hand-off (initialState) brings its own filters and wins.
  var [recalled] = useState(() =>
    panel === "a" && rememberFilters && !initialState ? recallBrowseFilters(getActiveTenantSlug()) : null
  );
  var [fQ, setFQ] = useState(recalled?.fQ ?? 0);
  var [fEC, setFEC] = useState(recalled?.fEC ?? 0);
  var [fAssess, setFAssess] = useState(recalled?.fAssess ?? "");
  var [fCat, setFCat] = useState(recalled?.fCat ?? "");
  var [filterPPD, setFilterPPD] = useState(recalled?.filterPPD ?? false);
  var [filterME, setFilterME] = useState(recalled?.filterME ?? false);
  var [filterAerospace, setFilterAerospace] = useState(recalled?.filterAerospace ?? false);
  var [fCol, setFCol] = useState(recalled?.fCol ?? "");
  // One place that sets all eight filters, for every "apply this whole state"
  // path (guide hand-off, a shelf's See all). Missing keys fall back to off.
  function applyFilterState(f) {
    setFQ(f.fQ ?? 0);
    setFEC(f.fEC ?? 0);
    setFCat(f.fCat ?? "");
    setFCol(f.fCol ?? "");
    setFAssess(f.fAssess ?? "");
    setFilterPPD(!!f.filterPPD);
    setFilterME(!!f.filterME);
    setFilterAerospace(!!f.filterAerospace);
  }
  // Progressive disclosure for the secondary filter pills (category/column/
  // EC/assessment) — search + quarter stay visible as the primary facets,
  // everything else collapses behind "Filters (N)" to cut the ~20-control
  // wall down to a scannable set. Collapsed by default; a restored filter
  // (rememberFilters, P2.4) still shows as the "Filters (N)" badge count.
  var [filtersOpen, setFiltersOpen] = useState(false);
  var [customOpen, setCustomOpen] = useState(false);

  // ── Level-0 preference ranking (issue #124 W7) ────────────────────────────
  // "For me" is ON by default whenever a profile exists — a student who filled
  // in "About You" already told us what they want, and making them ask again
  // for it here is the reason that answer has been dead data until now.
  //
  // It is a RANKING control, not a filter. It appears in neither
  // `activeHiddenFilterCount` nor `hasAnyActiveFilter`, and Reset deliberately
  // leaves it alone: "reset filters" must not silently change what the student
  // asked to be ranked by, and a re-order has nothing to reset from — the same
  // courses are on screen either way.
  var [forMe, setForMe] = useState(true);
  // Terms the student switched OFF, by term. A Set of strings rather than of
  // indices so the selection survives an "About You" edit that re-orders the
  // profile: switching "propulsion" off must keep it off.
  var [mutedTerms, setMutedTerms] = useState(() => new Set());
  // The inferred terms are a veto list, not a filter row, and an About You
  // answer routinely infers a dozen of them. Rendered inline they were the
  // widest thing on the panel at 390px and read as active filters hiding
  // courses, which is the opposite of what they do. Collapsed by default,
  // one toggle, nothing removed: the count on the toggle says how many terms
  // are steering the ranking, and opening it still allows vetoing any of them.
  var [termsOpen, setTermsOpen] = useState(false);

  var allPreferenceTerms = useMemo(() => preferenceTerms(preferenceText), [preferenceText]);
  // `rulesConfig.search.enabled` gates the whole feature: with ranked search
  // off there is no index to rank against, so the toggle must not render at
  // all and Browse behaves exactly as it does today (tum-sandbox is the live
  // tenant this applies to). Read through resolveSearchConfig rather than
  // re-deriving `enabled`, so there is one definition of what "on" means.
  var searchEnabled = resolveSearchConfig(_hydratedRulesConfig.search).enabled;
  var canRankByPreference = searchEnabled && allPreferenceTerms.length > 0;
  var activePreferenceTerms = useMemo(
    () => allPreferenceTerms.filter((term) => !mutedTerms.has(term)),
    [allPreferenceTerms, mutedTerms]
  );
  // A STRING, because it is a memo dependency inside useCourseSearch and an
  // array would be a fresh identity on every render.
  var activePreferenceQuery = canRankByPreference && forMe ? preferenceQuery(activePreferenceTerms) : "";

  function toggleTerm(term) {
    setMutedTerms((prev) => {
      var next = new Set(prev);
      if (next.has(term)) next.delete(term);
      else next.add(term);
      return next;
    });
  }

  // EC filter options derived from the courses actually browsable here (not yet
  // in the plan) rather than hardcoded — tenants' EC values differ (TUM
  // electives run 1-11 EC vs. TU Delft's 2-6). Courses already in the plan are
  // excluded so a compulsory course's EC (e.g. TUM's 30 EC thesis, pre-filled
  // at plan creation) doesn't surface as a filter option for nothing to match.
  // Fractional EC (e.g. 1.33/2.67 from a course split across quarters) is
  // excluded from the pill row — it's a per-quarter accounting artifact, not
  // a value students filter by, and clutters the otherwise whole-number range.
  var ecOptions = useMemo(() => {
    var planCodes = new Set(plan.map((p) => p.course.code));
    var excluded = _isTUDelft ? new Set([1, 6, 10]) : new Set();
    var distinct = Array.from(
      new Set(
        courses
          .filter((c) => !planCodes.has(c.code))
          .map((c) => c.ec)
          .filter((ec) => ec > 0 && Number.isInteger(ec) && !excluded.has(ec))
      )
    ).sort((a, b) => a - b);
    return [0, ...distinct];
  }, [courses, plan, _isTUDelft]);

  // SPO-2024 credit-bucket filter (TUM only) — each bucket carries its own
  // mandatory EC minimum (src/lib/tenantFlags.js TUM_CATEGORY_MINIMUMS), so
  // students need to browse one bucket at a time to track progress against
  // it. Options/order come from TUM_CATEGORY_LABELS; thesis is excluded since
  // it's auto-added to the plan at creation and never actually browsable here.
  var categoryOptions = useMemo(() => {
    var planCodes = new Set(plan.map((p) => p.course.code));
    var browsable = new Set(courses.filter((c) => !planCodes.has(c.code)).map((c) => c.category));
    // Master's modules are picked column-by-column on the dedicated Columns
    // page (config-gated) and locked on the planner — don't offer them here
    // as a browsable bucket once that flow is enabled for the tenant.
    return Object.keys(TUM_CATEGORY_LABELS).filter(
      (cat) => cat !== "thesis" && (cat !== "mastermodule" || !_moduleColumnsPage) && browsable.has(cat)
    );
  }, [courses, plan]);

  // Master-module columns (TUM only) — students filter Browse by the column a
  // module belongs to, not the module itself; runtime config wins, falls back
  // to the pre-hydration constant (mirrors moduleColumn() in courseHelpers.js).
  var _columns = _moduleColumnsPage ? _hydratedRulesConfig.moduleColumns || TUM_MODULE_COLUMNS : NO_COLUMNS;

  // The predicate body used to live inline here. It now lives in
  // src/lib/browse/filterPredicate.js (GitHub issue #124 W4) — a pure module
  // so the facet-pill counts below can run the EXACT same gate instead of a
  // second, driftable copy. `filters`/`filterCtx` are the two arguments that
  // module takes; memoized so computeFacetCounts (which calls the predicate
  // up to 5x per course) doesn't recompute on every unrelated render.
  var filters = useMemo(
    () => ({ fQ, fEC, fCat, fCol, fAssess, filterPPD, filterME, filterAerospace, filterProfile }),
    [fQ, fEC, fCat, fCol, fAssess, filterPPD, filterME, filterAerospace, filterProfile]
  );
  // What the student is LOOKING FOR, as one primitive. ResultList resets its
  // "show more" ceiling on this and nothing else.
  //
  // It has to be a string rather than the `filters` object above, and it has to
  // exclude `filterCtx`. `filterCtx` carries `plan`, so it changes every time a
  // course is added — and a reset keyed on anything plan-derived throws the
  // student back to the first 40 results for doing the single most common
  // thing this panel exists for. Changing the query or a filter is a new
  // intent and should reset; adding a course is not and must not.
  var resetKey = useMemo(
    () => JSON.stringify([search, fQ, fEC, fCat, fCol, fAssess, filterPPD, filterME, filterAerospace, filterProfile]),
    [search, fQ, fEC, fCat, fCol, fAssess, filterPPD, filterME, filterAerospace, filterProfile]
  );
  var filterCtx = useMemo(
    () => ({
      planCodes: new Set(plan.map((p) => p.course.code)),
      passedCodes,
      track,
      profile,
      _isTUM,
      periodCount,
      offset,
      ecUpTo: _browseEcUpTo,
    }),
    [plan, passedCodes, track, profile, _isTUM, periodCount, offset]
  );

  var seedSet = useMemo(() => (seedCodes?.length ? new Set(seedCodes) : null), [seedCodes]);
  var filt = useMemo(
    () => courses.filter((c) => (!seedSet || seedSet.has(c.code)) && matchesFilters(c, filters, filterCtx)),
    [courses, filters, filterCtx, seedSet]
  );

  // Guide hand-off: restore a saved Browse, and keep the current one where
  // DetailsBox can save it before leaving (lib/guideHandoff.js).
  // biome-ignore lint/correctness/useExhaustiveDependencies: applyFilterState only calls useState setters, which are stable; listing a per-render function would re-run the restore every render
  useEffect(() => {
    if (!initialState) return;
    setSearch(initialState.search || "");
    applyFilterState(initialState.filters || {});
    var y = initialState.scrollY;
    // After the restored list has rendered.
    if (y > 0) setTimeout(() => window.scrollTo?.(0, y), 0);
    onInitialStateConsumed?.(null);
  }, [initialState, onInitialStateConsumed]);
  // ...and written back when the panel unmounts, from a ref the publish
  // effect below keeps current, so a filter click costs no storage write.
  var lastFiltersRef = useRef(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: unmount-only save; panel and rememberFilters are fixed for a panel's lifetime
  useEffect(() => {
    if (panel !== "a" || !rememberFilters) return undefined;
    return () => {
      if (lastFiltersRef.current) rememberBrowseFilters(getActiveTenantSlug(), lastFiltersRef.current);
    };
  }, []);
  useEffect(() => {
    if (panel !== "a") return;
    var current = { fQ, fEC, fCat, fCol, fAssess, filterPPD, filterME, filterAerospace };
    lastFiltersRef.current = current;
    publishBrowseState({ search, filters: current });
  }, [panel, search, fQ, fEC, fCat, fCol, fAssess, filterPPD, filterME, filterAerospace]);

  // What the plan is still short of, for the "What I still need" button
  // (#124 W5). Browse deliberately does NOT compute this: every number comes
  // from the same validation layer the sidebar and the submission gate use,
  // so a filter that claims to close a requirement cannot disagree with the
  // requirement itself. FilterBar renders nothing when this yields no gaps.
  // Scoped to the student's track (IDE spec S4.1) so a DfI student is never
  // told to take IPD theme courses; a no-op for tenants whose rules name no
  // tracks.
  var planConstraints = useMemo(
    () =>
      computePlanConstraints(
        plan,
        scopeRulesToTrack(_hydratedRulesConfig, track),
        courses,
        completedCredits,
        passedCodes,
        periodCount
      ),
    [plan, track, courses, completedCredits, passedCodes, periodCount]
  );

  // Ranked search over every text field the tenant has, in every language it
  // has (§5). Falls back to the old name/code/tags substring match while the
  // index is still building and whenever the tenant has search switched off,
  // so this is never a dead box and the flag-off path is the same code.
  var searchOut = useCourseSearch(courses, search, {
    ..._hydratedRulesConfig.search,
    filtered: filt,
    preferenceQuery: activePreferenceQuery,
  });
  var shown = searchOut.results;
  var fitState = useBrowseFit({
    courses,
    context: panel === "a" ? fitContext : null,
    completedCredits,
    completedCodes: passedCodes,
    periodCount,
    offset,
    targetQ: fQ || undefined,
    firstCodes: shown.slice(0, 40).map((c) => c.code),
  });

  // Per-pill match counts (STEP 2, GitHub issue #124 W4) — each facet's own
  // filter is excluded from its OWN count (facetCounts.js), so a pill's
  // number answers "what would clicking this show", never "0" or "same as
  // now". `ecOptions`/`categoryOptions`/`_columns` are the tenant-specific
  // option lists already computed below/above; this module only counts
  // against them, it never re-derives tenant shape itself.
  //
  // With a query in the box the count runs over the courses the query matched
  // (still disjunctive: each facet ignores its own filter), because that is
  // what clicking a pill would show — 07 §5 S1.8. `matchedCourses` is null
  // with an empty box or a query that matched nothing, which keeps the
  // catalogue-wide counts for those two states.
  var facetPopulation = searchOut.matchedCourses || courses;
  var facetCounts = useMemo(
    () => computeFacetCounts(facetPopulation, filters, filterCtx, { ecOptions, categoryOptions, columns: _columns }),
    [facetPopulation, filters, filterCtx, ecOptions, categoryOptions, _columns]
  );

  // Count of active filters hidden behind the "Filters" disclosure (semester/
  // category/column/EC/assessment) — shown as a badge so a collapsed bar
  // doesn't hide the fact that filters are narrowing the results.
  var activeHiddenFilterCount = [fQ !== 0, fCat !== "", fCol !== "", fEC !== 0, fAssess !== ""].filter(Boolean).length;

  // All filters + search, for the reset button — separate from
  // activeHiddenFilterCount (which only tracks the collapsed pills).
  var hasAnyActiveFilter =
    activeHiddenFilterCount > 0 || !!search || filterPPD || filterME || filterAerospace || filterProfile;

  // Reason shelves (browse-relevance spec §7, P2.1): only on the untouched
  // view — empty box, no filter, no seeded list — so a shelf can never show a
  // course the list below would hide. Plan A only, behind browseShelves.
  var showShelves = _browseShelves && panel === "a" && !hasAnyActiveFilter && !seedSet;
  var shelves = useMemo(
    () =>
      showShelves
        ? buildShelves({
            list: shown,
            gaps: buildGapOptions(planConstraints, {
              categoryOptions,
              columns: _columns,
              ppdLabel: t("PPD"),
              totalLabel: t("Your plan"),
            }),
            matches: (c, filterState) => matchesFilters(c, filterState, filterCtx),
            ctx: filterCtx,
            preferenceActive: searchOut.preferenceActive,
            quarterHeadroom: planConstraints?.quarterHeadroom,
            peerCounts,
          })
        : [],
    [showShelves, shown, planConstraints, categoryOptions, _columns, filterCtx, searchOut.preferenceActive, peerCounts]
  );
  // "See all" applies the shelf's own filter state, exactly like a gap row in
  // FilterBar. Reported as the one facet it sets, with a value the server's
  // browse_filtered schema accepts (api/analytics.js BROWSE_FILTER_KEYS and
  // value pattern); "gap" and "column:KEY" are not.
  function applyShelf(shelf) {
    var s = shelf.filterState;
    if (s.fCol) markFilter("column", s.fCol);
    else if (s.fCat) markFilter("category", s.fCat);
    else if (s.filterPPD) markFilter("ppd", true);
    else markFilter("quarter", s.fQ);
    applyFilterState(s);
  }

  // ── Analytics (docs/archive/analytics-coverage-plan.md W3) ──────────────────
  // Latest render's result count + active facets, kept in a ref so the debounce
  // timer below can read them at FIRE time rather than closing over the values
  // from the render that started it. Updated in an effect (never during render)
  // and declared before the timer effect so React flushes it first on every
  // commit — a timer can only fire long after both have run.
  var latestRef = useRef({ resultCount: 0, matchCount: 0, rescueCount: 0, filtersActive: [] });
  // ResultList's own view state (#124 W9), pushed up here rather than lifted
  // down there — see the reporting effect in ResultList.jsx for why. A ref for
  // the same reason latestRef is one: this value is only ever read at debounce
  // fire time, and holding it in state would re-render both panels on every
  // sort change and every "Show 40 more" click for no visible benefit.
  // Seeded with ResultList's own initial state so a row fired before the child
  // has reported once still carries the truth rather than a guess.
  var viewStateRef = useRef({ sortMode: SORT_MODES.BEST_MATCH, resultCapHit: false });
  // Stable identity: it is a dependency of the child's reporting effect, and a
  // fresh function each render would re-run that effect on every keystroke.
  var reportViewState = useCallback((next) => {
    viewStateRef.current = next;
  }, []);
  useEffect(() => {
    latestRef.current = {
      // What was actually rendered...
      resultCount: shown.length,
      // ...and what the QUERY matched before the filters ran. The pair is what
      // keeps the zero-result free-text log honest (§9): result_count 0 with
      // match_count > 0 is a filter event, not a hole in the catalogue, and
      // buildSearchProps drops the raw query string on exactly that basis.
      matchCount: searchOut.matchCount,
      // The "Closest courses" list ResultList renders when nothing matched.
      rescueCount: searchOut.rescueResults.length,
      mode: searchOut.mode,
      // Whether the "For me" ranking actually permuted this result set (#124
      // W9). Read from the hook, not from `forMe`: the toggle can be ON while
      // the profile produced no scoring terms at all, in which case nothing was
      // re-ordered and calling the row "preference" would be a lie. The hook
      // sets this from `preference.scores.size > 0`, which is the re-order
      // itself rather than the intent to re-order.
      preferenceActive: searchOut.preferenceActive,
      filtersActive: activeFilterKeys({
        fQ,
        fEC,
        fCat,
        fCol,
        fAssess,
        filterPPD,
        filterME,
        filterAerospace,
        filterProfile,
      }),
    };
  });

  // browse_searched — debounced 500 ms.
  // Depends on `search` ONLY. A filter change must not re-arm this timer:
  // browse_filtered already reports that, and re-firing here would double-count
  // every filter click as a search. The cleanup clears the pending timer on
  // every keystroke (which is what makes it a debounce) AND on unmount, so a
  // rapid type-then-close-the-panel cannot fire into a dead component.
  useEffect(() => {
    if (!shouldTrackSearch(search) || search === seededTextRef.current) return;
    var id = setTimeout(() => {
      trackEvent(
        "browse_searched",
        buildSearchProps({
          query: search,
          resultCount: latestRef.current.resultCount,
          matchCount: latestRef.current.matchCount,
          rescueCount: latestRef.current.rescueCount,
          mode: latestRef.current.mode,
          preferenceActive: latestRef.current.preferenceActive,
          filtersActive: latestRef.current.filtersActive,
          sortMode: viewStateRef.current.sortMode,
          resultCapHit: viewStateRef.current.resultCapHit,
          panel,
        })
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [search, panel]);

  // browse_filtered — fired from an effect, not from the click handler, because
  // result_count has to be the count AFTER the new filter applies and at click
  // time the state has not updated yet. Each control records WHAT it changed
  // into this ref; the effect below sees the re-render the change caused and
  // emits one event with the fresh count. Diffing the filter state instead
  // would misreport the two controls that legitimately change two values at
  // once (the TU Delft PPD/ME pair, and Reset).
  //
  // The effect keys off an explicit tick rather than off the filter state
  // itself. Keying off the state would break on a click that does not change
  // it — clicking "All" when the category filter is already "All" re-renders
  // nothing, so the pending record would survive and then be emitted by the
  // NEXT unrelated re-render (a keystroke), reporting a filter the student
  // never applied together with a search's result count. The tick guarantees
  // exactly one commit, and therefore exactly one event, per click.
  var pendingFilterRef = useRef(null);
  var [filterTick, setFilterTick] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the tick is the whole mechanism. shown.length and panel are read at effect time on purpose — adding them as deps would re-fire this on every search keystroke, and dropping filterTick would stop it firing at all.
  useEffect(() => {
    var pending = pendingFilterRef.current;
    if (!pending) return; // mount, and any re-render a filter click did not cause
    pendingFilterRef.current = null;
    // shown.length is read here, i.e. after the commit that applied both the
    // filter setter and this tick — it is the count the student can actually
    // see, which with a query active is post-filter AND post-search.
    trackEvent("browse_filtered", buildFilterProps({ ...pending, resultCount: shown.length, panel }));
  }, [filterTick]);

  function markFilter(filter, value) {
    pendingFilterRef.current = { filter, value };
    setFilterTick((n) => n + 1);
  }

  function resetAllFilters() {
    // One event for the whole reset, not one per facet cleared.
    markFilter("reset", "all");
    setSearch("");
    setFQ(0);
    setFEC(0);
    setFAssess("");
    setFCat("");
    setFilterPPD(false);
    setFilterME(false);
    setFilterAerospace(false);
    setFCol("");
    if (filterProfile) onFilterProfileToggle();
  }

  const panelBody = (
    <div
      ref={panelRef}
      className="browse-panel"
      style={{ background: P.card, borderRadius: T.rCard, padding: 18, border: `1.5px solid ${P.border}` }}
    >
      <h3 style={{ fontSize: 16, fontWeight: 700, color: P.navy, margin: "0 0 4px", fontFamily: hd }}>
        {t("Browse Electives")}
      </h3>
      <p style={{ fontSize: 12, color: P.text2, margin: "0 0 8px", fontFamily: bd }}>
        {t("Adding to {plan}.", { plan: planLabel }) +
          " " +
          t("Searches names, codes, tags and course descriptions. Typos are fine.")}
      </p>

      <FilterBar
        planConstraints={planConstraints}
        search={search}
        setSearch={setSearch}
        _isTUDelft={_isTUDelft}
        _isTUM={_isTUM}
        filterPPD={filterPPD}
        setFilterPPD={setFilterPPD}
        filterME={filterME}
        setFilterME={setFilterME}
        filterProfile={filterProfile}
        onFilterProfileToggle={onFilterProfileToggle}
        filterAerospace={filterAerospace}
        setFilterAerospace={setFilterAerospace}
        filtersOpen={filtersOpen}
        setFiltersOpen={setFiltersOpen}
        activeHiddenFilterCount={activeHiddenFilterCount}
        hasAnyActiveFilter={hasAnyActiveFilter}
        resetAllFilters={resetAllFilters}
        markFilter={markFilter}
        fQ={fQ}
        setFQ={setFQ}
        categoryOptions={categoryOptions}
        fCat={fCat}
        setFCat={setFCat}
        _columns={_columns}
        fCol={fCol}
        setFCol={setFCol}
        ecOptions={ecOptions}
        ecUpTo={_browseEcUpTo}
        fEC={fEC}
        setFEC={setFEC}
        fAssess={fAssess}
        setFAssess={setFAssess}
        facetCounts={facetCounts}
        onOpenCustom={
          onAddCustom
            ? () => {
                trackEvent("custom_course_opened", { panel });
                setCustomOpen(true);
              }
            : null
        }
      />

      {onAddCustom && (
        <CustomCourseDialog
          open={customOpen}
          onClose={() => setCustomOpen(false)}
          onAdd={(course, q) => {
            trackEvent("custom_course_added", { panel, ec: course.ec, span: course.span });
            onAddCustom(course, q);
          }}
          plan={plan}
          periodCount={periodCount}
          offset={offset}
        />
      )}

      {/* A shortlist sent from the study guide narrows the list; one chip, one
          tap to go back to the whole catalogue. */}
      {seedSet && (
        <div style={{ margin: "8px 0 0" }}>
          <button
            type="button"
            onClick={() => onSeedCodesCleared?.(null)}
            aria-label={`${t("Shortlist ({n})", { n: seedSet.size })}, ${t("Show all courses")}`}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "0 14px",
              minHeight: 44,
              borderRadius: T.rSm,
              border: `2px solid ${P.cyan}`,
              background: P.cyan,
              color: P.card,
              fontSize: 11,
              fontWeight: 700,
              cursor: "pointer",
              fontFamily: bd,
            }}
          >
            {t("Shortlist ({n})", { n: seedSet.size })}
            <span aria-hidden="true">×</span>
          </button>
        </div>
      )}

      {/* Preference ranking (issue #124 W7). Its own row rather than a control
          inside FilterBar, because it is not a filter and must not read as
          one: nothing here changes WHICH courses are listed, only the order
          they are listed in. It sits directly under the filter row so it still
          reads as part of the same control cluster.
          Absent entirely when the tenant has ranked search off — there is no
          index to rank against, so a toggle would be a dead control. */}
      {canRankByPreference && (
        <div style={{ margin: "8px 0 0" }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              onClick={() => setForMe(!forMe)}
              aria-pressed={forMe}
              title={t("Rank results by your About You answers. Nothing is hidden.")}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "0 14px",
                height: 36,
                minHeight: 44,
                borderRadius: T.rSm,
                border: forMe ? `2px solid ${P.cyan}` : `1.5px solid ${P.border}`,
                background: forMe ? P.cyan : P.card,
                color: forMe ? P.card : P.text2,
                fontSize: 11,
                fontWeight: 700,
                cursor: "pointer",
                fontFamily: bd,
              }}
            >
              {t("For me")}
            </button>
            {/* Every inferred term, switchable one by one — the student can see
                exactly what the ranking is reading and veto any of it. Muted
                terms stay on screen (struck through) rather than disappearing,
                so switching one back on is possible. */}
            {forMe && (
              <button
                type="button"
                onClick={() => setTermsOpen(!termsOpen)}
                aria-expanded={termsOpen}
                style={{
                  padding: "0 12px",
                  height: 28,
                  minHeight: 44,
                  borderRadius: T.rSm,
                  border: "none",
                  background: "transparent",
                  color: P.text3,
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: "pointer",
                  fontFamily: bd,
                  textDecoration: "underline",
                  textUnderlineOffset: 2,
                }}
              >
                {termsOpen ? t("Hide terms") : t("Show terms ({n})", { n: allPreferenceTerms.length })}
              </button>
            )}
            {forMe &&
              termsOpen &&
              allPreferenceTerms.map((term) => {
                var muted = mutedTerms.has(term);
                return (
                  <button
                    key={term}
                    type="button"
                    onClick={() => toggleTerm(term)}
                    aria-pressed={!muted}
                    title={t("Switch this term off or on")}
                    style={{
                      padding: "0 12px",
                      height: 28,
                      minHeight: 44,
                      borderRadius: T.rPill,
                      border: `1.5px solid ${muted ? P.border : P.cyanMd}`,
                      background: muted ? "transparent" : P.cyanLt,
                      color: muted ? P.text2 : P.cyanDk,
                      textDecoration: muted ? "line-through" : "none",
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: "pointer",
                      fontFamily: bd,
                    }}
                  >
                    {term}
                  </button>
                );
              })}
          </div>
          {forMe && (
            <p style={{ fontSize: 12, color: P.text3, fontFamily: bd, margin: "6px 0 0" }}>
              {t("Ranked by your goals. No course is hidden.")}
            </p>
          )}
        </div>
      )}

      {/* AI suggestions live here once the tenant opts in: between the filters
          and the results, so a suggestion is just a Browse card with the Add
          button the student already uses. Plan A only — Plan B keeps its own AI
          block inside the Configure overlay, and `panel` is the one prop that
          already tells the two instances apart. Both flags are read at render
          time; the block renders nothing until the student has actually asked. */}
      {_aiInBrowse && panel === "a" && (
        <AiSuggestionsBlock
          courses={courses}
          plan={plan}
          periodCount={periodCount}
          offset={offset}
          peerCounts={peerCounts}
        />
      )}

      {shelves.length > 0 && (
        <Shelves
          shelves={shelves}
          onAdd={(c, shelf) =>
            // A "Fits {semester} with room" tile adds into that semester, the
            // one the shelf named; every other tile places like the list.
            onAdd(
              c,
              c.category === "mastermodule" ? "module-column" : undefined,
              shelf.title === "room" ? shelf.period : undefined
            )
          }
          onSeeAll={applyShelf}
          labelPeriod={(q) => periodLabel(q, periodCount, offset)}
        />
      )}

      <ResultList
        shown={shown}
        searchOut={searchOut}
        search={search}
        onAdd={onAdd}
        plan={plan}
        courses={courses}
        fQ={fQ}
        setFQ={setFQ}
        periodCount={periodCount}
        offset={offset}
        markFilter={markFilter}
        resetKey={resetKey}
        peerCounts={peerCounts}
        onViewState={reportViewState}
        fits={fitState?.fits}
        fitOrder={fitState?.orderFits || null}
        fitEnabled={!!fitState}
      />
    </div>
  );
  // Plan B renders this SAME component with panel="b". Giving that subtree a
  // null AI context makes every AI control inside it inert — the ✦ button lives
  // in FilterBar, which cannot tell the two panels apart and must not grow a
  // prop to learn. Plan B keeps its own AI block in the Configure overlay, and
  // an ask fired from here would have written Plan A.
  return panel === "a" ? panelBody : <AiSuggestionsProvider value={null}>{panelBody}</AiSuggestionsProvider>;
});
