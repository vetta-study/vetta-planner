// The zero-results card per rank.js verdict (06-spec §5.4). A centred white
// card, not ResultList's 12px line:
//   FILTERED_OUT / NO_QUERY_FILTERED → "No courses match these filters" with
//     up to 3 "Remove '{label}' · {n} courses" ghosts + "Clear all filters";
//   RESCUE_RESULTS → "Nothing found for '{q}'", "Did you mean …?", the ≤5
//     rescue rows, "Browse by track";
//   RESCUE_EMPTY → "Nothing found for '{q}'" + "Browse by track" only.

import { Link } from "react-router-dom";
import { t } from "../../lib/i18n.js";
import { EMPTY_STATE_VERDICT } from "../../lib/search/rank.js";
import { courseHref, guideHref } from "../../lib/studyguide/paths.js";
import { P } from "../../lib/theme.js";
import { facetValueLabel } from "./facetLabels.js";
import { ghostButtonStyle, StateCard } from "./GuideParts.jsx";

const linkButtonStyle = {
  border: "none",
  background: "none",
  padding: 0,
  minHeight: 44,
  color: P.cyanDk,
  cursor: "pointer",
  fontSize: 14,
};

function isFilteredOut(verdict) {
  return verdict === EMPTY_STATE_VERDICT.FILTERED_OUT || verdict === EMPTY_STATE_VERDICT.NO_QUERY_FILTERED;
}

function FilteredOutCard({ removals, onRemove, onClearAll, trackNames }) {
  return (
    <StateCard
      title={t("No courses match these filters")}
      action={
        <div style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "center" }}>
          {removals.map((r) => (
            <button
              key={`${r.facet}:${r.value}`}
              type="button"
              style={ghostButtonStyle()}
              onClick={() => onRemove(r.facet, r.value)}
            >
              {t("Remove '{label}' · {n} courses", {
                label: facetValueLabel(r.facet, r.value, trackNames),
                n: r.count,
              })}
            </button>
          ))}
          <button type="button" onClick={onClearAll} style={linkButtonStyle}>
            {t("Clear all filters")}
          </button>
        </div>
      }
    />
  );
}

function RescueList({ rescue, nameOf, onSearch, slug }) {
  if (!rescue.length) return null;
  const term = nameOf(rescue[0]);
  return (
    <>
      <p style={{ margin: "0 0 8px", fontSize: 14 }}>
        <button type="button" onClick={() => onSearch(term)} style={{ ...linkButtonStyle, textAlign: "left" }}>
          {t("Did you mean {term}?", { term })}
        </button>
      </p>
      <ul style={{ margin: "0 0 12px", padding: 0, listStyle: "none" }} aria-label={t("Closest courses")}>
        {rescue.map((row) => (
          <li key={row.code} style={{ padding: "4px 0" }}>
            <Link to={courseHref(slug, row.code)} style={{ color: P.ink }}>
              <span className="tum-num" style={{ color: P.text2, marginRight: 6 }}>
                {row.code}
              </span>
              {nameOf(row)}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

export function ZeroResults({
  verdict,
  q,
  removals,
  rescue,
  onRemove,
  onClearAll,
  onSearch,
  trackNames,
  nameOf,
  slug,
}) {
  if (isFilteredOut(verdict)) {
    return <FilteredOutCard removals={removals} onRemove={onRemove} onClearAll={onClearAll} trackNames={trackNames} />;
  }
  const withRescue = verdict === EMPTY_STATE_VERDICT.RESCUE_RESULTS;
  return (
    <StateCard
      title={t("Nothing found for '{q}'", { q })}
      action={
        <div style={{ textAlign: "left" }}>
          {withRescue ? <RescueList rescue={rescue} nameOf={nameOf} onSearch={onSearch} slug={slug} /> : null}
          <div style={{ textAlign: "center" }}>
            <Link to={guideHref(slug)} style={{ color: P.cyanDk, fontSize: 14 }}>
              {t("Browse by track")}
            </Link>
          </div>
        </div>
      }
    />
  );
}
