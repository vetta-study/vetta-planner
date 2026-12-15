// @vitest-environment jsdom
//
// The token contract. Vitest stubs CSS imports, so the stylesheet under test is
// read off disk and injected as a <style> — that way jsdom's cascade actually
// resolves the custom properties and these assertions mean something. What this
// file guards is the wiring, not the look: that each theme variant produces the
// radius/elevation set DESIGN.md specifies, and that the flat override cannot
// silently reach back over TU Delft's student surface.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

// jsdom rewrites import.meta.url to an http: URL, so resolve from the repo
// root (vitest runs with cwd = project root) instead.
const read = (name) => readFileSync(join(process.cwd(), "src/styles", name), "utf8");
const TOKENS_CSS = read("tokens.css");
const TUM_CSS = read("tum-theme.css");
const LEGACY_CSS = read("legacy-flat.css");

// jsdom implements @media screen, but not as "screen matches by default" —
// strip the wrapper so the mist block is evaluated. The wrapper's real job is
// keeping mist out of the print stylesheet, asserted separately below.
function withoutScreenWrapper(css) {
  const open = css.indexOf("@media screen {");
  if (open === -1) return css;
  // Brace-count to the wrapper's own closing brace rather than assuming it is
  // the last one in the file — otherwise appending any rule after the block
  // silently drops it from the injected stylesheet, and the tests below keep
  // passing while covering less.
  let depth = 0;
  let i = open + "@media screen {".length - 1;
  for (; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) break;
  }
  const inner = css.slice(open + "@media screen {".length, i);
  return css.slice(0, open) + inner + css.slice(i + 1);
}

function token(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

beforeAll(() => {
  const style = document.createElement("style");
  style.textContent = withoutScreenWrapper(TOKENS_CSS);
  document.head.appendChild(style);
});

afterEach(() => {
  document.documentElement.removeAttribute("data-tenant");
  document.documentElement.removeAttribute("data-theme");
});

describe("theme tokens", () => {
  it("gives the neutral default the look every non-corporate tenant had", () => {
    expect(token("--r-card")).toBe("12px");
    expect(token("--r-btn")).toBe("4px");
    expect(token("--shadow-card")).toBe("none");
  });

  it("flattens every radius and elevation for TUM", () => {
    document.documentElement.setAttribute("data-tenant", "tum");
    for (const name of ["--r-sm", "--r-md", "--r-btn", "--r-card", "--r-col", "--r-lg", "--r-modal", "--r-pill"]) {
      expect(token(name), name).toBe("0px");
    }
    for (const name of ["--shadow-card", "--shadow-menu", "--shadow-modal", "--shadow-chrome"]) {
      expect(token(name), name).toBe("none");
    }
  });

  it("gives Cool mist the radii and elevation DESIGN.md specifies", () => {
    document.documentElement.setAttribute("data-tenant", "tudelft");
    document.documentElement.setAttribute("data-theme", "mist");
    expect(token("--r-btn")).toBe("10px");
    expect(token("--r-card")).toBe("14px");
    // Matches the approved canvas, which draws the column panel and modals at
    // the same 18px. DESIGN.md carried 16px from 2026-09-11 morning until the
    // boards were re-read that afternoon.
    expect(token("--r-col")).toBe("18px");
    expect(token("--r-modal")).toBe("18px");
    expect(token("--r-pill")).toBe("999px");
    expect(token("--shadow-card")).not.toBe("none");
    expect(token("--shadow-modal")).not.toBe("none");
    expect(token("--font")).toContain("DM Sans");
  });

  it("lets mist win over the flat tenant attribute where the two collide", () => {
    // This is no longer hypothetical: since 2026-09-11 TUM itself carries
    // data-tenant="tum" AND data-theme="mist" on its student routes. The two
    // selectors have equal specificity, so only source order decides — and a
    // half-flat student surface is the worst failure this file can prevent.
    document.documentElement.setAttribute("data-tenant", "tum");
    document.documentElement.setAttribute("data-theme", "mist");
    expect(token("--r-card")).toBe("14px");
    expect(token("--r-col")).toBe("18px");
    expect(token("--shadow-card")).not.toBe("none");
  });

  it("keeps the flat block above the mist block, which is what makes that hold", () => {
    expect(TOKENS_CSS.indexOf('html[data-tenant="tum"]')).toBeLessThan(TOKENS_CSS.indexOf("@media screen {"));
  });
});

describe("stylesheet scoping (the TUM guard)", () => {
  // Comments mention the other tenant on purpose; selectors must not.
  const selectorsOf = (css) =>
    css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("}")
      .map((block) => block.split("{")[0].trim())
      .filter(Boolean);

  it("keeps tum-theme.css scoped to TUM, and off anything wearing mist", () => {
    const selectors = selectorsOf(TUM_CSS);
    // Without this the loop below passes on an empty list — a guard that
    // reports green while checking nothing is worse than no guard.
    expect(selectors.length).toBeGreaterThanOrEqual(3);
    for (const selector of selectors) {
      expect(selector, selector).toContain('[data-tenant="tum"]');
      expect(selector, selector).not.toContain("tudelft");
      // Every rule in that file wins with !important, so an unguarded one
      // cancels Cool mist outright now that TUM is in MIST_SLUGS — Helvetica
      // over DM Sans, radius 0 over every soft corner. jsdom does not resolve
      // !important across stylesheets, so no rendering test would catch it:
      // this string check is the guard.
      expect(selector, selector).toContain(':not([data-theme="mist"])');
    }
  });

  it("keeps the frozen TU Delft override off anything wearing mist", () => {
    // legacy-flat.css is what keeps /legal, /changelog and /owner byte-identical.
    // Without the :not() guard it would flatten the student planner too.
    const selectors = selectorsOf(LEGACY_CSS);
    expect(selectors.length).toBeGreaterThanOrEqual(3);
    for (const selector of selectors) {
      expect(selector, selector).toContain('[data-tenant="tudelft"]');
      expect(selector, selector).toContain(':not([data-theme="mist"])');
    }
  });

  it("leaves the PDF export alone by keeping every mist rule under @media screen", () => {
    const screenStart = TOKENS_CSS.indexOf("@media screen {");
    expect(screenStart).toBeGreaterThan(-1);
    const beforeScreen = TOKENS_CSS.slice(0, screenStart);
    expect(beforeScreen).not.toContain('data-theme="mist"');
  });
});
