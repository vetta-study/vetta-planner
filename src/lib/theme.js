// Shared design tokens — colours (P), geometry/elevation (T), font stacks, branding.
// P is a mutable object so applyBranding() / applyThemePalette() can update it
// at runtime without breaking existing references held by components.
// This module is DOM-free (a Node script imports it); the <html data-theme>
// attribute is written by src/lib/tenant.js's setThemeVariantAttribute().

export var P = {
  cyan: "#00A6D6",
  // The ONE filled tone. `cyan` is the tenant's brand hue as the university
  // publishes it, which is chosen for print, not for white 14px labels — TU
  // Delft's #00A6D6 carries white at 2.83:1, well under WCAG AA. `brandFill`
  // is that same hue darkened just past 4.5:1 and is what every filled button
  // and active chip uses; `cyan` stays the identity colour for tints, borders
  // and bars. Derived per tenant by applyBranding() (see brandFillFor).
  brandFill: "#007DA1",
  cyanDk: "#007A8D",
  cyanLt: "#EAF7FC",
  cyanMd: "#C2E8F5",
  navy: "#0C2340",
  navyLt: "#1A3A5C",
  ink: "#1B2A3D",
  text: "#1E293B",
  text2: "#64748B",
  text3: "#5F6D7A", // tertiary text — darkened to clear WCAG AA 4.5:1 on #F8FAFD background
  bg: "#F8FAFD",
  card: "#FFFFFF",
  border: "#E2E8F0",
  borderLt: "#F1F5F9",
  green: "#0D9B6A",
  greenLt: "#F0FDF4",
  greenBd: "#BBF7D0",
  purple: "#6C3FA0",
  warn: "#B45309",
  warnLt: "#FFFBEB",
  warnBd: "#FDE68A",
  red: "#B91C1C",
  redLt: "#FEF2F2",
  redBd: "#FECACA",
  planB: "#7B3FA0",
  planBLt: "#F5EFFE",
  planBBd: "#D8B4FE",
  ppd: "#92400E",
  ppdLt: "#FFFBEB",
  ppdBd: "#FDE68A",
  custom: "#0D7377",
  customLt: "#E6F4F4",
  customBd: "#81C7C9",
  me: "#5B21B6",
  meLt: "#EDE9FE",
  meBd: "#C4B5FD",
  // Extended palette — admin/advisor/shared pages
  slate: "#2D3748",
  slate2: "#718096",
  slate3: "#A0AEC0",
  gray: "#CBD5E1",
  borderMd: "#E8ECF1",
  greenBdAlt: "#A7F3D0",
  redDk: "#C53030",
  amber: "#D69E2E",
  amberBd: "#F6E05E",
  amberLt: "#FFF3CD",
  amberDk: "#856404",
  purpleLt2: "#F0EBF8",
  purpleBd: "#C4A7E8",
  orangeBd: "#FED7AA",
  link: "#2563EB",
  linkLt: "#93C5FD",
  textSub: "#334155",
  cyanBd: "#93D9F0",
  planBTxt: "#E9D5FF",
  danger: "#EF4444",
  // Tenant accent extensions — neutral defaults, overridden per-tenant by
  // applyBranding() (e.g. TUM's institutional sand/blue-light/chrome set).
  sand: "#F1F5F9",
  blueL: "#94C2DE",
  blueLL: "#C7E3F2",
  chrome: "#0C2340",
};

// Shared font stacks. Live bindings: applyThemePalette("mist") reassigns both
// to DM Sans, and every `fontFamily: bd` inline style follows on next render.
var DEFAULT_FONT = 'Inter,"Segoe UI",system-ui,-apple-system,sans-serif';
var MIST_FONT = '"DM Sans Variable","DM Sans",system-ui,-apple-system,"Segoe UI",sans-serif';
export var bd = DEFAULT_FONT;
// hd = heading font stack (same as bd for now; decoupled so we can change independently)
export var hd = DEFAULT_FONT;

