// The "Will it count?" line on a Browse card (browse-relevance spec §6.3,
// P1.2). Renders a fit from src/lib/browse/fit.js; it computes nothing.
//
// One line, most important first. The rest stay one tap away ("+N more"
// opens the card's Details, where every line is listed). A fit that is still
// being computed reserves the line's height so cards do not jump when it
// lands. Add is never disabled from here: a warning is information.
import { t } from "../../lib/i18n.js";
import { bd, P } from "../../lib/theme.js";

const LINE_HEIGHT = 16;

function nameOf(code, catalogue) {
  return (catalogue || []).find((c) => c.code === code)?.name || code;
}

/** One fit line -> { text, color }; shared by the card line and the Details list. */
function fitLineText(line, { catalogue, labelPeriod }) {
  switch (line.kind) {
    case "counts":
      return { text: t("Counts toward {label} · {ec} EC left", { label: line.label, ec: line.ec }), color: P.green };
    case "load":
      return {
        text: t("{semester} would be {ec} EC", {
          semester: labelPeriod ? labelPeriod(line.period) : `${line.period}`,
          ec: line.ec,
        }),
        color: P.warn,
      };
    case "full":
      return { text: t("{label} is full", { label: line.label }), color: P.text3 };
    case "prereq":
      return {
        text: t("Expects {course} first", { course: line.codes.map((code) => nameOf(code, catalogue)).join(", ") }),
        color: P.text3,
      };
    case "total_high":
      return {
        text: t("Plan would be {ec} EC, over the {max} EC maximum", { ec: line.ec, max: line.max }),
        color: P.warn,
      };
    default:
      return { text: "", color: P.text3 };
  }
}

export function FitLine({ fit, pending, catalogue, labelPeriod, onMore }) {
  if (pending) return <div aria-hidden="true" style={{ minHeight: LINE_HEIGHT, marginTop: 3 }} />;
  if (!fit?.lines.length) return null;
  const first = fitLineText(fit.lines[0], { catalogue, labelPeriod });
  const more = fit.lines.length - 1;
  return (
    <div
      data-fit-status={fit.status}
      style={{
        minHeight: LINE_HEIGHT,
        marginTop: 3,
        fontSize: 11,
        fontFamily: bd,
        fontWeight: 600,
        color: first.color,
      }}
    >
      {first.text}
      {more > 0 && (
        <button
          type="button"
          className="card-inline-btn"
          onClick={onMore}
          style={{ marginLeft: 6, fontSize: 11, fontFamily: bd, color: P.text2 }}
        >
          {t("+{n} more", { n: more })}
        </button>
      )}
    </div>
  );
}

/** Every fit line, for the card's Details. */
export function FitDetails({ fit, catalogue, labelPeriod }) {
  if (!fit || fit.lines.length < 2) return null;
  return (
    <ul style={{ margin: "6px 0 0", paddingLeft: 16, fontSize: 11, fontFamily: bd }}>
      {fit.lines.map((line) => {
        const { text, color } = fitLineText(line, { catalogue, labelPeriod });
        return (
          <li key={`${line.kind}:${text}`} style={{ color }}>
            {text}
          </li>
        );
      })}
    </ul>
  );
}
