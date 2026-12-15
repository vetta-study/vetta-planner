// "Part of" on a course page (studyguide-next spec §8.2, S2): one line per
// current regulation that lists the course — "{programme} · {regulation} —
// {role} · {category}", the programme and regulation linking to their pages.
// Rendered only when the server sent `partOf` (studyguideProgrammes on).

import { Link } from "react-router-dom";
import { localizeEntity, t } from "../../lib/i18n.js";
import { programmeHref, regulationHref } from "../../lib/studyguide/paths.js";
import { roleLabel } from "../../lib/studyguide/programmeView.js";
import { _hydratedDisplayConfig } from "../../lib/tenantFlags.js";
import { bd, hd, P } from "../../lib/theme.js";

export const blockHeadingStyle = { margin: "0 0 6px", fontFamily: hd, fontSize: 15, fontWeight: 700, color: P.ink };

export const blockListStyle = {
  listStyle: "none",
  margin: 0,
  padding: 0,
  display: "grid",
  gap: 6,
  fontFamily: bd,
  fontSize: 14,
  lineHeight: 1.5,
  color: P.text2,
};

function categoryLabel(category) {
  return _hydratedDisplayConfig?.categoryLabels?.[category] || category;
}

export function CoursePartOf({ partOf, slug }) {
  if (!Array.isArray(partOf) || partOf.length === 0) return null;
  return (
    <section aria-labelledby="sg-part-of" style={{ marginTop: 16 }}>
      <h2 id="sg-part-of" style={blockHeadingStyle}>
        {t("Part of")}
      </h2>
      <ul style={blockListStyle}>
        {partOf.map((e) => {
          const name = localizeEntity(e.programme, ["name"]).name || e.programme.name || e.programme.slug;
          const tail = [roleLabel(e.role, t), e.category ? categoryLabel(e.category) : null].filter(Boolean);
          return (
            <li key={`${e.programme.slug}:${e.regulation.code}`}>
              <Link to={programmeHref(slug, e.programme.slug)} style={{ color: P.cyanDk }}>
                {name}
              </Link>
              {" · "}
              <Link to={regulationHref(slug, e.programme.slug, e.regulation.code)} style={{ color: P.cyanDk }}>
                <span className="tum-num">{e.regulation.code}</span>
              </Link>
              {tail.length ? ` — ${tail.join(" · ")}` : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
