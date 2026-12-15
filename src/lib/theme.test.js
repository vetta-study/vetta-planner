// The palette is a mutable singleton that three functions write to:
// applyBranding (tenant colours, once after the API responds), resetBranding
// (the owner console, which must wear no tenant brand) and applyThemePalette
// (the theme variant, on EVERY route change). They share keys — ink, sand,
// green, warn and their tints are both branding and variant concerns — so the
// order they run in is the whole ballgame. These tests pin that order.
import { beforeEach, describe, expect, it } from "vitest";
import { applyBranding, applyThemePalette, bd, contrastOnWhite, MIST_PALETTE, P, resetBranding } from "./theme.js";

// TUM's institutional accent set, as committed in scripts/catalogues/tum.json
// plus the extended accents applyBranding() understands.
const TUM_BRANDING = {
  primary: "#0065BD",
  navy: "#072140",
  green: "#A2AD00",
  warn: "#E37222",
  sand: "#DAD7CB",
  chrome: "#072140",
};

beforeEach(() => {
  resetBranding();
  applyThemePalette(null);
});

describe("applyThemePalette", () => {
  it("swaps the inks, surfaces and font stack for the mist variant", async () => {
    applyThemePalette("mist");
    expect(P.bg).toBe("#F2F4F8");
    expect(P.ink).toBe("#121619");
    expect(P.text2).toBe("#4D5358");
    const { bd: mistFont } = await import("./theme.js");
    expect(mistFont).toContain("DM Sans");
  });

  it("puts every key back when the variant is switched off", async () => {
    const before = { ...P };
    applyThemePalette("mist");
    applyThemePalette(null);
    expect(P).toEqual(before);
    const { bd: restored } = await import("./theme.js");
    expect(restored).toContain("Inter");
  });

  it("is idempotent in both directions", () => {
    applyThemePalette("mist");
    const once = { ...P };
    applyThemePalette("mist");
    expect(P).toEqual(once);
    applyThemePalette(null);
    const off = { ...P };
    applyThemePalette(null);
    expect(P).toEqual(off);
  });

  it("never touches the brand hues — those belong to applyBranding", () => {
    applyBranding(TUM_BRANDING);
    const branded = P.cyan;
    applyThemePalette("mist");
    expect(P.cyan).toBe(branded);
  });

  // The regression this file exists for. applyThemePalette(null) runs on every
  // route change, for every tenant, and used to restore its shared keys from a
  // module-load snapshot taken before any branding existed — so TUM lost its
  // institutional sand, green and orange on the first in-app navigation.
  it("does not undo the tenant's branding when the variant is switched off", () => {
    applyBranding(TUM_BRANDING);
    applyThemePalette(null);
    expect(P.sand).toBe("#DAD7CB");
    expect(P.green).toBe("#A2AD00");
    expect(P.warn).toBe("#E37222");
    expect(P.ink).toBe("#072140");
  });

  it("survives many route changes, not just the first", () => {
    applyBranding(TUM_BRANDING);
    for (let i = 0; i < 5; i++) applyThemePalette(null);
    expect(P.sand).toBe("#DAD7CB");
    expect(P.ink).toBe("#072140");
  });

  it("lets the variant own the semantic colours while branding owns the hue", () => {
    applyBranding({ primary: "#00A6D6", navy: "#0C2340" });
    applyThemePalette("mist");
    expect(P.cyan).toBe("#00A6D6"); // branding
    expect(P.ink).toBe("#121619"); // variant, not branding.navy
    expect(P.red).toBe("#A2191F"); // variant
  });
});

// Palette A — IBM Carbon cool-grey neutrals + desaturated semantics, adopted
// 2026-09-18 (founder decision after evidence review; DESIGN.md → Cool mist →
// Color). Pins the exact hexes so a future edit can't silently drift them.
describe("MIST_PALETTE — Palette A (Carbon cool-grey)", () => {
  it("uses the approved Palette A neutrals and semantics", () => {
    expect(MIST_PALETTE.bg).toBe("#F2F4F8");
    expect(MIST_PALETTE.text3).toBe("#5F666D");
    expect(MIST_PALETTE.warn).toBe("#7D5107");
    expect(MIST_PALETTE.red).toBe("#A2191F");
    expect(MIST_PALETTE.green).toBe("#0E6027");
  });

  it("clears WCAG AA (4.5:1) for text3 (meta ink) on the panel/sand surface", () => {
    // Inline luminance helper — deliberately independent of contrastOnWhite(),
    // which only ever compares against white and can't check ink-on-panel.
    function luminance(hex) {
      const h = hex.replace("#", "");
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
      const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    }
    function contrast(hexA, hexB) {
      const [L1, L2] = [luminance(hexA), luminance(hexB)].sort((a, b) => b - a);
      return (L1 + 0.05) / (L2 + 0.05);
    }
    expect(contrast(MIST_PALETTE.text3, MIST_PALETTE.sand)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("resetBranding", () => {
  it("clears the remembered branding so a later palette switch cannot replay it", () => {
    applyBranding(TUM_BRANDING);
    resetBranding();
    applyThemePalette(null);
    expect(P.sand).not.toBe("#DAD7CB");
    expect(P.cyan).not.toBe("#0065BD");
  });

  it("restores the default font stack", async () => {
    applyThemePalette("mist");
    resetBranding();
    const { bd: after } = await import("./theme.js");
    expect(after).toContain("Inter");
  });
});

describe("the exported font stack", () => {
  it("is a live binding, so a component reading it at render time follows the theme", async () => {
    // `bd` imported at the top of this file is the value at import time; the
    // point of the live binding is that a re-read sees the reassignment.
    expect(bd).toContain("Inter");
    applyThemePalette("mist");
    const { bd: current } = await import("./theme.js");
    expect(current).toContain("DM Sans");
  });
});

describe("the filled-primary tone", () => {
  // A university publishes its brand hue for print, not for white 14px labels:
  // TU Delft's #00A6D6 carries white at 2.83:1 and fails WCAG AA. P.brandFill
  // is that hue darkened until it passes, so a filled button is legible for
  // every tenant without anyone hand-picking a second colour per brand.
  it("derives a white-on-brand fill that clears AA, per tenant", () => {
    applyBranding({ primary: "#00A6D6", navy: "#0C2340" });
    expect(contrastOnWhite(P.cyan)).toBeLessThan(4.5);
    expect(contrastOnWhite(P.brandFill)).toBeGreaterThanOrEqual(4.5);
  });

  it("leaves a brand hue that already passes exactly as the university publishes it", () => {
    applyBranding(TUM_BRANDING);
    expect(contrastOnWhite("#0065BD")).toBeGreaterThanOrEqual(4.5);
    expect(P.brandFill).toBe("#0065BD");
  });

  it("survives a variant switch, which runs on every route change", () => {
    applyBranding({ primary: "#00A6D6", navy: "#0C2340" });
    const filled = P.brandFill;
    applyThemePalette("mist");
    expect(P.brandFill).toBe(filled);
    applyThemePalette(null);
    expect(P.brandFill).toBe(filled);
  });
});
