// Course actions (06-spec §4.2 CourseActions). "Add to my plan" is the
// region's one filled button; it opens the planner's Browse with the course
// pinned first (/<slug>?add=<code>, handled by src/hooks/useGuideHandoff.js):
// nothing is added without the student's own click there. ☆ Shortlist and
// See in timetable (featureFlags.timetable only) are ghosts.

import { useNavigate } from "react-router-dom";
import { t } from "../../lib/i18n.js";
import { trackGuideAction } from "../../lib/studyguide/analytics.js";
import { _timetable } from "../../lib/tenantFlags.js";
import { filledButtonStyle, ghostButtonStyle, useGuide } from "./GuideParts.jsx";

function addToPlanHref(slug, code) {
  return `/${slug}?add=${encodeURIComponent(code)}`;
}

function timetableHref(slug, code) {
  return `/${slug}?view=timetable&course=${encodeURIComponent(code)}`;
}

/** @param layout "rail" (stacked, desktop) | "bar" (side by side, phone sticky bar) */
export function CourseActions({ code, layout = "rail" }) {
  const { slug, shortlist } = useGuide();
  const navigate = useNavigate();
  const pressed = shortlist.codes.includes(code);
  const go = (kind, href) => {
    trackGuideAction(kind, code);
    navigate(href);
  };
  const full = layout === "rail" ? { width: "100%" } : null;
  return (
    <div style={{ display: "flex", flexDirection: layout === "rail" ? "column" : "row", gap: 8 }}>
      <button
        type="button"
        style={{ ...filledButtonStyle(), ...full }}
        onClick={() => go("add", addToPlanHref(slug, code))}
      >
        {t("Add to my plan")}
      </button>
      <button
        type="button"
        aria-pressed={pressed}
        style={{ ...ghostButtonStyle(), ...full }}
        onClick={() => shortlist.toggle(code)}
      >
        <span aria-hidden="true" style={{ marginRight: 6 }}>
          {pressed ? "★" : "☆"}
        </span>
        {t("Shortlist")}
      </button>
      {_timetable && layout === "rail" ? (
        <button
          type="button"
          style={{ ...ghostButtonStyle(), ...full }}
          onClick={() => go("timetable", timetableHref(slug, code))}
        >
          {t("See in timetable")}
        </button>
      ) : null}
    </div>
  );
}
