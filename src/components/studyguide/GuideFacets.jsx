// Facet checkboxes (06-spec §4.2 GuideFacets, §5.3). Native fieldset/legend;
// the whole row is the hit area (44px). A zero-count value is aria-disabled
// and greyed but stays focusable, so focus is never trapped or lost (R1, R2).

import { t } from "../../lib/i18n.js";
import { FACETS } from "../../lib/studyguide/facets.js";
import { bd, hd, P } from "../../lib/theme.js";
import { FACET_TITLES, facetValueLabel } from "./facetLabels.js";

function FacetOption({ facet, value, count, checked, onToggle, trackNames, idPrefix }) {
  const disabled = count === 0 && !checked;
  const id = `${idPrefix}-${facet}-${value}`;
  return (
    <label
      htmlFor={id}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        minHeight: 44,
        cursor: disabled ? "default" : "pointer",
        color: disabled ? P.text3 : P.text,
        fontSize: 14,
        fontFamily: bd,
      }}
    >
      <input
        id={id}
        type="checkbox"
        checked={checked}
        aria-disabled={disabled ? "true" : undefined}
        onChange={() => {
          if (!disabled) onToggle(facet, value);
        }}
        style={{ width: 18, height: 18, accentColor: P.brandFill, margin: 0 }}
      />
      <span style={{ flex: "1 1 auto" }}>{facetValueLabel(facet, value, trackNames)}</span>
      <span className="tum-num" style={{ fontSize: 12, color: P.text3 }}>
        {count}
      </span>
    </label>
  );
}

function FacetGroup({ facet, options, counts, selected, onToggle, trackNames, idPrefix = "sg-f" }) {
  if (!options?.length) return null;
  return (
    <fieldset style={{ border: "none", margin: "0 0 16px", padding: 0, minWidth: 0 }}>
      <legend style={{ fontFamily: hd, fontSize: 13, fontWeight: 700, color: P.ink, marginBottom: 6, padding: 0 }}>
        {t(FACET_TITLES[facet])}
      </legend>
      {options.map((value) => (
        <FacetOption
          key={value}
          facet={facet}
          value={value}
          count={counts?.[value] || 0}
          checked={selected.includes(value)}
          onToggle={onToggle}
          trackNames={trackNames}
          idPrefix={idPrefix}
        />
      ))}
    </fieldset>
  );
}

/**
 * Every visible facet, in FACETS order. Facets with no options render nothing.
 * `idPrefix` keeps ids unique while the sheet copy and the column copy coexist.
 */
export function GuideFacets({ options, counts, filters, onToggle, trackNames, idPrefix }) {
  return FACETS.map((facet) => (
    <FacetGroup
      key={facet}
      facet={facet}
      options={options[facet]}
      counts={counts[facet]}
      selected={filters[facet]}
      onToggle={onToggle}
      trackNames={trackNames}
      idPrefix={idPrefix}
    />
  ));
}
