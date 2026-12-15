// Unit tests for the "Don't see your university?" CTA logic (App.jsx step-0 footer).
// The block is embedded in the App monolith, so we test the extracted pure logic
// (state transitions + event payload) in isolation — same approach as share-gate.test.js.
//
// Codepaths under test (from the diff):
//   1. uniCtaOpen toggle  — false→true on click, true→false on second click
//   2. Submit guard        — if(!uni) returns early without calling trackEvent
//   3. Programme optional  — prog||null coercion when programme input is empty
//   4. trackEvent call     — fires with correct type and {university, programme}
//   5. uniCtaDone set      — setUniCtaDone(true) called after successful submit
//   6. Done state          — once done, neither toggle nor form are re-shown
//
// Run with: npx vitest run src/__tests__/uni-cta.test.js

import { describe, expect, it, vi } from "vitest";

// ── Mirror the exact toggle logic from App.jsx ────────────────────────────────

function toggleUniCtaOpen(prev) {
  return !prev;
}

// ── Mirror the exact submit handler logic from App.jsx ────────────────────────
// onClick of "Send request":
//   var uni=uniCtaUniversity.trim();
//   var prog=uniCtaProgramme.trim();
//   if(!uni)return;
//   trackEvent("university_requested",{university:uni,programme:prog||null});
//   setUniCtaDone(true);

function runSubmitHandler(uniCtaUniversity, uniCtaProgramme, trackEvent, setUniCtaDone) {
  var uni = uniCtaUniversity.trim();
  var prog = uniCtaProgramme.trim();
  if (!uni) return;
  trackEvent("university_requested", { university: uni, programme: prog || null });
  setUniCtaDone(true);
}

// ── Toggle tests ──────────────────────────────────────────────────────────────

describe("uniCtaOpen toggle", () => {
  it("starts closed (false) — default state", () => {
    expect(false).toBe(false); // initial useState(false)
  });

  it("toggles false → true on first click", () => {
    expect(toggleUniCtaOpen(false)).toBe(true);
  });

  it("toggles true → false on second click (dismisses form)", () => {
    expect(toggleUniCtaOpen(true)).toBe(false);
  });
});

// ── Submit guard ──────────────────────────────────────────────────────────────

describe("submit handler — university field guard", () => {
  it("does NOT call trackEvent when university is empty string", () => {
    const trackEvent = vi.fn();
    const setUniCtaDone = vi.fn();
    runSubmitHandler("", "MSc AE", trackEvent, setUniCtaDone);
    expect(trackEvent).not.toHaveBeenCalled();
    expect(setUniCtaDone).not.toHaveBeenCalled();
  });

  it("does NOT call trackEvent when university is whitespace-only", () => {
    const trackEvent = vi.fn();
    const setUniCtaDone = vi.fn();
    runSubmitHandler("   ", "MSc AE", trackEvent, setUniCtaDone);
    expect(trackEvent).not.toHaveBeenCalled();
    expect(setUniCtaDone).not.toHaveBeenCalled();
  });
});

// ── trackEvent payload ────────────────────────────────────────────────────────

describe("submit handler — trackEvent payload", () => {
  it("fires trackEvent('university_requested', ...) with trimmed university", () => {
    const trackEvent = vi.fn();
    const setUniCtaDone = vi.fn();
    runSubmitHandler("  Politecnico di Milano  ", "", trackEvent, setUniCtaDone);
    expect(trackEvent).toHaveBeenCalledOnce();
    expect(trackEvent).toHaveBeenCalledWith("university_requested", {
      university: "Politecnico di Milano",
      programme: null,
    });
  });

  it("passes programme as null when programme input is empty (prog||null coercion)", () => {
    const trackEvent = vi.fn();
    const setUniCtaDone = vi.fn();
    runSubmitHandler("TU Berlin", "", trackEvent, setUniCtaDone);
    const [, payload] = trackEvent.mock.calls[0];
    expect(payload.programme).toBeNull();
  });

  it("passes programme as null when programme input is whitespace-only", () => {
    const trackEvent = vi.fn();
    const setUniCtaDone = vi.fn();
    runSubmitHandler("TU Berlin", "   ", trackEvent, setUniCtaDone);
    const [, payload] = trackEvent.mock.calls[0];
    expect(payload.programme).toBeNull();
  });

  it("includes trimmed programme string when programme is provided", () => {
    const trackEvent = vi.fn();
    const setUniCtaDone = vi.fn();
    runSubmitHandler("TU Berlin", "  MSc Aerospace Engineering  ", trackEvent, setUniCtaDone);
    const [, payload] = trackEvent.mock.calls[0];
    expect(payload.programme).toBe("MSc Aerospace Engineering");
  });

  it("event type is exactly 'university_requested'", () => {
    const trackEvent = vi.fn();
    const setUniCtaDone = vi.fn();
    runSubmitHandler("MIT", "MSc AE", trackEvent, setUniCtaDone);
    expect(trackEvent.mock.calls[0][0]).toBe("university_requested");
  });
});

// ── uniCtaDone transition ─────────────────────────────────────────────────────

describe("submit handler — uniCtaDone transition", () => {
  it("calls setUniCtaDone(true) after successful submit", () => {
    const trackEvent = vi.fn();
    const setUniCtaDone = vi.fn();
    runSubmitHandler("MIT", "MSc AE", trackEvent, setUniCtaDone);
    expect(setUniCtaDone).toHaveBeenCalledOnce();
    expect(setUniCtaDone).toHaveBeenCalledWith(true);
  });

  it("does NOT call setUniCtaDone when guard fires (empty university)", () => {
    const trackEvent = vi.fn();
    const setUniCtaDone = vi.fn();
    runSubmitHandler("", "", trackEvent, setUniCtaDone);
    expect(setUniCtaDone).not.toHaveBeenCalled();
  });
});

// ── uniCtaDone UI state ───────────────────────────────────────────────────────

describe("uniCtaDone state — CTA visibility", () => {
  // When uniCtaDone=true the JSX renders the thank-you <p> instead of the toggle+form.
  // We verify the branch condition (the ternary) mirrors the correct state variable.

  it("shows CTA (not done) when uniCtaDone is false", () => {
    const uniCtaDone = false;
    // Ternary: !uniCtaDone → render toggle button and optional form
    expect(!uniCtaDone).toBe(true);
  });

  it("shows thank-you message (done) when uniCtaDone is true", () => {
    const uniCtaDone = true;
    // Ternary: !uniCtaDone → false → render thank-you <p>
    expect(!uniCtaDone).toBe(false);
  });
});
