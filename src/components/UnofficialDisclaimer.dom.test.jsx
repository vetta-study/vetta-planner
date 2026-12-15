// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as UnofficialDisclaimer from "./UnofficialDisclaimer.jsx";
import { DisclaimerFooter, HeroDisclaimer, isGuideCoursePath } from "./UnofficialDisclaimer.jsx";

const STORAGE_KEY = "aePlanner.disclaimerAcknowledged.v1";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

// W6 part 1 (2026-09-22). The first-run disclaimer used to be a z-9999
// full-screen overlay that main.jsx mounted over the landing hero — which was
// already showing its own AI-disclaimer box. The wording and the acknowledge
// control moved INTO that box. The storage contract did not move: same key,
// same value shape, same "write it once" behaviour, so storage.js's
// CONSENT_KEYS entry and every already-acknowledged browser are untouched.
describe("HeroDisclaimer", () => {
  it("renders inline, never as a modal overlay", () => {
    const { container } = render(<HeroDisclaimer />);

    expect(screen.queryByRole("dialog")).toBeNull();
    // Nothing fixed, nothing covering the page.
    const box = container.firstChild;
    expect(box.style.position).not.toBe("fixed");
    expect(box.style.inset).toBe("");
  });

  it("no longer exports the full-screen FirstRunDisclaimer at all", () => {
    expect(UnofficialDisclaimer.FirstRunDisclaimer).toBeUndefined();
  });

  it("offers the acknowledge control to a first-time visitor and persists the ack", () => {
    render(<HeroDisclaimer />);

    const ack = screen.getByRole("button", { name: /I understand.+continue/ });
    fireEvent.click(ack);

    expect(screen.queryByRole("button", { name: /I understand.+continue/ })).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeTruthy();
    // An ISO timestamp, exactly as the modal wrote — not "1", not "true".
    expect(Number.isNaN(Date.parse(localStorage.getItem(STORAGE_KEY)))).toBe(false);
  });

  it("keeps the disclaimer text but drops the control once acknowledgement is stored", () => {
    localStorage.setItem(STORAGE_KEY, "2026-07-28T00:00:00.000Z");

    render(<HeroDisclaimer />);

    expect(screen.queryByRole("button", { name: /I understand.+continue/ })).toBeNull();
    expect(screen.getByText(/unofficial/)).toBeTruthy();
  });

  it("does not rewrite an existing acknowledgement", () => {
    localStorage.setItem(STORAGE_KEY, "2026-07-28T00:00:00.000Z");

    render(<HeroDisclaimer />);

    expect(localStorage.getItem(STORAGE_KEY)).toBe("2026-07-28T00:00:00.000Z");
  });
});

// tum-sandbox is the disposable multi-semester clone of TUM (docs/plans/
// multi-semester-structure-plan.md §8). Live QA on 2026-08-22 caught both
// halves of this: the sandbox showed a footer TUM itself never shows, and its
// generic English fallback ended up embedded in the German sentence.
describe("TUM family", () => {
  function visit(slug) {
    window.history.pushState({}, "", `/${slug}`);
  }

  afterEach(() => {
    window.history.pushState({}, "", "/");
  });

  it("hides the persistent footer on tum and on tum-sandbox alike", () => {
    visit("tum");
    const tum = render(<DisclaimerFooter />);
    expect(tum.container.querySelector("footer")).toBeNull();
    cleanup();

    visit("tum-sandbox");
    const sandbox = render(<DisclaimerFooter />);
    expect(sandbox.container.querySelector("footer")).toBeNull();
  });

  it("still shows the footer for a tenant outside the family", () => {
    visit("tudelft");
    const { container } = render(<DisclaimerFooter />);
    expect(container.querySelector("footer")).toBeTruthy();
  });

  it("names TUMonline in the hero box on tum-sandbox, not the generic fallback", () => {
    visit("tum-sandbox");
    const { container } = render(<HeroDisclaimer />);
    expect(container.textContent).toContain("TUMonline");
    expect(container.textContent).not.toContain("your faculty’s official course catalogue");
    expect(container.textContent).not.toContain("your faculty's official course catalogue");
  });
});

describe("study guide course pages", () => {
  afterEach(() => {
    window.history.pushState({}, "", "/");
  });

  it("recognises only a guide course path", () => {
    expect(isGuideCoursePath("/tudelft/guide/course/AE4205")).toBe(true);
    expect(isGuideCoursePath("/tudelft/guide")).toBe(false);
    expect(isGuideCoursePath("/tudelft/guide/track/SET")).toBe(false);
    expect(isGuideCoursePath("/tudelft")).toBe(false);
    expect(isGuideCoursePath(undefined)).toBe(false);
  });

  it("leaves the footer off on a guide course page, keeps it on the guide landing", () => {
    window.history.pushState({}, "", "/tudelft/guide/course/AE4205");
    const course = render(<DisclaimerFooter pathname="/tudelft/guide/course/AE4205" />);
    expect(course.container.querySelector("footer")).toBeNull();
    cleanup();
    window.history.pushState({}, "", "/tudelft/guide");
    const landing = render(<DisclaimerFooter pathname="/tudelft/guide" />);
    expect(landing.container.querySelector("footer")).toBeTruthy();
  });
});

// The footer is fixed to the bottom edge; the phone progress bar and the study
// guide's Filter bar are too. They read --disclaimer-h to sit on top of it
// (index.html), so the footer must publish it while shown and clear it after.
describe("published footer height", () => {
  const root = () => document.documentElement.style;

  afterEach(() => {
    window.history.pushState({}, "", "/");
  });

  it("sets --disclaimer-h and --bar-safe while the footer is on screen, clears both on unmount", () => {
    window.history.pushState({}, "", "/tudelft");
    const { unmount, container } = render(<DisclaimerFooter pathname="/tudelft" />);
    expect(container.querySelector("footer")).toBeTruthy();
    // jsdom has no layout, so offsetHeight is 0 — the contract is that the
    // property exists, in px.
    expect(root().getPropertyValue("--disclaimer-h")).toMatch(/^\d+px$/);
    expect(root().getPropertyValue("--bar-safe")).toBe("0px");
    unmount();
    expect(root().getPropertyValue("--disclaimer-h")).toBe("");
    expect(root().getPropertyValue("--bar-safe")).toBe("");
  });

  it("never publishes on TUM, where the footer is not rendered", () => {
    window.history.pushState({}, "", "/tum");
    const { container } = render(<DisclaimerFooter pathname="/tum" />);
    expect(container.querySelector("footer")).toBeNull();
    expect(root().getPropertyValue("--disclaimer-h")).toBe("");
  });
});
