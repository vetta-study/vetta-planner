import { getLocale, setLocale, t } from "../lib/i18n.js";
import { getActiveTenantSlug, MIST_SLUGS } from "../lib/tenant.js";
import { _bilingualDe, _isTUDelft, _isTUM, _themeVariant } from "../lib/tenantFlags.js";
import { bd, P, T } from "../lib/theme.js";
import { GuideButton } from "./GuideButton.jsx";
import { Logo } from "./Logo.jsx";

// TUM Blue — matches Logo.jsx's local TUM_BLUE const. Not lifted into
// theme.js's P (which TU Delft also reads): the toggle only ever renders on
// TUM (gated by _bilingualDe, on in tum.config.json only), so a plain local
// literal is simplest — same call Logo.jsx already made.
var TUM_BLUE = "#0065BD";

// "EN | DE" segmented control. Square and flat under the corporate variant
// (DESIGN.md -> "TUM Corporate Design": radius 0, no shadows); a segmented pill
// on a --tab-track groove under Cool mist, where the chrome bar is white glass
// rather than a solid brand block. Reload-on-toggle, not reactive state — matches this app's
// "tenant config hydrated once pre-render" architecture (see
// src/lib/i18n.js). Rendered by ChromeBar only when _bilingualDe is true.
// `compact`: the main planner toolbar (App.jsx `.hdr-btns`) already made a
// documented 36px-control compromise (`_hdrCtl`, between Btn's 44px default
// and the old 28px Actions button — WCAG 2.5.8 AA floor is 24px) so every
// toolbar control reads as one consistent size; matching that here beats a
// visually oversized pill next to Browse Electives/Submit/Export PDF. Chrome
// bars (ChromeBar itself, Timetable, Coordinator, App.jsx wizard steps) have
// more vertical room (60px/56px bars) and use the full 44px a11y target.
export var LangToggle = ({ compact } = {}) => {
  var locale = getLocale();
  // The flat variants draw this control in reverse on a solid brand bar: white
  // hairlines, white ink, TUM blue behind the active half. Cool mist turns the
  // bar into white glass, where that control is white-on-white and effectively
  // invisible — so mist renders the segmented-pill pattern the canvas board
  // "Year 2 (TUM)" shows instead: a --tab-track groove, the active half a white
  // pill, the inactive half secondary ink. No shadow: on a 3px groove the
  // lift read as a smudge rather than depth, and the founder asked for it out
  // (2026-09-22). Contrast between the white pill and the --tab-track groove
  // carries the selected state on its own.
  var mist = _themeVariant === "mist";
  function choose(lang) {
    if (lang === locale) return;
    setLocale(lang);
    window.location.reload();
  }
  function segStyle(lang, isFirst) {
    var on = locale === lang;
    return {
      // PRODUCT.md: touch targets >=44px, except the `compact` toolbar
      // context above which has its own accepted 36px floor. Mist insets the
      // segments by the groove's own 3px padding, so they lose 6px of height
      // while the control as a whole keeps the same footprint.
      height: (compact ? 36 : 44) - (mist ? 6 : 0),
      minWidth: (compact ? 40 : 48) - (mist ? 6 : 0),
      padding: compact ? "0 10px" : "0 14px",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      fontFamily: bd,
      fontSize: 12,
      fontWeight: mist && on ? 700 : 600,
      letterSpacing: 0.3,
      border: mist ? "none" : "1px solid rgba(255,255,255,.35)",
      borderLeft: mist || isFirst ? undefined : "none",
      borderRadius: mist ? T.rPill : T.rSm,
      background: mist ? (on ? P.card : "transparent") : on ? TUM_BLUE : "transparent",
      color: mist ? (on ? P.ink : P.text2) : "#fff",
      cursor: "pointer",
    };
  }
  return (
    <div
      className="lang-toggle"
      style={{
        display: "flex",
        gap: 0,
        padding: mist ? 3 : 0,
        borderRadius: mist ? T.rPill : undefined,
        background: mist ? T.tabTrack : undefined,
        marginLeft: compact ? undefined : "auto",
        flexShrink: 0,
      }}
    >
      <button type="button" onClick={() => choose("en")} style={segStyle("en", true)} aria-pressed={locale === "en"}>
        EN
      </button>
      <button type="button" onClick={() => choose("de")} style={segStyle("de", false)} aria-pressed={locale === "de"}>
        DE
      </button>
    </div>
  );
};

// Persistent institutional chrome bar — Corporate Design tenants only
// (TUM, TU Delft). Renders null for every other tenant (DESIGN.md: "dark-blue
// chrome bar carrying the angular TUM wordmark + program title on every
// screen"). TU Delft gets the same chrome bar shape but in its own brand
// colors — cyan, not TUM's navy — with a plain wordmark instead of TUM's
// angular clip-path block.
//
// `anyMistTenant` is an OPT-IN for the study guide (06-spec §4.2): it also
// renders the bar for any mist tenant (e.g. tudelft-ide). Opt-in, not a global
// widening, because the bar also renders in App.jsx, LandingStep and the
// Coordinator page, and widening it there would add chrome to the IDE planner.
// `actions` renders before the "?" (the guide passes Shortlist (n) there and
// never passes onGuide, so the help GuideButton stays hidden on guide routes).
export var ChromeBar = ({ tenantName, onGuide, anyMistTenant, actions } = {}) => {
  if (!_isTUM && !_isTUDelft && !(anyMistTenant && MIST_SLUGS.includes(getActiveTenantSlug()))) return null;
  // Cool mist turns the solid brand bar into white glass over the page
  // (DESIGN.md -> "Chrome bar"): dark ink, hairline divider and bottom border,
  // logo on its own light tile. The blur itself lives in tokens.css, keyed off
  // this element's class, because there is no inline equivalent.
  var mist = _themeVariant === "mist";
  var onGlass = mist ? P.ink : "#fff";
  return (
    <header
      className="chrome-bar"
      style={{
        height: 60,
        flexShrink: 0,
        background: mist ? T.chromeBg : _isTUM ? P.chrome : P.cyan,
        display: "flex",
        alignItems: "center",
        gap: 16,
        padding: "0 24px",
        position: "sticky",
        top: 0,
        zIndex: 30,
      }}
    >
      {_isTUM ? <Logo name="Munich" dark={true} /> : <Logo name="Delft" dark={!mist} />}
      <div
        style={{
          width: 1,
          height: 26,
          background: mist ? P.border : "rgba(255,255,255,.25)",
          flexShrink: 0,
        }}
      />
      <div
        style={{
          color: onGlass,
          fontFamily: bd,
          fontSize: 13,
          fontWeight: 600,
          letterSpacing: 0.3,
          flex: "1 1 auto",
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {tenantName || t("MSc Study Planner")}
      </div>
      {_bilingualDe && <LangToggle />}
      {actions}
      {/* Far-right "?" — the guide is TUM prose, so App only passes onGuide on
          that tenant; Timetable/Coordinator render the bar without it. */}
      {onGuide && (
        <GuideButton onClick={onGuide} dark={!mist} style={_bilingualDe ? undefined : { marginLeft: "auto" }} />
      )}
    </header>
  );
};
