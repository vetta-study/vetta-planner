// @vitest-environment jsdom
// plan_b_generated — the denominator plan_b_compared has never had
// (docs/analytics-spec.md §16.5).
//
// The spec left this unfired because "the correct trigger is ambiguous (Plan B
// can arrive by AI, clone or blank)". It is not ambiguous in the code: those
// are three separate buttons in this component, and these cases pin one event
// per button with the matching `method`, so the enum cannot drift away from the
// UI without a red test.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trackEvent } from "../lib/track.js";
import { PlanBSetup } from "./PlanBSetup.jsx";

vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));

const PLAN_A = [{ course: { code: "AE1110", ec: 5 }, assignedQ: 1, compulsory: true }];

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function mount(overrides = {}) {
  const props = {
    effectiveTrackB: "ASM",
    effectiveProfileB: "MM",
    setTrackB: vi.fn(),
    setProfileB: vi.fn(),
    setPlanB: vi.fn(),
    planA: PLAN_A,
    mkPlan: vi.fn(() => []),
    askAI: vi.fn(),
    ...overrides,
  };
  render(<PlanBSetup {...props} />);
  return props;
}

const generated = () =>
  vi
    .mocked(trackEvent)
    .mock.calls.filter((c) => c[0] === "plan_b_generated")
    .map((c) => c[1]);

describe("plan_b_generated", () => {
  it("does not fire on render — only a click creates a Plan B", () => {
    mount();
    expect(generated()).toHaveLength(0);
  });

  it("fires once with method 'ai' from the AI button", () => {
    const props = mount();
    fireEvent.click(screen.getByRole("button", { name: "Generate Plan B with AI" }));
    expect(generated()).toEqual([{ method: "ai" }]);
    // Still does the thing it was already doing.
    expect(props.setPlanB).toHaveBeenCalledTimes(1);
    expect(props.askAI).toHaveBeenCalledTimes(1);
  });

  it("fires once with method 'clone' from the clone button", () => {
    const props = mount();
    fireEvent.click(screen.getByRole("button", { name: "Clone Plan A" }));
    expect(generated()).toEqual([{ method: "clone" }]);
    expect(props.setPlanB).toHaveBeenCalledTimes(1);
  });

  it("fires once with method 'blank' from the blank button", () => {
    const props = mount();
    fireEvent.click(screen.getByRole("button", { name: "Start blank (mandatory courses only)" }));
    expect(generated()).toEqual([{ method: "blank" }]);
    expect(props.setPlanB).toHaveBeenCalledTimes(1);
    expect(props.mkPlan).toHaveBeenCalledTimes(1);
  });

  it("emits exactly one event per click, never one per method", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Clone Plan A" }));
    expect(generated()).toHaveLength(1);
  });

  // The AI button both seeds the skeleton and asks the model. Only one Plan B
  // was created, so only one row may be written.
  it("does not double-count the AI path that also calls askAI", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Generate Plan B with AI" }));
    expect(vi.mocked(trackEvent).mock.calls.filter((c) => c[0] === "plan_b_generated")).toHaveLength(1);
  });

  // A student can discard Plan B and build another one; each is a real
  // generation, so unlike the admin page views this one is deliberately not
  // deduped per session.
  it("counts a second generation after the first was discarded", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Clone Plan A" }));
    cleanup();
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Start blank (mandatory courses only)" }));
    expect(generated()).toEqual([{ method: "clone" }, { method: "blank" }]);
  });

  it("cannot fire from a disabled button before a track is chosen", () => {
    mount({ effectiveTrackB: null, effectiveProfileB: null });
    fireEvent.click(screen.getByRole("button", { name: "Generate Plan B with AI" }));
    expect(generated()).toHaveLength(0);
  });

  // Regression (TUM, 8-11 Oct 2026): askAI built its request from the stale
  // pre-click Plan B, so the reply's stale-answer guard compared against the
  // freshly seeded plan and discarded it. askAI must get the very array that
  // setPlanB got, as the planOverride argument (index 6).
  it("passes the exact plan it seeded to askAI as the plan override", () => {
    const seeded = [{ course: { code: "AE4ASM100", ec: 5 }, assignedQ: 1, compulsory: true }];
    const props = mount({ mkPlan: vi.fn(() => seeded), n: 4, intakeOffset: 2 });
    fireEvent.click(screen.getByRole("button", { name: "Generate Plan B with AI" }));
    expect(props.mkPlan).toHaveBeenCalledWith("ASM", "MM", 4, 2);
    const planGiven = props.setPlanB.mock.calls[0][0];
    expect(planGiven).toBe(seeded);
    const askArgs = props.askAI.mock.calls[0];
    expect(askArgs.slice(0, 4)).toEqual(["", true, "ASM", "MM"]);
    expect(askArgs[6]).toBe(planGiven);
  });

  it("carries only the method enum — no plan contents", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Clone Plan A" }));
    expect(Object.keys(generated()[0])).toEqual(["method"]);
    expect(JSON.stringify(generated()[0])).not.toContain("AE1110");
  });
});
