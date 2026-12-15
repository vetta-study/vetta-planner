import { t } from "../lib/i18n.js";
import { bd, P, T } from "../lib/theme.js";

// Persistent help affordance: a square "?" that opens the StudentGuide from
// every screen, not only on first arrival. One shape, one position (far right
// of the chrome/wizard/planner header, after the EN|DE toggle) so students
// learn it once — replaces the ad-hoc "Guide" text buttons that used to appear
// on only two of the four screens.
//
// DESIGN.md: radius 0, flat, 1px lines instead of shadows, micro-hover at
// 100ms. `compact` matches the planner toolbar's documented 36px control floor
// (see LangToggle's header comment); the 56/60px bars use the full 44px a11y
// target. `dark` is for the Corporate Design chrome (navy/cyan bars); the
// light variant is the fallback for non-corporate tenants.
export var GuideButton = ({ onClick, compact, dark, style } = {}) => {
  var side = compact ? 36 : 44;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={t("Open the study guide")}
      title={t("Open the study guide")}
      className={dark ? "guide-btn guide-btn-dark" : "guide-btn guide-btn-light"}
      style={{
        width: side,
        height: side,
        minWidth: side,
        flexShrink: 0,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 0,
        fontFamily: bd,
        fontSize: compact ? 14 : 16,
        fontWeight: 700,
        lineHeight: 1,
        border: `1px solid ${dark ? "rgba(255,255,255,.35)" : P.border}`,
        borderRadius: T.rSm,
        background: "transparent",
        color: dark ? "#fff" : P.text2,
        cursor: "pointer",
        transition: "background 100ms ease-out, border-color 100ms ease-out, color 100ms ease-out",
        ...style,
      }}
    >
      <span aria-hidden="true">?</span>
    </button>
  );
};
