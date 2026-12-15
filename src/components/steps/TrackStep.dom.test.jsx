// @vitest-environment jsdom
// IDE pilot spec S2 (docs/plans/2026-09-23-ide-tenant.md): a tenant whose
// tracks carry no profiles (IDE's four programmes) must still get a Continue
// button once a track is picked. Every current tenant's tracks have profiles,
// so the last test pins today's behaviour for them.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TrackStep } from "./TrackStep.jsx";

afterEach(cleanup);

function renderStep(props) {
  const base = {
    navStep: vi.fn(),
    tenantName: "Fixture",
    _logoName: "",
    _isExplicitTenant: true,
    _stepFlow: ["track", "aboutYou", "planner"],
    track: "",
    setTrack: vi.fn(),
    profile: "",
    setProfile: vi.fn(),
    mkPlan: vi.fn(() => [{ course: { code: "C1" }, assignedQ: 1, compulsory: true }]),
    n: 8,
    intakeOffset: 0,
    planA: [],
    setPlanA: vi.fn(),
  };
  const all = { ...base, ...props };
  return { ...render(<TrackStep {...all} />), props: all };
}

describe("TrackStep — tracks without profiles (S2)", () => {
  const NO_PROFILES = { IPD: { name: "Integrated Product Design", profiles: {} } };

  it("shows no Continue before a track is picked", () => {
    renderStep({ TRACKS: NO_PROFILES });
    expect(screen.queryAllByRole("button", { name: "Continue" })).toHaveLength(0);
  });

  it("shows Continue once a profile-less track is picked, and it seeds the plan with profile ''", () => {
    const { props } = renderStep({ TRACKS: NO_PROFILES, track: "IPD" });
    const buttons = screen.getAllByRole("button", { name: "Continue" });
    // One desktop copy; the show-mobile copy is display:none until the phone
    // media query flips it, exactly like the pair a profiled track gets.
    expect(buttons).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Continue", hidden: true })).toHaveLength(2);
    fireEvent.click(buttons[0]);
    expect(props.mkPlan).toHaveBeenCalledWith("IPD", "", 8, 0);
    expect(props.setPlanA).toHaveBeenCalledWith([{ course: { code: "C1" }, assignedQ: 1, compulsory: true }]);
    expect(props.navStep).toHaveBeenCalledWith(2);
  });

  it("zero change: a track with profiles still needs a profile before Continue shows", () => {
    const WITH_PROFILES = { ASM: { name: "Aerospace Structures", profiles: { MM: "Materials" } } };
    renderStep({ TRACKS: WITH_PROFILES, track: "ASM", profile: "" });
    expect(screen.queryAllByRole("button", { name: "Continue" })).toHaveLength(0);
    cleanup();
    renderStep({ TRACKS: WITH_PROFILES, track: "ASM", profile: "MM" });
    expect(screen.getAllByRole("button", { name: "Continue", hidden: true })).toHaveLength(2);
  });
});
