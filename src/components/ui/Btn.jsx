import { _isTUDelft, _isTUM, _themeVariant } from "../../lib/tenantFlags.js";
import { bd, P, T } from "../../lib/theme.js";

export var Btn = (props) => {
  var base = {
    borderRadius: T.rBtn,
    padding: props.small ? "5px 14px" : "11px 24px",
    fontSize: props.small ? 12 : 14,
    fontWeight: 600,
    cursor: "pointer",
    fontFamily: bd,
    border: "none",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    letterSpacing: 0.1,
    minHeight: props.small ? 44 : undefined,
  };
  // Primary fill. Under Cool mist the chrome bar is white glass, so the brand
  // colour reads as the CTA there and carries a soft cyan glow (DESIGN.md →
  // "Buttons"); under the flat variants the bar itself is the brand colour, so
  // TU Delft falls back to navy and TUM to its blue for a CTA that separates
  // from the bar behind it.
  // The fill is P.brandFill, not P.cyan: white on TU Delft's published cyan is
  // 2.83:1 and fails WCAG AA. brandFill is the same hue darkened past 4.5:1
  // (TUM's blue already passes and is left alone) — see theme.js brandFillFor.
  var primary =
    _themeVariant === "mist"
      ? { ...base, background: P.brandFill, color: "#fff", boxShadow: T.shadowPrimary }
      : { ...base, background: _isTUDelft ? P.navy : _isTUM ? P.cyan : P.cyanDk, color: "#fff" };
  // Outlined-primary: card surface, 1px brand-dark hairline, brand-dark
  // label — a clickable-but-not-shouting control for a region that already
  // has its one filled button (DESIGN.md → "One filled button per view
  // region"). Distinct from `ghost`, which is neutral-ink/neutral-border;
  // this keeps the brand identity so it still reads as the primary action
  // of its own row, just not the loudest thing on the page.
  var outline = { ...base, background: P.card, color: P.cyanDk, border: `1px solid ${P.cyanDk}` };
  var s = props.danger
    ? { ...base, background: P.redLt, color: P.red, border: `1px solid ${P.redBd}` }
    : props.primary
      ? primary
      : props.outline
        ? outline
        : props.ghost
          ? { ...base, background: "transparent", color: P.text2, border: `1px solid ${P.border}` }
          : { ...base, background: P.card, color: P.text, border: `1px solid ${P.border}` };
  // Disabled treatment is part of the Cool mist state set (DESIGN.md →
  // "States"); the flat variants keep the look they shipped with, where a
  // disabled button is only dimmed by the browser default.
  if (props.disabled && _themeVariant === "mist") {
    s = { ...s, background: P.sand, color: P.text3, border: "none", boxShadow: "none", cursor: "default" };
  }
  return (
    <button
      type={props.type || "button"}
      onClick={props.onClick}
      disabled={props.disabled}
      style={{ ...s, ...(props.style || {}) }}
      className={props.className || ""}
      aria-label={props["aria-label"]}
      aria-haspopup={props["aria-haspopup"]}
      aria-expanded={props["aria-expanded"]}
      aria-describedby={props["aria-describedby"]}
      title={props.title}
    >
      {props.children}
    </button>
  );
};
