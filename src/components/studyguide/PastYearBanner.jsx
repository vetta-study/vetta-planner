// The past-year banner and the calm "missing data" cards (studyguide-next spec
// §8.3, S3). A white card, never an error colour: looking back is not a
// failure. The banner says which year is shown and links back to the current
// one; `YearNotice` is the same card for "we have no record" and its siblings.
// `asOf.unrecorded` (texts the change log holds only as digests — archive A3's
// bulk import) adds one line: those sections are left out, not shown wrong.

import { Link, useLocation } from "react-router-dom";
import { t } from "../../lib/i18n.js";
import { guideAcademicYear } from "../../lib/studyguide/academicYear.js";
import { withYearParam } from "../../lib/studyguide/urlState.js";
import { _hydratedDisplayConfig } from "../../lib/tenantFlags.js";
import { bd, P, T } from "../../lib/theme.js";

const cardStyle = {
  marginTop: 16,
  background: P.card,
  borderRadius: T.rCard,
  boxShadow: T.shadowCard,
  padding: "12px 16px",
  fontFamily: bd,
  fontSize: 14,
  lineHeight: 1.5,
  color: P.text2,
};

const lineStyle = { margin: "0 0 4px" };

/** True for any view that is not the current year. */
export function isPastYear(asOf) {
  return Boolean(asOf) && asOf.status !== "current";
}

/** A calm card with one message. */
export function YearNotice({ children }) {
  return (
    <div role="status" style={cardStyle}>
      <p style={{ margin: 0 }}>{children}</p>
    </div>
  );
}

export function PastYearBanner({ asOf }) {
  const { pathname, search } = useLocation();
  if (!isPastYear(asOf)) return null;
  const current = guideAcademicYear(_hydratedDisplayConfig);
  return (
    <section aria-label={t("Academic year")} style={cardStyle}>
      <p style={{ ...lineStyle, color: P.ink, fontWeight: 600 }}>{t("You are viewing {year}.", { year: asOf.year })}</p>
      {asOf.changedSince ? <p style={lineStyle}>{t("This course has changed since then.")}</p> : null}
      {Array.isArray(asOf.unrecorded) && asOf.unrecorded.length > 0 ? (
        <p style={lineStyle}>{t("Some texts from {year} were not recorded and are not shown.", { year: asOf.year })}</p>
      ) : null}
      {asOf.codeThen ? (
        <p style={lineStyle}>
          {t("In {year} this course was listed as {code}.", { year: asOf.year, code: asOf.codeThen })}
        </p>
      ) : null}
      <Link
        to={{ pathname, search: withYearParam(search, null) }}
        style={{ display: "inline-flex", alignItems: "center", minHeight: 44, color: P.cyanDk, fontWeight: 600 }}
      >
        {t("Show {year} (current)", { year: current })}
      </Link>
    </section>
  );
}
