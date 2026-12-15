// Everything the results page derives (06-spec §4.2 GuideResults, §5.3-5.4,
// §8), kept out of the component so it stays a layout. Search runs through
// the ONE shared engine (useCourseSearch, src/lib/search/*): no second index,
// no second ranking. Facet counts are query-aware (07 S1.8): they count the
// query's hits, each facet ignoring its own selection. State lives in the
// URL (R4), so Back and shared links work.

import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { localizeEntity } from "../../lib/i18n.js";
import { EMPTY_STATE_VERDICT, emptyStateVerdict } from "../../lib/search/rank.js";
import { trackGuideFilter, trackGuideSearch, trackGuideZeroResults } from "../../lib/studyguide/analytics.js";
import {
  activeFilterCount,
  computeGuideFacetCounts,
  EMPTY_FILTERS,
  FACETS,
  facetOptions,
  filterRemovals,
  matchesGuideFilters,
} from "../../lib/studyguide/facets.js";
import { buildGuideSearch, parseGuideUrl } from "../../lib/studyguide/urlState.js";
import { _hydratedDisplayConfig, _hydratedRulesConfig } from "../../lib/tenantFlags.js";
import { useCourseSearch } from "../useCourseSearch.js";

function useDebounced(value, ms) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/** Track code → localised name, and the tenant's track order. */
function useTrackNames(tracks) {
  return useMemo(() => {
    const list = Array.isArray(tracks) ? tracks : [];
    return {
      trackNames: new Map(list.map((tr) => [tr.code, localizeEntity(tr, ["name"]).name || tr.name])),
      trackOrder: list.map((tr) => tr.code),
    };
  }, [tracks]);
}

function useFilteredRows(hits, rows, filters, sort) {
  return useMemo(() => {
    const list = hits.filter((r) => matchesGuideFilters(r, filters));
    if (sort !== "programme" || !rows) return list;
    const pos = new Map(rows.map((r, i) => [r.code, i]));
    return [...list].sort((a, b) => pos.get(a.code) - pos.get(b.code));
  }, [hits, filters, sort, rows]);
}

function useFacetOptions(rows, trackOrder, slots) {
  return useMemo(
    () => Object.fromEntries(FACETS.map((f) => [f, facetOptions(rows || [], f, { trackOrder, slotCount: slots })])),
    [rows, trackOrder, slots]
  );
}

function useFilterActions({ q, filters, sort }) {
  const navigate = useNavigate();
  const setUrl = (next) => navigate({ search: buildGuideSearch({ q, filters, sort, ...next }) }, { replace: true });
  const without = (facet, value) => ({ ...filters, [facet]: filters[facet].filter((v) => v !== value) });
  return {
    setUrl,
    toggle(facet, value) {
      const on = filters[facet].includes(value);
      trackGuideFilter(facet, on ? "remove" : "add");
      setUrl({ filters: on ? without(facet, value) : { ...filters, [facet]: [...filters[facet], value] } });
    },
    remove(facet, value) {
      trackGuideFilter(facet, "remove");
      setUrl({ filters: without(facet, value) });
    },
    clearAll() {
      for (const f of FACETS) if (filters[f].length) trackGuideFilter(f, "clear");
      setUrl({ filters: EMPTY_FILTERS });
    },
    searchFor(term) {
      setUrl({ q: term, filters: EMPTY_FILTERS });
    },
  };
}

// studyguide_search / studyguide_zero_results once the result settles
// (800 ms idle), once per query/filter state. The latest values are read
// through a ref so the effect depends on the settled key alone.
function useSettledAnalytics(snapshot) {
  const settledKey = useDebounced(snapshot.key, 800);
  const latest = useRef(snapshot);
  latest.current = snapshot;
  useEffect(() => {
    const s = latest.current;
    if (!settledKey || s.key !== settledKey || !s.ready || (!s.q && !s.nFilters)) return;
    if (s.q) {
      trackGuideSearch({
        q: s.q,
        resultCount: s.resultCount,
        matchCount: s.matchCount,
        usedFuzzy: s.usedFuzzy,
        hasFilters: s.nFilters > 0,
      });
    }
    if (s.resultCount === 0) {
      const filteredOut =
        s.verdict === EMPTY_STATE_VERDICT.FILTERED_OUT || s.verdict === EMPTY_STATE_VERDICT.NO_QUERY_FILTERED;
      trackGuideZeroResults({ q: s.q, verdict: filteredOut ? "filtered_out" : "no_match", hasFilters: s.nFilters > 0 });
    }
  }, [settledKey]);
}

export function useGuideResults({ index, tracks }) {
  const location = useLocation();
  const { q, filters, sort } = useMemo(() => parseGuideUrl(location.search), [location.search]);
  const rows = index.status === "ready" ? index.data.courses : null;
  const search = useCourseSearch(rows || [], q, { enabled: true, weights: _hydratedRulesConfig?.search?.weights });
  const { trackNames, trackOrder } = useTrackNames(tracks);
  const slots = _hydratedDisplayConfig?.termScheme?.count || 4;
  const effectiveSort = sort || (q ? "relevance" : "programme");

  const hits = search.results;
  const filtered = useFilteredRows(hits, rows, filters, effectiveSort);
  const counts = useMemo(() => computeGuideFacetCounts(hits, filters), [hits, filters]);
  const options = useFacetOptions(rows, trackOrder, slots);
  const { verdict } = emptyStateVerdict({
    hasQuery: !!q,
    matchCount: q ? search.matchCount : (rows || []).length,
    filteredCount: filtered.length,
    rescueCount: search.rescueResults.length,
  });
  const nFilters = activeFilterCount(filters);
  const actions = useFilterActions({ q, filters, sort });
  const statusCount = useDebounced(filtered.length, 500);

  useSettledAnalytics({
    key: `${location.search}|${index.status}`,
    ready: index.status === "ready",
    q,
    nFilters,
    resultCount: filtered.length,
    matchCount: search.matchCount,
    usedFuzzy: search.mode === "rescue",
    verdict,
  });

  return {
    q,
    filters,
    rows,
    hits,
    filtered,
    // Only computed when the list is empty: it re-filters once per active value.
    removals: filtered.length ? [] : filterRemovals(hits, filters),
    counts,
    options,
    verdict,
    nFilters,
    slots,
    trackNames,
    effectiveSort,
    search,
    statusCount,
    ...actions,
  };
}