// Geometry, elevation and surface tokens. Each is a CSS custom-property
// reference resolved per theme variant by src/styles/tokens.css (neutral
// defaults on :root, 0/none under html[data-tenant="tum"], the Cool-mist set
// under html[data-theme="mist"]). Use these — never a literal borderRadius or
// boxShadow — on anything a student sees (DESIGN.md → Shared rules).
export var T = {
  rSm: "var(--r-sm)", // small inner elements, badges
  rMd: "var(--r-md)", // inputs, small boxes, list rows
  rBtn: "var(--r-btn)", // buttons
  rCard: "var(--r-card)", // cards, menus, popovers
  rCol: "var(--r-col)", // period column panel
  rLg: "var(--r-lg)", // large panels
  rModal: "var(--r-modal)", // dialogs
  rPill: "var(--r-pill)", // chips, tabs, pills
  shadowCard: "var(--shadow-card)",
  shadowMenu: "var(--shadow-menu)",
  shadowModal: "var(--shadow-modal)",
  shadowChrome: "var(--shadow-chrome)",
  shadowPrimary: "var(--shadow-primary)", // primary-button glow (mist only)
  chromeBg: "var(--chrome-bg)", // header bars (glass under mist)
  colBg: "var(--col-bg)", // period column panel background
  hoverBg: "var(--hover-bg)",
  tabTrack: "var(--tab-track)",
};

// "Cool mist" palette (DESIGN.md → "TU Delft · Cool mist"). Applied onto P so
// the ~1000 existing `P.x` reads render the mist inks and surfaces with no
// per-site edit; brand colours (cyan/navy) still come from applyBranding(),
// which runs after this and wins.
export var MIST_PALETTE = {
  ink: "#121619",
  text: "#121619",
  text2: "#4D5358",
  text3: "#5F666D",
  textSub: "#4D5358",
  slate: "#121619",
  slate2: "#4D5358",
  slate3: "#5F666D",
  bg: "#F2F4F8",
  card: "#FFFFFF",
  // Interactive-control hairline (ghost buttons, inputs) — Carbon cool-gray-30,
  // ≥1.5:1 on white, visible without the old rgba hairline's near-invisibility.
  // Divider hairlines (borderLt/borderMd) stay the neutral rgba tokens below.
  border: "#C1C7CD",
  borderLt: "rgba(20,35,60,.06)",
  borderMd: "rgba(20,35,60,.08)",
  gray: "#DDE1E6",
  sand: "#E4E8EF",
  green: "#0E6027",
  greenLt: "#0E60271A",
  greenBd: "#0E602755",
  greenBdAlt: "#0E602755",
  warn: "#7D5107",
  warnLt: "#7D51071A",
  warnBd: "#7D510740",
  // PPD (TU Delft "Personal & Professional Development") is a rule bucket, not
  // provenance — it keeps its own hue (DESIGN.md → "Module card — three
  // signals"), but the default #92400E/#FFFBEB/#FDE68A trio is the old
  // saturated palette, not Cool mist's desaturated set. It's semantically "a
  // requirement to satisfy" like `warn`, so it reuses that family's mist
  // values rather than inventing a fourth ink.
  ppd: "#7D5107",
  ppdLt: "#7D51071A",
  ppdBd: "#7D510740",
  red: "#A2191F",
  redLt: "#A2191F1A",
  redBd: "#A2191F40",
  redDk: "#A2191F",
  danger: "#A2191F",
  purple: "#7B3FA0",
  planB: "#7B3FA0",
  planBLt: "#7B3FA01A",
  planBBd: "#7B3FA040",
  planBTxt: "#7B3FA0",
  // Custom course (a module from another Master's programme). The flat-era
  // teal #0D7377/#E6F4F4 is a solid tint, which is the one thing a mist chip
  // never is — every status colour here pairs its own ink with its own `1A`
  // tint (DESIGN.md → "Cool mist · Color"), so a solid pastel read as a
  // different component class on a white card. Deepened to #0F6E7A for AA on
  // its own 10% tint, and far enough from `link` (#0077A3) and the TU Delft
  // brand cyan (#00A6D6) that a CUSTOM chip is never mistaken for a control.
  custom: "#0F6E7A",
  customLt: "#0F6E7A1A",
  customBd: "#0F6E7A40",
  link: "#0077A3",
};

// Shared z-index scale — every stacking context in the app should reference one
// of these instead of a locally-chosen number, so the ordering is legible in one
// place and new overlays can't accidentally collide with an existing layer.
export var Z = {
  sticky: 10, // sticky headers (chrome bar, config-panel headers)
  dropdown: 100, // small anchored menus (actions/account dropdown)
  popover: 300, // anchored info popovers
  overlay: 500, // full-screen in-page panels (compare/configure views)
  modalAlt: 2000, // secondary confirm dialogs
  modal: 3000, // primary confirm dialogs / full-page modal backdrops
  toast: 5000, // transient toast notifications — always on top
};

// Snapshot of P's values at module load, before any tenant's applyBranding()
// call ever mutates it — the only way to later restore "no tenant brand"
// (P has no other record of its own defaults once mutated in place).
const DEFAULT_P = { ...P };

