// "← Back to my plan" (06-spec §4.2, §4.4). Shown when the student came from
// the planner: `?from=planner` on the URL, or a saved Browse state for this
// tenant (the planner writes localStorage `aePlanner.browseState.<slug>` and
// restores it on `/<slug>?restoreBrowse`, src/lib/guideHandoff.js). Same tab.

import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { t } from "../../lib/i18n.js";
import { bd, P } from "../../lib/theme.js";

function hasSavedBrowseState(slug) {
  try {
    return !!window.localStorage.getItem(`aePlanner.browseState.${slug}`);
  } catch {
    return false;
  }
}

export function BackToPlanLink({ slug }) {
  const { search } = useLocation();
  // Decided once per guide visit: in-guide navigation drops ?from=planner.
  const [show] = useState(() => new URLSearchParams(search).get("from") === "planner" || hasSavedBrowseState(slug));
  if (!show) return null;
  return (
    <Link
      to={`/${slug}?restoreBrowse=1`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        minHeight: 44,
        fontFamily: bd,
        fontSize: 14,
        color: P.cyanDk,
        textDecoration: "none",
      }}
    >
      <span aria-hidden="true" style={{ marginRight: 6 }}>
        ←
      </span>
      {t("Back to my plan")}
    </Link>
  );
}
