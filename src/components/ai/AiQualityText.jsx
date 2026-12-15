import { t } from "../../lib/i18n.js";
import { bd, P } from "../../lib/theme.js";

// The one-line "Strong match · 84/100" score under an AI suggestion card.
// Lived in src/App.jsx until the AI panel moved out of it
// (docs/plans/2026-09-18-ai-in-browse.md §1); it is shared by the Plan A panel,
// the Browse block and Plan B's own AI list, so it needs a home none of the
// three owns.
export function AiQualityText({ quality }) {
  if (!quality) return null;
  var label =
    quality.label === "strong_match" ? "Strong match" : quality.label === "good_match" ? "Good match" : "Valid option";
  var color = quality.label === "strong_match" ? P.green : quality.label === "good_match" ? P.cyanDk : P.text3;
  return (
    <span
      title={t("This score compares the valid course with your goals, schedule, and prerequisites.")}
      style={{ fontSize: 10, fontWeight: 700, fontFamily: bd, color: color, whiteSpace: "nowrap" }}
    >
      {`${t(label)} · ${quality.score}/100`}
    </span>
  );
}
