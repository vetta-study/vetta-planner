// The academic-year switcher (studyguide-next spec §8.3, S3): a native
// <select> labelled "Academic year" that replaces the plain "Academic year
// 2026-27" line on the course, programme and regulation pages when the server
// sent `years` (studyguideYears on). Picking a year sets `?year=`; picking the
// current year removes it, so the usual URL stays the canonical one. Full width
// on a phone with a 44 px target.

import { useId } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { t } from "../../lib/i18n.js";
import { guideAcademicYear } from "../../lib/studyguide/academicYear.js";
import { withYearParam } from "../../lib/studyguide/urlState.js";
import { _hydratedDisplayConfig } from "../../lib/tenantFlags.js";
import { bd, P, T } from "../../lib/theme.js";
import { AcademicYearLine } from "./GuideParts.jsx";

const selectStyle = {
  display: "block",
  width: "100%",
  maxWidth: 280,
  minHeight: 44,
  marginTop: 2,
  padding: "0 12px",
  borderRadius: T.rBtn,
  border: `1px solid ${P.border}`,
  background: P.card,
  color: P.text,
  fontFamily: bd,
  fontSize: 14,
};

// The listed years, newest first, plus the shown one if the server did not list it.
function optionsFor(years, value) {
  return years.includes(value) ? years : [...years, value].sort().reverse();
}

function YearSwitcher({ years, value }) {
  const id = useId();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const current = guideAcademicYear(_hydratedDisplayConfig);
  const onChange = (e) => {
    const next = e.target.value;
    navigate({ pathname, search: withYearParam(search, next === current ? null : next) });
  };
  return (
    <div style={{ margin: "6px 0 0" }}>
      <label htmlFor={id} style={{ display: "block", fontFamily: bd, fontSize: 13, color: P.text3 }}>
        {t("Academic year")}
      </label>
      <select id={id} value={value} onChange={onChange} style={selectStyle}>
        {optionsFor(years, value).map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
      </select>
    </div>
  );
}

/** The switcher when the server sent `years`, else today's plain "Academic year 2026-27" line. */
export function YearControls({ asOf, years }) {
  if (!asOf?.year || !Array.isArray(years) || years.length === 0) return <AcademicYearLine />;
  return <YearSwitcher years={years} value={asOf.year} />;
}