// The last branding row applied, so a palette switch can replay it instead of
// silently undoing it. Without this, applyThemePalette("default") — which runs
// on EVERY route change, for every tenant — would reset the keys it shares with
// applyBranding (ink, sand, green, warn and their tints) back to the generic
// module-load defaults, and TUM would lose its institutional sand/green/orange
// on the first in-app navigation.
var LAST_BRANDING = null;

/** Switch P (and the bd/hd font stacks) to a theme variant's palette.
 *
 * Deterministic order, every call, so it does not matter when this runs
 * relative to applyBranding(): reset the keys this function owns, replay the
 * tenant's branding, then lay the variant on top. Brand hues (cyan/navy) are
 * never in a variant palette, so the tenant colour always survives; the
 * variant owns ink, surface and the semantic status colours.
 *
 * Idempotent; called pre-hydration from main.jsx, again from
 * syncThemeAttribute() on every route change, and once more after branding
 * resolves in useCatalogue. */
export function applyThemePalette(variant) {
  for (var k in MIST_PALETTE) P[k] = DEFAULT_P[k];
  bd = DEFAULT_FONT;
  hd = DEFAULT_FONT;
  if (LAST_BRANDING) applyBranding(LAST_BRANDING);
  if (variant === "mist") {
    Object.assign(P, MIST_PALETTE);
    bd = MIST_FONT;
    hd = MIST_FONT;
  }
}

/** Restore P to its pre-branding defaults. Used by pages that must never
 * wear whatever tenant brand was last applied elsewhere in the SPA session
 * (e.g. the owner-only Command Center, reached via direct URL after
 * visiting a branded tenant page). */
export function resetBranding() {
  LAST_BRANDING = null;
  Object.assign(P, DEFAULT_P);
  bd = DEFAULT_FONT;
  hd = DEFAULT_FONT;
}

// --- WCAG contrast helpers (relative luminance, sRGB) -----------------------
// Pure arithmetic, no DOM: a Node script imports this module.
function _lin(c) {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function _rgb(hex) {
  var h = String(hex).replace("#", "");
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function _hex(r, g, b) {
  return `#${[r, g, b]
    .map((v) => Math.round(v).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()}`;
}
/** Contrast ratio of `hex` against white, per WCAG 2.1 relative luminance. */
export function contrastOnWhite(hex) {
  var c = _rgb(hex);
  if (c.some(Number.isNaN)) return 1;
  var L = 0.2126 * _lin(c[0]) + 0.7152 * _lin(c[1]) + 0.0722 * _lin(c[2]);
  return 1.05 / (L + 0.05);
}
/** The tenant's brand hue, darkened in 4% steps until a white label on it
 * clears WCAG AA (4.5:1). A hue that already passes is returned untouched —
 * TUM's #0065BD is 5.84:1 and stays exactly as the university publishes it;
 * TU Delft's #00A6D6 is 2.83:1 and lands on #007DA1 at 4.72:1. */
function brandFillFor(hex) {
  var c = _rgb(hex);
  var out = hex;
  var i = 0;
  if (c.some(Number.isNaN)) return hex;
  for (; i < 60; i++) {
    out = _hex(c[0], c[1], c[2]);
    if (contrastOnWhite(out) >= 4.5) return out;
    c = [c[0] * 0.96, c[1] * 0.96, c[2] * 0.96];
  }
  return _hex(c[0], c[1], c[2]);
}

/** Mutate P in-place with tenant branding. Called once after the API responds. */
export function applyBranding(branding) {
  if (!branding) return;
  LAST_BRANDING = branding;
  if (branding.primary) {
    P.cyan = branding.primary;
    P.brandFill = brandFillFor(branding.primary);
    P.cyanDk = branding.navy || branding.primary;
    P.cyanLt = `${branding.primary}18`;
    P.cyanMd = `${branding.primary}40`;
  }
  if (branding.navy) {
    P.navy = branding.navy;
    P.navyLt = branding.primary || branding.navy;
    P.ink = branding.navy;
  }
  // Full institutional accent set (TUM Corporate Design: green/orange/sand/
  // light-blues/chrome). Optional — only present for tenants that define it.
  if (branding.green) {
    P.green = branding.green;
    P.greenLt = `${branding.green}18`;
    P.greenBd = `${branding.green}55`;
  }
  if (branding.warn) {
    P.warn = branding.warn;
    P.warnLt = `${branding.warn}18`;
    P.warnBd = `${branding.warn}55`;
  }
  if (branding.sand) P.sand = branding.sand;
  if (branding.blueL) P.blueL = branding.blueL;
  if (branding.blueLL) P.blueLL = branding.blueLL;
  if (branding.chrome) P.chrome = branding.chrome;
}
