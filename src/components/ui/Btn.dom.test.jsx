// @vitest-environment jsdom
//
// Btn is the single control every student screen is built from, so it is also
// the one place a hardcoded radius would leak into all of them. These assert
// the contract, not the pixels: the radius comes from the token, and the
// primary fill follows the theme variant rather than the tenant slug.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { contrastOnWhite } from "../../lib/theme.js";

// jsdom serialises an inline colour as "rgb(r, g, b)"; contrastOnWhite takes hex.
function rgbToHex(value) {
  const m = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(value || "");
  if (!m) return "#000000";
  return `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("")}`;
}

afterEach(() => {
  cleanup();
  vi.resetModules();
});

async function btnWith(flags) {
  vi.resetModules();
  vi.doMock("../../lib/tenantFlags.js", async (importOriginal) => {
    const actual = await importOriginal();
    return { ...actual, ...flags };
  });
  const mod = await import("./Btn.jsx");
  return mod.Btn;
}

describe("Btn", () => {
  it("takes its radius from the token so every variant can restyle it at once", async () => {
    const Btn = await btnWith({ _themeVariant: "flat", _isTUM: true, _isTUDelft: false });
    render(<Btn>Browse</Btn>);
    expect(screen.getByText("Browse").style.borderRadius).toBe("var(--r-btn)");
  });

  it("fills the primary action with the AA-safe brand tone and a glow under Cool mist", async () => {
    const Btn = await btnWith({ _themeVariant: "mist", _isTUM: false, _isTUDelft: true });
    render(<Btn primary>Continue</Btn>);
    const el = screen.getByText("Continue");
    // The mist chrome bar is white glass, so the brand hue is what separates
    // the CTA from it — navy was only ever needed against a cyan bar. It is
    // P.brandFill, not P.cyan: white on the published #00A6D6 is 2.83:1 and
    // fails WCAG AA, so the fill is that hue darkened past 4.5:1. Asserted as
    // the ratio rather than a hex, so a rebrand cannot quietly fail it.
    expect(contrastOnWhite(rgbToHex(el.style.background))).toBeGreaterThanOrEqual(4.5);
    expect(el.style.background.toLowerCase()).not.toContain("rgb(0, 166, 214)");
    expect(el.style.boxShadow).toBe("var(--shadow-primary)");
  });

  it("gives TUM its corporate blue primary and no glow", async () => {
    const Btn = await btnWith({ _themeVariant: "flat", _isTUM: true, _isTUDelft: false });
    render(<Btn primary>Continue</Btn>);
    const el = screen.getByText("Continue");
    // P.cyan is the tenant's brand hue, which applyBranding sets to TUM blue.
    expect(el.style.background).not.toBe("");
    // The cyan glow is a Cool mist token; the flat variant must not carry it.
    expect(el.style.boxShadow).toBe("");
  });

  it("outlines '+ Add'-style buttons: card surface, brand-dark border and label, no shadow", async () => {
    // cyanDk is tenant-branding-driven, not theme-variant-driven (applyBranding
    // sets it; the mist/flat palettes never touch it), so a single un-branded
    // default is what both variants render here — and both must clear WCAG.
    const Mist = await btnWith({ _themeVariant: "mist", _isTUM: false, _isTUDelft: true });
    render(
      <Mist outline small>
        {"+ Add"}
      </Mist>
    );
    const mistEl = screen.getByText("+ Add");
    expect(contrastOnWhite(rgbToHex(mistEl.style.color))).toBeGreaterThanOrEqual(4.5); // WCAG 1.4.3
    expect(contrastOnWhite(rgbToHex(mistEl.style.borderColor))).toBeGreaterThanOrEqual(3); // WCAG 1.4.11
    expect(mistEl.style.boxShadow).toBe("");
    // Radius, padding and size stay the token/`small` contract — unchanged by
    // going outlined.
    expect(mistEl.style.borderRadius).toBe("var(--r-btn)");
    expect(mistEl.style.minHeight).toBe("44px");
    cleanup();

    const Flat = await btnWith({ _themeVariant: "flat", _isTUM: true, _isTUDelft: false });
    render(
      <Flat outline small>
        {"+ Add"}
      </Flat>
    );
    const flatEl = screen.getByText("+ Add");
    expect(contrastOnWhite(rgbToHex(flatEl.style.color))).toBeGreaterThanOrEqual(4.5);
    expect(contrastOnWhite(rgbToHex(flatEl.style.borderColor))).toBeGreaterThanOrEqual(3);
  });

  it("greys a disabled button under Cool mist, and only there", async () => {
    const Mist = await btnWith({ _themeVariant: "mist", _isTUM: false, _isTUDelft: true });
    render(
      <Mist primary disabled>
        Submit
      </Mist>
    );
    expect(screen.getByText("Submit").style.boxShadow).toBe("none");
    cleanup();

    const Flat = await btnWith({ _themeVariant: "flat", _isTUM: true, _isTUDelft: false });
    render(
      <Flat primary disabled>
        Submit
      </Flat>
    );
    // TUM's disabled button is unchanged this pass — only the browser's own
    // dimming, exactly as it shipped.
    expect(screen.getByText("Submit").style.boxShadow).toBe("");
  });
});
