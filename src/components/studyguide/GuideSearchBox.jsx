// The guide's search box (06-spec §4.2 GuideSearchBox, §5.4). Submit goes to
// the results page (?q=); a unique exact-code hit goes straight to that
// course (R17). A <search> landmark wraps the form (biome useSemanticElements).

import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { t } from "../../lib/i18n.js";
import { trackGuideSearch } from "../../lib/studyguide/analytics.js";
import { courseHref, guideHref } from "../../lib/studyguide/paths.js";
import { buildGuideSearch } from "../../lib/studyguide/urlState.js";
import { bd, P, T } from "../../lib/theme.js";
import { filledButtonStyle } from "./GuideParts.jsx";

/** Unique exact-code hit → that course; otherwise the results page (R17). Absolute paths. */
function searchTarget(query, rows, slug) {
  const q = query.trim();
  if (!q) return guideHref(slug, "courses");
  const hits = (rows || []).filter((r) => r.code.toLowerCase() === q.toLowerCase());
  if (hits.length === 1) return courseHref(slug, hits[0].code);
  return guideHref(slug, `courses${buildGuideSearch({ q, filters: null, sort: null })}`);
}

const inputStyle = {
  flex: "1 1 auto",
  minWidth: 0,
  minHeight: 44,
  padding: "0 14px",
  borderRadius: T.rBtn,
  border: `1px solid ${P.border}`,
  background: P.card,
  fontFamily: bd,
  fontSize: 15,
  color: P.text,
};

export function GuideSearchBox({ initial = "", rows, slug }) {
  const [value, setValue] = useState(initial);
  const navigate = useNavigate();
  const onSubmit = (e) => {
    e.preventDefault();
    const target = searchTarget(value, rows, slug);
    // The code short-circuit never reaches the results page, whose settled
    // search event would otherwise record it.
    if (target.includes("/course/")) {
      trackGuideSearch({ q: value.trim(), resultCount: 1, matchCount: 1, usedFuzzy: false, hasFilters: false });
    }
    navigate(target);
  };
  return (
    <search>
      <form onSubmit={onSubmit} style={{ display: "flex", gap: 8, margin: "16px 0 4px" }}>
        <label htmlFor="sg-search" className="sr-only">
          {t("Search courses by name, code, topic or lecturer")}
        </label>
        <input
          id="sg-search"
          type="search"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={t("Search courses by name, code, topic or lecturer")}
          maxLength={200}
          style={inputStyle}
        />
        <button type="submit" style={filledButtonStyle()}>
          {t("Search")}
        </button>
      </form>
    </search>
  );
}
