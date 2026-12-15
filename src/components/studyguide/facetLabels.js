// Visible labels for facet values and a row's "Counts toward" text. Reads the
// hydrated tenant config at call time (live bindings, never a local copy).

import { t } from "../../lib/i18n.js";
import { ASSESSMENT_LABELS, LANGUAGE_LABELS } from "../../lib/studyguide/courseView.js";
import { _hydratedDisplayConfig, qLabel } from "../../lib/tenantFlags.js";

export const FACET_TITLES = {
  period: "Period (runs in)",
  ec: "EC",
  lang: "Language",
  track: "Track",
  assess: "Assessment type",
};

/** The visible label of one facet value. */
export function facetValueLabel(facet, value, trackNames) {
  if (facet === "period") return qLabel(value);
  if (facet === "ec") return t("{ec} EC", { ec: value });
  if (facet === "lang") return t(LANGUAGE_LABELS[value] || value);
  if (facet === "assess") return t(ASSESSMENT_LABELS[value] || value);
  if (facet === "track") return trackNames?.get(value) || value;
  return String(value);
}

export function countsTowardLabel(row) {
  const labels = _hydratedDisplayConfig?.categoryLabels || {};
  if (row.category && labels[row.category]) return labels[row.category];
  return row.type === "core" ? t("Compulsory") : t("Elective");
}
