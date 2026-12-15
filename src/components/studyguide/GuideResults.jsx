// Results (06-spec §2.4, §4.2, §5.3-5.4). Layout only: the derivation lives
// in hooks/studyguide/useGuideResults.js, the facets in GuideFacets.jsx, the
// chips in FilterChips.jsx and the empty states in ZeroResults.jsx.

import { useRef, useState } from "react";
import { useGuideResults } from "../../hooks/studyguide/useGuideResults.js";
import { useGuideView } from "../../hooks/studyguide/useGuideView.js";
import { localizeEntity, t } from "../../lib/i18n.js";
import { lecturerMatchFor } from "../../lib/studyguide/lecturerMatch.js";
import { bd, hd, P, T } from "../../lib/theme.js";
import { FilterChips } from "./FilterChips.jsx";
import { FilterSheet } from "./FilterSheet.jsx";
import { countsTowardLabel } from "./facetLabels.js";
import { GuideFacets } from "./GuideFacets.jsx";
import { AcademicYearLine, GuideErrorState, GuideSpinner, ghostButtonStyle, useGuide } from "./GuideParts.jsx";
import { GuideResultRow } from "./GuideResultRow.jsx";
import { GuideSearchBox } from "./GuideSearchBox.jsx";
import { ZeroResults } from "./ZeroResults.jsx";

const nameOf = (row) => localizeEntity(row, ["name"]).name;

const selectStyle = {
  minHeight: 36,
  borderRadius: T.rBtn,
  border: `1px solid ${P.border}`,
  background: P.card,
  fontFamily: bd,
  fontSize: 13,
  color: P.text,
  padding: "0 8px",
};

function ResultsToolbar({ count, sort, onSort }) {
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: 8,
        alignItems: "center",
        justifyContent: "space-between",
        margin: "4px 0 10px",
      }}
    >
      <p role="status" style={{ margin: 0, fontSize: 13, color: P.text2, fontFamily: bd }}>
        {count === 1 ? t("1 course") : t("{n} courses", { n: count })}
      </p>
      <label style={{ fontSize: 13, color: P.text2, fontFamily: bd, display: "flex", alignItems: "center", gap: 6 }}>
        {t("Sorted by")}
        <select value={sort} onChange={(e) => onSort(e.target.value)} style={selectStyle}>
          <option value="programme">{t("Programme order")}</option>
          <option value="relevance">{t("Relevance")}</option>
        </select>
      </label>
    </div>
  );
}

function ResultList({ r, shortlist }) {
  return (
    <ul style={{ margin: 0, padding: 0 }}>
      {r.filtered.map((row) => (
        <GuideResultRow
          key={row.code}
          row={row}
          name={nameOf(row)}
          snippet={r.q ? r.search.snippetFor(row) : null}
          lecturerMatch={lecturerMatchFor(row, r.q)}
          countsToward={countsTowardLabel(row)}
          slots={r.slots}
          shortlisted={shortlist.codes.includes(row.code)}
          onToggleShortlist={shortlist.toggle}
        />
      ))}
    </ul>
  );
}

function ResultsBody({ r, slug, shortlist, facets }) {
  return (
    <div className="sg-results">
      <aside className="sg-facets-col" aria-label={t("Filter")}>
        {facets}
      </aside>
      <div>
        <ResultsToolbar count={r.statusCount} sort={r.effectiveSort} onSort={(sort) => r.setUrl({ sort })} />
        {r.filtered.length ? (
          <ResultList r={r} shortlist={shortlist} />
        ) : (
          <ZeroResults
            verdict={r.verdict}
            q={r.q}
            removals={r.removals}
            rescue={r.search.rescueResults}
            onRemove={r.remove}
            onClearAll={r.clearAll}
            onSearch={r.searchFor}
            trackNames={r.trackNames}
            nameOf={nameOf}
            slug={slug}
          />
        )}
      </div>
    </div>
  );
}

export function GuideResults() {
  const { slug, tenant, index, shortlist } = useGuide();
  const r = useGuideResults({ index, tracks: tenant.tracks });
  const [sheetOpen, setSheetOpen] = useState(false);
  const filterButtonRef = useRef(null);
  useGuideView("results");

  const facetsFor = (idPrefix) => (
    <GuideFacets
      options={r.options}
      counts={r.counts}
      filters={r.filters}
      onToggle={r.toggle}
      trackNames={r.trackNames}
      idPrefix={idPrefix}
    />
  );

  return (
    <>
      <h1 tabIndex={-1} style={{ margin: 0, fontFamily: hd, fontSize: 22, fontWeight: 700, color: P.ink }}>
        {t("Study guide")}
      </h1>
      <GuideSearchBox key={r.q} initial={r.q} rows={r.rows} slug={slug} />
      <AcademicYearLine />
      <FilterChips filters={r.filters} onRemove={r.remove} onClearAll={r.clearAll} trackNames={r.trackNames} />
      {index.status === "loading" ? <GuideSpinner /> : null}
      {index.status !== "loading" && index.status !== "ready" ? (
        <GuideErrorState status={index.status} onRetry={index.retry} />
      ) : null}
      {index.status === "ready" ? (
        <ResultsBody r={r} slug={slug} shortlist={shortlist} facets={facetsFor("sg-f")} />
      ) : null}
      <div className="sg-mobile-bar" style={{ background: T.chromeBg, borderTop: `1px solid ${P.borderMd}` }}>
        <button
          ref={filterButtonRef}
          type="button"
          style={{ ...ghostButtonStyle(), width: "100%" }}
          onClick={() => setSheetOpen(true)}
        >
          {r.nFilters ? t("Filter · {n}", { n: r.nFilters }) : t("Filter")}
        </button>
      </div>
      {sheetOpen ? (
        <FilterSheet
          onClose={() => {
            setSheetOpen(false);
            filterButtonRef.current?.focus();
          }}
          onReset={r.clearAll}
          resultCount={r.filtered.length}
        >
          {facetsFor("sg-fs")}
        </FilterSheet>
      ) : null}
    </>
  );
}
