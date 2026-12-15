// Active-filter chips (06-spec §4.2). The only P.brandFill fills on the page
// (DESIGN.md: every active filter chip uses the same brand fill). nowrap
// horizontal scroll on phone via .sg-chips (index.html).

import { t } from "../../lib/i18n.js";
import { FACETS } from "../../lib/studyguide/facets.js";
import { bd, P, T } from "../../lib/theme.js";
import { facetValueLabel } from "./facetLabels.js";
import { ghostButtonStyle } from "./GuideParts.jsx";

const chipStyle = {
  flexShrink: 0,
  minHeight: 44,
  padding: "0 14px",
  borderRadius: T.rPill,
  border: "none",
  color: "#fff",
  fontFamily: bd,
  fontSize: 13,
  fontWeight: 600,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

export function FilterChips({ filters, onRemove, onClearAll, trackNames }) {
  const chips = FACETS.flatMap((facet) => (filters[facet] || []).map((value) => ({ facet, value })));
  if (!chips.length) return null;
  return (
    <div className="sg-chips" style={{ margin: "8px 0" }}>
      {chips.map(({ facet, value }) => {
        const label = facetValueLabel(facet, value, trackNames);
        return (
          <button
            key={`${facet}:${value}`}
            type="button"
            aria-label={t("Remove filter: {label}", { label })}
            onClick={() => onRemove(facet, value)}
            // brandFill read at render: applyBranding() mutates P after import.
            style={{ ...chipStyle, background: P.brandFill }}
          >
            {label} <span aria-hidden="true">×</span>
          </button>
        );
      })}
      <button
        type="button"
        onClick={onClearAll}
        style={{ ...ghostButtonStyle(), flexShrink: 0, border: "none", background: "transparent", color: P.cyanDk }}
      >
        {t("Clear all")}
      </button>
    </div>
  );
}
