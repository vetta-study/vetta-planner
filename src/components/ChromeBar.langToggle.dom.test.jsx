// @vitest-environment jsdom
//
// The DE/EN toggle is a TUM-only control (`featureFlags.bilingualDe`, set in
// tum.config.json alone), and it was drawn for a SOLID brand chrome bar: white
// hairlines, white ink, brand fill behind the active half. Cool mist turns that
// bar into white glass — the same control there is white-on-white, so the
// inactive half vanishes and the active half is a floating blue box.
//
// Mist renders the segmented-pill pattern from the canvas board "Year 2 (TUM)"
// instead. Both variants are asserted: the flat path is what TUM ships today and
// must not move.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `corporate` null = the real _isTUM/_isTUDelft bindings; false forces both off.
const h = vi.hoisted(() => ({ variant: "mist", corporate: null }));

vi.mock("../lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _themeVariant() {
      return h.variant;
    },
    get _isTUM() {
      return h.corporate === null ? actual._isTUM : h.corporate;
    },
    get _isTUDelft() {
      return h.corporate === null ? actual._isTUDelft : h.corporate;
    },
  };
});

import { ChromeBar, LangToggle } from "./ChromeBar.jsx";

beforeEach(() => {
  h.variant = "mist";
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function segs() {
  return [screen.getByText("EN"), screen.getByText("DE")];
}

describe("LangToggle under Cool mist", () => {
  it("reads as a segmented pill on a tab-track groove, not white-on-glass", () => {
    render(<LangToggle />);
    const groove = screen.getByText("EN").parentElement;
    const grooveStyle = groove.getAttribute("style");
    expect(grooveStyle).toContain("var(--tab-track)");
    expect(grooveStyle).toContain("var(--r-pill)");

    const [en, de] = segs();
    // Active half: white pill, dark ink, and deliberately NO shadow — the
    // founder asked for it removed (2026-09-22); on a 3px groove it read as a
    // smudge. Asserted as an absence so it cannot creep back in.
    expect(en.getAttribute("style")).toContain("var(--r-pill)");
    expect(en.getAttribute("style")).not.toContain("box-shadow");
    expect(en.getAttribute("style")).not.toContain("rgba(255, 255, 255, 0.35)");
    expect(en.getAttribute("style")).not.toContain("color: rgb(255, 255, 255)");
    // Inactive half: secondary ink on the groove, no shadow of its own.
    expect(de.getAttribute("style")).not.toContain("box-shadow");
    expect(de.getAttribute("style")).not.toContain("color: rgb(255, 255, 255)");
  });

  it("keeps a 44px control footprint once the groove's own padding is added back", () => {
    render(<LangToggle />);
    // 38px segment + 3px padding top and bottom.
    expect(screen.getByText("EN").getAttribute("style")).toContain("height: 38px");
    expect(screen.getByText("EN").parentElement.getAttribute("style")).toContain("padding: 3px");
  });
});

describe("LangToggle under the corporate variant", () => {
  beforeEach(() => {
    h.variant = "flat";
  });

  it("stays the square white-on-brand control TUM ships today", () => {
    render(<LangToggle />);
    const groove = screen.getByText("EN").parentElement;
    expect(groove.getAttribute("style")).not.toContain("var(--tab-track)");

    const [en, de] = segs();
    expect(en.getAttribute("style")).toContain("var(--r-sm)");
    expect(en.getAttribute("style")).toContain("rgba(255, 255, 255, 0.35)");
    expect(en.getAttribute("style")).toContain("height: 44px");
    expect(en.getAttribute("style")).not.toContain("box-shadow");
    expect(de.getAttribute("style")).toContain("color: rgb(255, 255, 255)");
  });
});

// 06-spec §4.2: `anyMistTenant` is an opt-in for the study guide. It renders
// the bar on a mist tenant such as tudelft-ide ONLY when passed — the planner,
// LandingStep and Coordinator never pass it, so they are unchanged there.
// The tenant is neither TUM nor TU Delft AE here (h.corporate = false).
describe("ChromeBar anyMistTenant", () => {
  beforeEach(() => {
    h.corporate = false;
  });
  afterEach(() => {
    h.corporate = null;
    window.history.pushState({}, "", "/");
  });

  it("renders on tudelft-ide only when anyMistTenant is passed, with its actions", () => {
    window.history.pushState({}, "", "/tudelft-ide/guide");
    const { container, unmount } = render(<ChromeBar tenantName="TU Delft IDE" />);
    expect(container.querySelector(".chrome-bar")).toBeNull();
    unmount();
    render(
      <ChromeBar tenantName="TU Delft IDE" anyMistTenant actions={<button type="button">Shortlist (0)</button>} />
    );
    expect(document.querySelector(".chrome-bar")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Shortlist (0)" })).toBeTruthy();
  });

  it("stays hidden on a non-mist tenant even with anyMistTenant", () => {
    window.history.pushState({}, "", "/polimi/guide");
    const { container } = render(<ChromeBar tenantName="PoliMi" anyMistTenant />);
    expect(container.querySelector(".chrome-bar")).toBeNull();
  });
});
