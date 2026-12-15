// @vitest-environment jsdom
// Multi-semester structure — submit-gate parity (F4 of the multi-semester
// review round): useSubmissions' handleSubmit used to call
// runValidation(activePlanArr, rulesConfig) with no periodCount and no
// withSpanOverrides wrap, so an 8-semester plan with its EC placed in
// Sem 5-8 hit a false blocking total_ec_low at submit while the live
// plan-health strip (App.jsx ~901, which passes n) showed the plan clean.
// The hook now receives periodCount/splitCourseCodes from App.jsx and
// validates the same window/normalization the live strip does.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api.js";
import { useSubmissions } from "./useSubmissions.js";

// trackEvent is a module import in the hook, not an injected option. Mocked so
// these cases never depend on eventQueue's localhost skip to stay off the network.
vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));

vi.mock("../lib/api.js", () => ({
  api: {
    backendEnabled: true,
    createSubmission: vi.fn(async () => ({ submission: { id: 1, status: "pending" } })),
    submissionStatus: vi.fn(async () => ({ pending: null })),
    inbox: vi.fn(async () => ({ messages: [], unreadCount: 0 })),
    mySubmissions: vi.fn(async () => ({ submissions: [] })),
  },
}));

let hookApi;
function Harness(props) {
  hookApi = useSubmissions(props);
  return null;
}

function courseEntry(code, ec, slot, assignedQ) {
  return {
    course: { code, name: code, ec, quarters: [slot], span: 1, category: "elective", type: "elective", prereqs: [] },
    assignedQ,
    displayType: "elective",
    compulsory: false,
  };
}

// 120 EC placed entirely in periods 5-8, each on its congruence-legal slot
// (Sem 5 -> slot 1, Sem 6 -> slot 2, ...).
const N8_PLAN = [5, 6, 7, 8].map((q) => courseEntry(`C${q}`, 30, ((q - 1) % 4) + 1, q));

const RULES = { minTotalEC: 120, maxTotalEC: 124, quarterOverloadEC: 70, quarterUnderloadEC: 12 };

const baseProps = {
  clerkUser: null, // sign-in effects stay dormant; handleSubmit is exercised directly
  _remoteId: { current: "plan-1" },
  planB: null,
  activePlan: "A",
  track: "T1",
  profile: "P1",
  getRulesConfig: () => RULES,
  setToast: () => {},
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  hookApi = undefined;
});

describe("useSubmissions — submit gate honours periodCount (n=8)", () => {
  it("an n=8 plan with 120 EC in periods 5-8 does not emit total_ec_low at submit", async () => {
    render(<Harness {...baseProps} planA={N8_PLAN} periodCount={8} splitCourseCodes={[]} />);
    await act(async () => {
      await hookApi.handleSubmit();
    });
    const v = hookApi.submitValidation;
    expect(v).toBeTruthy();
    expect((v.findings || []).some((f) => f.type === "total_ec_low")).toBe(false);
    expect(v.gate.status).not.toBe("blocked");
  });

  it("control: the same plan validated at the default n=4 window IS blocked (what the fix changed)", async () => {
    render(<Harness {...baseProps} planA={N8_PLAN} />); // periodCount omitted -> defaults to 4
    await act(async () => {
      await hookApi.handleSubmit();
    });
    const v = hookApi.submitValidation;
    expect(v).toBeTruthy();
    expect((v.findings || []).some((f) => f.type === "total_ec_low")).toBe(true);
    expect(v.gate.status).toBe("blocked");
  });
});

// Steady-state request load (pilot reliability plan, task 8): the 75 s poll
// used to keep ticking in a hidden tab, so a planner left open in a background
// tab all day cost the same as an active one. Multiply that by a lecture hall
// and the floor is set by abandoned tabs, not by students actually working.
function setVisibility(state) {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("useSubmissions — background tabs stop polling", () => {
  afterEach(() => {
    vi.useRealTimers();
    setVisibility("visible");
  });

  it("does not poll while the tab is hidden", async () => {
    vi.useFakeTimers();
    render(<Harness {...baseProps} clerkUser={{ id: "user_1" }} planA={[]} />);
    setVisibility("hidden");
    const before = api.submissionStatus.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(300000); // four poll intervals
    });
    expect(api.submissionStatus.mock.calls.length).toBe(before);
  });

  it("control: a visible tab still polls once per interval", async () => {
    vi.useFakeTimers();
    render(<Harness {...baseProps} clerkUser={{ id: "user_1" }} planA={[]} />);
    setVisibility("visible");
    const before = api.submissionStatus.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(300000); // four poll intervals
    });
    expect(api.submissionStatus.mock.calls.length).toBe(before + 4);
  });

  it("a tab returning to the foreground refreshes immediately", async () => {
    render(<Harness {...baseProps} clerkUser={{ id: "user_1" }} planA={[]} />);
    setVisibility("hidden");
    const before = api.submissionStatus.mock.calls.length;
    await act(async () => {
      setVisibility("visible");
    });
    expect(api.submissionStatus.mock.calls.length).toBe(before + 1);
  });
});
