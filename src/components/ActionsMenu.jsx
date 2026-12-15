import { t } from "../lib/i18n.js";
import { P, T, Z } from "../lib/theme.js";
import { Btn } from "./ui/Btn.jsx";

// Planner-toolbar action control. Two layouts:
// - Default: single "Actions ▾" trigger opening a menu with Plan B / Export
//   PDF / Back to setup.
// - splitPrimary (TUM): Export PDF already has its own dedicated header
//   button (see App.jsx _hideSubmit branch), so the overflow menu would
//   duplicate it. Instead the trigger itself becomes a direct "Build Plan B"
//   button, with a small adjacent caret opening a trimmed menu for the
//   remaining items. Below 700px both
//   dedicated buttons are hidden and rejoin the menu — see hide-mobile /
//   show-mobile below.
// Open/close state stays in App; this component only renders the anchored
// trigger + menu and forwards the item clicks. hdrCtl/menuItemStyle are the
// shared toolbar style tokens owned by App.
export var ActionsMenu = ({
  open,
  onToggle,
  onPlanB,
  planBLabel,
  onExportPdf,
  // Mirrors the guard on the dedicated header Export button in App.jsx
  // (api.backendEnabled && hasRemoteId). Without it the phone-only item below
  // was reachable by students with no saved plan — and, being anonymous, their
  // plan_exported_pdf events were rejected by api/analytics.js's preauth
  // allowlist, so those exports also went uncounted.
  canExportPdf,
  // hidePlanB (TU Delft, 2026-09-18): one student in fifty opened Plan B.
  // Undefined means allowed, so every existing call site is byte-identical.
  // With Plan B gone, splitPrimary has nothing to split on and the plain ▾
  // trigger renders instead.
  canPlanB,
  isCorporate,
  hdrCtl,
  menuItemStyle,
  splitPrimary,
}) => {
  var showPlanB = canPlanB !== false;
  var split = splitPrimary && showPlanB;
  var triggerStyle = {
    ...hdrCtl,
    background: isCorporate ? "rgba(255,255,255,.08)" : P.bg,
    color: isCorporate ? "#fff" : P.text,
    border: `1px solid ${isCorporate ? "rgba(255,255,255,.45)" : P.border}`,
    gap: 4,
    whiteSpace: "nowrap",
  };
  return (
    <div style={{ position: "relative", flexShrink: 0, display: "flex", gap: split ? 6 : 0 }}>
      {split ? (
        // hide-mobile: on phones this wide button pushed the sticky toolbar to
        // a third wrapped row. Below 700px it moves into the ▾ menu instead
        // (the show-mobile item further down).
        <Btn small onClick={onPlanB} style={triggerStyle} className="hdr-btn-full hide-mobile">
          {planBLabel || t("Build Plan B")}
        </Btn>
      ) : (
        <Btn
          small
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
          style={triggerStyle}
          className="hdr-btn-full"
        >
          {t("Actions")} <span style={{ fontSize: 9, opacity: 0.7 }}>▾</span>
        </Btn>
      )}
      {splitPrimary && (
        // Without "Back to setup" the menu behind this caret only ever holds
        // something on phones (the show-mobile Plan B/Export items below) —
        // on a desktop TUM viewport there is nothing left to show, so the
        // caret itself hides there instead of opening an empty box.
        <Btn
          small
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={t("More actions")}
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
          style={{ ...triggerStyle, padding: "5px 8px" }}
          className="show-mobile"
        >
          <span style={{ fontSize: 9, opacity: 0.7 }}>▾</span>
        </Btn>
      )}
      {open && (
        // biome-ignore lint/a11y/useKeyWithClickEvents: onClick only stops propagation so the outside-click handler doesn't close the menu
        <div
          role="menu"
          aria-label={t("More actions")}
          style={{
            position: "absolute",
            top: 38,
            right: 0,
            background: P.card,
            border: `1px solid ${P.border}`,
            borderRadius: T.rMd,
            boxShadow: T.shadowMenu,
            zIndex: Z.dropdown,
            minWidth: 160,
            padding: "6px 0",
          }}
          onClick={(e) => {
            e.stopPropagation();
          }}
        >
          {!split && (
            <>
              {showPlanB && (
                <button type="button" role="menuitem" onClick={onPlanB} style={menuItemStyle}>
                  {planBLabel || t("Build Plan B")}
                </button>
              )}
              {canExportPdf && (
                <button type="button" role="menuitem" onClick={onExportPdf} style={menuItemStyle}>
                  {t("Export PDF")}
                </button>
              )}
              <div style={{ borderTop: `1px solid ${P.border}`, margin: "4px 0" }} />
            </>
          )}
          {/* Phone-only home for Plan B and Export PDF — their dedicated
              header buttons are hidden below 700px (hide-mobile), where
              keeping both in the toolbar forced a third wrapped row. */}
          {split && (
            <div className="show-mobile">
              <button type="button" role="menuitem" onClick={onPlanB} style={{ ...menuItemStyle, width: "100%" }}>
                {planBLabel || t("Build Plan B")}
              </button>
              {canExportPdf && (
                <button type="button" role="menuitem" onClick={onExportPdf} style={{ ...menuItemStyle, width: "100%" }}>
                  {t("Export PDF")}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
