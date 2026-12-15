// @vitest-environment jsdom
// CookieBanner — trigger, equal prominence, and focus behaviour.
//
// Rewritten 2026-09-10. The previous version asserted a timing mechanism (wait
// for App.jsx's "aePlanner:activated" event, then 8 s) that has been deleted:
// production had received ZERO analytics events ever, because in practice no
// student ever got far enough to be asked. Mounting is the trigger now, and
// <SignedIn> in main.jsx decides when that happens.
//
// The load-bearing test here is "equal prominence": it reads both buttons' real
// styles and fails if they diverge. A comment asking future editors to keep the
// decline button equal sat directly above two unequal buttons for months — the
// GDPR rule only holds if something enforces it.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const decided = { value: false };
const saveConsent = vi.fn();
const onConsentGranted = vi.fn();

vi.mock("../lib/posthog.js", () => ({
  hasDecided: () => decided.value,
  saveConsent: (...a) => saveConsent(...a),
  onConsentGranted: (...a) => onConsentGranted(...a),
}));
vi.mock("../lib/i18n.js", () => ({ t: (s) => s }));

const { default: CookieBanner } = await import("./CookieBanner.jsx");

const banner = () => screen.queryByRole("dialog", { name: "Analytics consent" });
const acceptBtn = () => screen.getByRole("button", { name: "Accept" });
const declineBtn = () => screen.getByRole("button", { name: "Decline" });

beforeEach(() => {
  decided.value = false;
  saveConsent.mockClear();
  onConsentGranted.mockClear();
});

afterEach(cleanup);

describe("CookieBanner trigger", () => {
  it("appears immediately on mount — no timer, no event needed", () => {
    render(<CookieBanner />);
    expect(banner()).not.toBeNull();
  });

  it("never appears once a decision is already on record", () => {
    decided.value = true;
    render(<CookieBanner />);
    expect(banner()).toBeNull();
  });

  it("does not depend on the old aePlanner:activated event, and is unharmed by it", () => {
    render(<CookieBanner />);
    fireEvent(window, new Event("aePlanner:activated"));
    expect(banner()).not.toBeNull();
  });

  it("blocks the page — it is a modal dialog, per the 2026-09-10 founder decision", () => {
    render(<CookieBanner />);
    expect(banner()?.getAttribute("aria-modal")).toBe("true");
  });
});

describe("CookieBanner decisions", () => {
  it("Accept grants consent exactly once and closes", () => {
    render(<CookieBanner />);
    fireEvent.click(acceptBtn());
    expect(onConsentGranted).toHaveBeenCalledTimes(1);
    expect(saveConsent).not.toHaveBeenCalled();
    expect(banner()).toBeNull();
  });

  it("Decline records the refusal exactly once and closes", () => {
    render(<CookieBanner />);
    fireEvent.click(declineBtn());
    expect(saveConsent).toHaveBeenCalledTimes(1);
    expect(saveConsent).toHaveBeenCalledWith(false);
    expect(onConsentGranted).not.toHaveBeenCalled();
    expect(banner()).toBeNull();
  });

  it("Escape does not consent, and does not silently close — silence is not consent", () => {
    render(<CookieBanner />);
    fireEvent.keyDown(banner(), { key: "Escape" });
    expect(onConsentGranted).not.toHaveBeenCalled();
    expect(saveConsent).not.toHaveBeenCalled();
    expect(banner()).not.toBeNull();
  });

  // W6 (2026-09-22) proposed making Escape decline non-essential analytics and
  // releasing the Tab trap. The founder REJECTED it the same day ("cookies must
  // not be dismissed with esc"): it is a legal-posture change, not a friction
  // fix. The same pass DID give the new guide coach mark an Escape dismiss —
  // an ignorable hint carries no consent semantics — so the distinction has to
  // be enforced here, not just remembered. Both properties, asserted together:
  // Escape changes nothing at all, and Tab still cycles inside the dialog.
  it("still ignores Escape and still traps Tab — W6 did not touch this banner", () => {
    render(<CookieBanner />);
    const dialog = banner();

    for (const key of ["Escape", "Esc"]) {
      fireEvent.keyDown(dialog, { key });
    }
    expect(banner()).not.toBeNull();
    expect(saveConsent).not.toHaveBeenCalled();
    expect(onConsentGranted).not.toHaveBeenCalled();

    // Tab off the last focusable control wraps back to the first rather than
    // escaping into the page behind.
    const focusables = [...dialog.querySelectorAll("button, a[href]")];
    expect(focusables.length).toBeGreaterThan(1);
    focusables[focusables.length - 1].focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(focusables[0]);
  });
});

describe("CookieBanner GDPR shape", () => {
  // The one that matters: if a later edit makes Accept bigger or bolder than
  // Decline, that is a dark pattern and this fails.
  it("Accept and Decline are identical in size, weight and padding", () => {
    render(<CookieBanner />);
    const a = acceptBtn().style;
    const d = declineBtn().style;
    for (const prop of ["fontSize", "fontWeight", "padding", "minHeight", "borderRadius", "flex"]) {
      expect(d[prop]).toBe(a[prop]);
    }
  });

  it("both actions are real buttons, one click each, same screen", () => {
    render(<CookieBanner />);
    expect(acceptBtn().getAttribute("type")).toBe("button");
    expect(declineBtn().getAttribute("type")).toBe("button");
  });

  it("focus lands on the dialog, never pre-selecting the consenting answer", () => {
    render(<CookieBanner />);
    expect(document.activeElement).toBe(banner());
    expect(document.activeElement).not.toBe(acceptBtn());
  });

  it("takes its radius from the theme token, not a literal, per DESIGN.md", () => {
    render(<CookieBanner />);
    // Was "0px" — the flat variant's value, hardcoded. Radius is now
    // per-variant (0px on TUM, 10px under Cool mist); the guarantee this file
    // can still make in jsdom is that the component reads the token.
    expect(acceptBtn().style.borderRadius).toBe("var(--r-btn)");
  });
});
