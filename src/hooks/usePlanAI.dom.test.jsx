// @vitest-environment jsdom
// AI-ASKAI-DOUBLE-FIRE-GUARD — askAI's synchronous in-flight guard.
// `loading` is React state (asynchronous), so a double-click/key-repeat used
// to fire two concurrent AI calls before the next re-render. The guard is a
// ref inside the hook itself, so every App.jsx call site is covered without
// per-site checks. These tests prove: (1) rapid back-to-back askAI calls
// produce exactly ONE network call; (2) the guard re-arms after the in-flight
// call settles — including on the error path, where a stuck guard would
// permanently disable the AI panel for the session.
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trackEvent } from "../lib/track.js";
import { usePlanAI } from "./usePlanAI.js";

// trackEvent is a module import in the hook, not an injected option. Mocked so
// these cases never depend on eventQueue's localhost skip to stay off the network.
vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));

let hookApi;
function Harness(props) {
  hookApi = usePlanAI(props);
  return null;
}

const baseProps = {
  planA: [],
  planB: null,
  track: "T1",
  profile: "P1",
  trackB: null,
  profileB: null,
  skills: "",
  ambitions: "",
  ambitionDetail: "",
  ambitionCode: "",
  tenantName: "Test Uni",
  C: [],
  TRACKS: {},
  getRulesConfig: () => ({}),
  findProfession: () => null,
  initialColSug: {},
  initialAiSug: [],
  initialAiR: "",
  initialAiReasonings: {},
  initialAiRemoveSug: [],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  hookApi = undefined;
});

beforeEach(() => {
  localStorage.clear();
});

describe("askAI in-flight guard", () => {
  it("rapid back-to-back askAI calls fire only ONE network call", async () => {
    // Never-settling fetch: the first call stays in flight for the whole test.
    const fetchMock = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness {...baseProps} />);

    await act(async () => {
      hookApi.askAI("", false);
      hookApi.askAI("", false); // double-click before any re-render/settle
      hookApi.askAI("", false); // key-repeat, same tick
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("re-arms after the in-flight call settles with an error, so a follow-up call still works", async () => {
    const fetchMock = vi.fn(() => Promise.reject(new Error("network down")));
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness {...baseProps} />);

    await act(async () => {
      hookApi.askAI("", false);
    });
    await waitFor(() => expect(hookApi.aiError).toBeTruthy());
    // Let the .finally() that clears the guard flush.
    await act(async () => {});

    await act(async () => {
      hookApi.askAI("", false);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("TUM column AI budget failure", () => {
  it("surfaces the tenant-budget explanation from a 429 response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 429,
        text: async () => JSON.stringify({ error: "Monthly AI budget reached for this tenant" }),
      }))
    );
    render(
      <Harness
        {...baseProps}
        C={[{ code: "MW1", name: "Master module", ec: 5, category: "mastermodule", tracks: [] }]}
        getRulesConfig={() => ({ moduleColumns: [{ key: "general", label: "General", min: 0, max: null }] })}
      />
    );

    await act(async () => {
      hookApi.fetchColumnSuggestions();
    });

    await waitFor(() => expect(hookApi.colSugLoading).toBe(false));
    expect(hookApi.colSugError).toMatch(/university's monthly AI budget/i);
  });
});

// AI-DEGRADED-REASON — the "default picks" copy must be selected by the
// server's structural `verification.degradedReason` field, never re-derived
// from whether the reasoning text happens to be empty. The empty-reasoning
// heuristic survives ONLY as a fallback for responses that predate the field.
describe("verification.degradedReason drives the degraded copy", () => {
  const DEFAULT_PICKS_COPY = "Couldn't generate tailored suggestions this time. Showing default picks instead.";
  const CATALOGUE = [{ code: "AE1", name: "Course 1", ec: 5, quarters: [1], type: "elective", category: "elective" }];

  // callAgent treats a non-SSE JSON body as a normal (pre-parsed) agent
  // response — the simplest way to feed _applySuggestions a controlled
  // {reasoning, courses, verification} payload.
  function stubAgentResponse(payload) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        text: async () => JSON.stringify(payload),
      }))
    );
  }

  async function runAskAI(payload) {
    stubAgentResponse(payload);
    render(<Harness {...baseProps} C={CATALOGUE} />);
    await act(async () => {
      hookApi.askAI("", false);
    });
    await waitFor(() => expect(hookApi.loading).toBe(false));
  }

  it('degradedReason "no_model_output" selects the default-picks copy even when reasoning text is NON-empty (no text heuristic)', async () => {
    await runAskAI({
      reasoning: "Some stray reasoning the repair path preserved",
      courses: [{ code: "AE1", reason: "topped up", provenance: "auto" }],
      remove: [],
      verification: {
        repaired: true,
        droppedCodes: [],
        adjustedRemovals: [],
        degraded: true,
        degradedReason: "no_model_output",
      },
    });
    // Old heuristic (non-empty reasoning => "model contributed") would have
    // shown the reasoning text here; the structural field must win.
    expect(hookApi.aiR).toBe(DEFAULT_PICKS_COPY);
  });

  it('degradedReason "repair_incomplete" does NOT show the default-picks copy even when reasoning is empty, and surfaces the manual-attention notice', async () => {
    await runAskAI({
      reasoning: "",
      courses: [{ code: "AE1", reason: "best effort", provenance: "ai" }],
      remove: [],
      verification: {
        repaired: true,
        droppedCodes: [],
        adjustedRemovals: [],
        degraded: true,
        degradedReason: "repair_incomplete",
      },
    });
    // Old heuristic (empty reasoning => "no model output") would have shown
    // the default-picks copy; the structural field says the model DID
    // contribute, so that copy must not appear.
    expect(hookApi.aiR).not.toBe(DEFAULT_PICKS_COPY);
    expect(hookApi.aiNotice).toContain("Some requirements may still need manual attention.");
  });

  it("backward compat: a degraded response WITHOUT degradedReason still falls back to the empty-reasoning heuristic", async () => {
    // Empty reasoning + no reason field => treated as no_model_output.
    await runAskAI({
      reasoning: "",
      courses: [{ code: "AE1", reason: "topped up", provenance: "auto" }],
      remove: [],
      verification: { repaired: true, droppedCodes: [], adjustedRemovals: [], degraded: true },
    });
    expect(hookApi.aiR).toBe(DEFAULT_PICKS_COPY);
  });

  it("backward compat: a degraded response WITHOUT degradedReason but WITH reasoning keeps the reasoning (repair-incomplete style)", async () => {
    await runAskAI({
      reasoning: "Here is why these fit",
      courses: [{ code: "AE1", reason: "fits", provenance: "ai" }],
      remove: [],
      verification: { repaired: true, droppedCodes: [], adjustedRemovals: [], degraded: true },
    });
    expect(hookApi.aiR).toBe("Here is why these fit");
    expect(hookApi.aiNotice).toContain("Some requirements may still need manual attention.");
  });
});

// AI-STALE-SIGNATURE-FALSE-POSITIVE — the guard that discards an answer whose
// plan context changed mid-flight must compare like with like. Two ways it
// drifted, both firing "Your plan changed while the AI was working" while the
// student sat still:
//   1. the request signature was built from `_ctxIntent`, which blanks
//      `ambitions` when a profession is selected (prompt shaping), while the
//      response side compared against the raw `ambitions`;
//   2. the request honoured planOverride/trackOverride/profileOverride while
//      the response read live state, so every Plan B generation mismatched.
describe("stale-plan guard does not fire when nothing changed", () => {
  const CATALOGUE = [{ code: "AE1", name: "Course 1", ec: 5, quarters: [1], type: "elective", category: "elective" }];
  const PROFESSION = { name: "Aerospace Engineer", desc: "Designs aircraft", skills: ["cfd"] };

  function stubAgentResponse(payload) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        text: async () => JSON.stringify(payload),
      }))
    );
  }

  const OK_PAYLOAD = {
    reasoning: "These fit your plan",
    courses: [{ code: "AE1", reason: "fits", provenance: "ai" }],
    remove: [],
  };

  it("applies the answer when a profession is selected AND ambitions text is set", async () => {
    stubAgentResponse(OK_PAYLOAD);
    render(
      <Harness
        {...baseProps}
        C={CATALOGUE}
        ambitions="I want to work on wing design"
        ambitionCode="AERO"
        findProfession={() => PROFESSION}
      />
    );

    await act(async () => {
      hookApi.askAI("", false);
    });
    await waitFor(() => expect(hookApi.loading).toBe(false));

    expect(hookApi.aiError).toBe("");
    expect(hookApi.aiSug.map((c) => c.code)).toEqual(["AE1"]);
  });

  it("applies the answer for a Plan B generation driven by track/profile/plan overrides", async () => {
    stubAgentResponse(OK_PAYLOAD);
    const planBSnapshot = [];
    render(<Harness {...baseProps} C={CATALOGUE} planB={planBSnapshot} trackB={null} profileB={null} />);

    await act(async () => {
      hookApi.askAI("", true, "T2", "P2", undefined, undefined, planBSnapshot);
    });
    await waitFor(() => expect(hookApi.loading).toBe(false));

    expect(hookApi.aiError).toBe("");
    expect(hookApi.aiSug.map((c) => c.code)).toEqual(["AE1"]);
  });

  // The other direction: a Plan B request built from planOverride must still
  // notice the student editing Plan B while the AI works. Comparing the
  // override with itself on the reply side hid exactly this.
  it("discards a Plan B answer when the student edited Plan B mid-request", async () => {
    let respond;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((resolve) => {
            respond = () =>
              resolve({
                ok: true,
                status: 200,
                headers: { get: () => "application/json" },
                text: async () => JSON.stringify(OK_PAYLOAD),
              });
          })
      )
    );
    const seeded = [];
    const { rerender } = render(<Harness {...baseProps} C={CATALOGUE} planB={seeded} />);
    await act(async () => {
      hookApi.askAI("", true, "T2", "P2", undefined, undefined, seeded);
    });
    // Student adds a course to Plan B before the answer lands.
    const edited = [{ course: CATALOGUE[0], assignedQ: 1, displayType: "elective" }];
    rerender(<Harness {...baseProps} C={CATALOGUE} planB={edited} />);
    await act(async () => {
      respond();
    });
    await waitFor(() => expect(hookApi.loading).toBe(false));

    expect(hookApi.aiError).toMatch(/plan changed while the AI was working/i);
    expect(hookApi.aiSug).toEqual([]);
  });
});

// AI-MOVE-CARDS — the third suggestion operation: keep the course, change the
// period. Resolved against the LIVE plan, not the catalogue, so a card can
// never propose a move the planner would then refuse.
describe("move suggestions", () => {
  const FLEX = { code: "FLEX", name: "Flexible", ec: 5, quarters: [1, 3], type: "elective", category: "elective" };
  const PINNED = { code: "PINNED", name: "Pinned", ec: 5, quarters: [2], type: "elective", category: "elective" };
  const PLAN = [
    { course: FLEX, assignedQ: 1, displayType: "elective" },
    { course: PINNED, assignedQ: 2, displayType: "elective" },
  ];

  async function runAskAI(move) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        text: async () =>
          JSON.stringify({
            reasoning: "Spread the load",
            courses: [],
            remove: [],
            move,
            verification: { repaired: false, droppedCodes: [], adjustedRemovals: [] },
          }),
      }))
    );
    render(<Harness {...baseProps} planA={PLAN} C={[FLEX, PINNED]} />);
    await act(async () => {
      hookApi.askAI("", false);
    });
    await waitFor(() => expect(hookApi.loading).toBe(false));
  }

  it("keeps a move to a period the course is actually offered in, stamping where it came from", async () => {
    await runAskAI([{ code: "FLEX", to: 3, reason: "Q1 is full" }]);
    expect(hookApi.aiMoveSug).toEqual([{ code: "FLEX", from: 1, to: 3, reason: "Q1 is full" }]);
  });

  it("drops a move the planner would refuse: wrong period, absent course, or no change at all", async () => {
    await runAskAI([
      { code: "PINNED", to: 4 }, // PINNED only runs in Q2
      { code: "GHOST", to: 2 }, // not in the plan
      { code: "FLEX", to: 1 }, // already there
    ]);
    expect(hookApi.aiMoveSug).toEqual([]);
  });
});

// The client's move filter used a RAW course.quarters lookup, so on a plan
// with periodCount > 4 every verifier-approved move to a period above 4 was
// dropped here by .filter(Boolean) — silently: no error, no ai_apply_blocked
// event, the card simply never rendered. course.quarters is always the
// catalogue's 1-4 slots; period 6 is slot 2 (((6-1) mod 4) + 1).
describe("move suggestions — multi-semester (periodCount > 4)", () => {
  const WINTER = { code: "WIN", name: "Winter only", ec: 5, quarters: [2], type: "elective", category: "elective" };
  const PLAN8 = [{ course: WINTER, assignedQ: 2, displayType: "elective" }];

  async function runAskAI8(move) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        text: async () =>
          JSON.stringify({
            reasoning: "Spread the load",
            courses: [],
            remove: [],
            move,
            verification: { repaired: false, droppedCodes: [], adjustedRemovals: [] },
          }),
      }))
    );
    render(<Harness {...baseProps} planA={PLAN8} C={[WINTER]} periodCount={8} />);
    await act(async () => {
      hookApi.askAI("", false);
    });
    await waitFor(() => expect(hookApi.loading).toBe(false));
  }

  it("keeps a move to Sem 6 for a quarters:[2] course — congruent, not literal membership", async () => {
    await runAskAI8([{ code: "WIN", to: 6, reason: "Sem 2 is full" }]);
    expect(hookApi.aiMoveSug).toEqual([{ code: "WIN", from: 2, to: 6, reason: "Sem 2 is full" }]);
  });

  it("still drops a move to a period the congruence rule forbids", async () => {
    await runAskAI8([{ code: "WIN", to: 5 }]);
    expect(hookApi.aiMoveSug).toEqual([]);
  });
});

// reconcileAfterAccept's staleness notice — App.jsx calls this right after a
// single suggestion card is accepted, passing the already-updated plan. When
// that re-reconciliation actually changes what's pending (here: a suggested
// removal whose course the student just removed by hand no longer resolves
// against the new plan), it must both drop the stale card AND surface
// aiNotice so the student sees why a card disappeared instead of it just
// vanishing. Previously stubbed to a no-op in every App-level DOM test, so
// this real behavior had no direct coverage (docs/journal/
// 2026-08-29-pm-analytics-server-events-and-list-audit.md).
describe("reconcileAfterAccept staleness notice", () => {
  it("drops a pending removal whose course is no longer in the plan and surfaces the notice", () => {
    render(<Harness {...baseProps} initialAiRemoveSug={[{ code: "STALE", reason: "quarter overloaded" }]} />);

    expect(hookApi.aiRemoveSug).toEqual([{ code: "STALE", reason: "quarter overloaded" }]);
    expect(hookApi.aiNotice).toBe("");

    // The student just removed STALE from the plan by hand; App.jsx calls
    // reconcileAfterAccept with the new (STALE-free) plan.
    act(() => {
      hookApi.reconcileAfterAccept([]);
    });

    expect(hookApi.aiRemoveSug).toEqual([]);
    expect(hookApi.aiNotice).toBe("Suggestions updated to match your plan.");
  });

  it("is a no-op with no notice when nothing pending needs to change", () => {
    render(<Harness {...baseProps} initialAiRemoveSug={[]} />);

    act(() => {
      hookApi.reconcileAfterAccept([]);
    });

    expect(hookApi.aiRemoveSug).toEqual([]);
    expect(hookApi.aiNotice).toBe("");
  });
});

// Gap 3 (2026-09-10): the server resolves the intake offset from the
// membership row on every request and never trusts the one the client sent, so
// a tab left open while the student changed their start term elsewhere gets a
// CORRECT answer expressed in columns this tab would draw under the wrong
// calendar headings. It must refuse, not half-render.
describe("stale start term (offset mismatch)", () => {
  const CATALOGUE = [{ code: "AE1", name: "Course 1", ec: 5, quarters: [1], type: "elective", category: "elective" }];

  function stubAgentResponse(payload) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        text: async () => JSON.stringify(payload),
      }))
    );
  }

  const BODY = {
    reasoning: "These fit your plan",
    courses: [{ code: "AE1", reason: "fits", provenance: "ai" }],
    remove: [],
  };

  async function ask(props) {
    render(<Harness {...baseProps} C={CATALOGUE} {...props} />);
    await act(async () => {
      hookApi.askAI("", false);
    });
    await waitFor(() => expect(hookApi.loading).toBe(false));
  }

  it("discards an answer computed at a different start term", async () => {
    stubAgentResponse({ ...BODY, _offset: 2 });
    await ask({ offset: 0, offsetKnown: true });
    expect(hookApi.aiError).toContain("start term changed in another tab");
    expect(hookApi.aiSug).toEqual([]);
  });

  it("applies an answer whose start term matches", async () => {
    stubAgentResponse({ ...BODY, _offset: 2 });
    await ask({ offset: 2, offsetKnown: true });
    expect(hookApi.aiError).toBe("");
    expect(hookApi.aiSug.map((c) => c.code)).toEqual(["AE1"]);
  });

  // A response predating the field (a cache row written by the previous
  // deploy) means "cannot tell" — falling back to the old behaviour is right,
  // and 0 must stay a real value rather than reading as absent.
  it("applies an answer with no _offset at all", async () => {
    stubAgentResponse(BODY);
    await ask({ offset: 2, offsetKnown: true });
    expect(hookApi.aiError).toBe("");
    expect(hookApi.aiSug.map((c) => c.code)).toEqual(["AE1"]);
  });

  it("applies an answer with _offset 0 to an autumn student", async () => {
    stubAgentResponse({ ...BODY, _offset: 0 });
    await ask({ offset: 0, offsetKnown: true });
    expect(hookApi.aiError).toBe("");
    expect(hookApi.aiSug.map((c) => c.code)).toEqual(["AE1"]);
  });
});

// The reset that App.jsx's intake handler calls when the student changes their
// start term. Extracted from askAI and exported precisely because four of the
// fields it clears have no exported setter — so a caller spelling the list out
// itself CANNOT finish the job. aiPromptVersion is the one that bites: App.jsx
// persists it to localStorage, so a partial clear leaves a version stamped on a
// student with no suggestions at all.
describe("resetSuggestions", () => {
  const CATALOGUE = [{ code: "AE1", name: "Course 1", ec: 5, quarters: [1], type: "elective", category: "elective" }];

  it("clears aiPromptVersion, which no exported setter can reach", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        text: async () =>
          JSON.stringify({
            reasoning: "These fit",
            courses: [{ code: "AE1", reason: "fits", provenance: "ai" }],
            remove: [],
            promptVersion: "p-42",
          }),
      }))
    );
    render(<Harness {...baseProps} C={CATALOGUE} />);
    await act(async () => {
      hookApi.askAI("", false);
    });
    await waitFor(() => expect(hookApi.loading).toBe(false));
    expect(hookApi.aiPromptVersion).toBe("p-42");
    expect(hookApi.aiSug.map((c) => c.code)).toEqual(["AE1"]);

    await act(async () => {
      hookApi.resetSuggestions();
    });
    expect(hookApi.aiPromptVersion).toBeNull();
    expect(hookApi.aiSug).toEqual([]);
    expect(hookApi.aiR).toBe("");
    expect(hookApi.aiRemoveSug).toEqual([]);
    expect(hookApi.aiMoveSug).toEqual([]);
    expect(hookApi.aiCourseStats).toEqual({});
  });

  // askAI has always opened with this reset; the extraction must not have
  // turned `loading` off underneath it.
  it("does not touch loading — askAI owns that around the call", async () => {
    render(<Harness {...baseProps} C={CATALOGUE} />);
    await act(async () => {
      hookApi.resetSuggestions();
    });
    expect(hookApi.loading).toBe(false);
  });
});

// The guard must not fire on a disagreement that is not one. useIntake resolves
// to offset 0 whenever its read fails or has not landed yet — deliberately, the
// planner is fully usable there — so a spring student whose intake read 500s has
// 0 client-side while the server correctly resolves 2. Blocking on that would
// hard-block AI for as long as the read keeps failing, behind a message naming a
// cause that never happened and a fix (reload) that does not work.
describe("stale start term — offset not yet known", () => {
  const CATALOGUE = [{ code: "AE1", name: "Course 1", ec: 5, quarters: [1], type: "elective", category: "elective" }];

  function stubAgentResponse(payload) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        text: async () => JSON.stringify(payload),
      }))
    );
  }

  async function ask(props) {
    render(<Harness {...baseProps} C={CATALOGUE} {...props} />);
    await act(async () => {
      hookApi.askAI("", false);
    });
    await waitFor(() => expect(hookApi.loading).toBe(false));
  }

  it("applies a mismatched answer when the client offset is only a fallback", async () => {
    stubAgentResponse({
      reasoning: "These fit your plan",
      courses: [{ code: "AE1", reason: "fits", provenance: "ai" }],
      remove: [],
      _offset: 2,
    });
    await ask({ offset: 0, offsetKnown: false });
    expect(hookApi.aiError).toBe("");
    expect(hookApi.aiSug.map((c) => c.code)).toEqual(["AE1"]);
  });

  // Default is false, so a caller that never wires the flag can never be
  // blocked by a guard it does not know about.
  it("defaults to not blocking when the caller does not wire offsetKnown", async () => {
    stubAgentResponse({
      reasoning: "These fit your plan",
      courses: [{ code: "AE1", reason: "fits", provenance: "ai" }],
      remove: [],
      _offset: 2,
    });
    await ask({ offset: 0 });
    expect(hookApi.aiError).toBe("");
    expect(hookApi.aiSug.map((c) => c.code)).toEqual(["AE1"]);
  });
});

// ── ai_dismissed ALREADY FIRES (GitHub issue #124 W9 audit) ──────────────────
//
// The W9 brief listed `ai_dismissed` as never-fired — the claim being that a
// dismissal is only written to the `ai_dismissed_courses` table, so "rejected"
// cannot be told apart from "ignored". That is not what the code does:
// dismissSuggestion has fired the event since it was written, and the handler
// does not live in App.jsx at all.
//
// Nothing was added. These cases exist so the audit does not have to be redone,
// and — more importantly — so that a future attempt to "fix the gap" by adding
// a second emit at the button in App.jsx fails here instead of silently
// double-counting every rejection. Duplicate telemetry is worse than a gap: a
// gap is visible in the data, a double-count is not.
describe("ai_dismissed — already wired, must stay single-emit", () => {
  beforeEach(() => {
    vi.mocked(trackEvent).mockClear();
  });

  const dismissals = () => vi.mocked(trackEvent).mock.calls.filter((c) => c[0] === "ai_dismissed");

  it("fires when a suggestion is dismissed", () => {
    render(<Harness {...baseProps} />);
    act(() => {
      hookApi.dismissSuggestion("AE4130");
    });
    expect(dismissals()).toHaveLength(1);
  });

  it("carries the course code, so a rejection is attributable to a course", () => {
    render(<Harness {...baseProps} />);
    act(() => {
      hookApi.dismissSuggestion("AE4130");
    });
    expect(dismissals()[0][1]).toMatchObject({ code: "AE4130" });
  });

  it("carries the quality score and prompt version the rejection was made against", () => {
    render(<Harness {...baseProps} />);
    act(() => {
      hookApi.dismissSuggestion("AE4130");
    });
    const props = dismissals()[0][1];
    expect(props).toHaveProperty("qualityScore");
    expect(props).toHaveProperty("promptVersion");
  });

  // The guard against "fixing" a gap that is not there.
  it("fires exactly ONCE per dismissal — a second emit site would double-count", () => {
    render(<Harness {...baseProps} />);
    act(() => {
      hookApi.dismissSuggestion("AE4130");
    });
    expect(dismissals()).toHaveLength(1);

    act(() => {
      hookApi.dismissSuggestion("AE4230");
    });
    expect(dismissals()).toHaveLength(2);
    expect(dismissals().map((c) => c[1].code)).toEqual(["AE4130", "AE4230"]);
  });

  // Dismissal is optimistic and fires before the network settles, so a signed-
  // out student — who never posts to /api/ai-feedback at all — is still counted.
  it("fires for an anonymous student, who writes no server-side row", () => {
    render(<Harness {...baseProps} />);
    expect(window.Clerk).toBeUndefined();
    act(() => {
      hookApi.dismissSuggestion("AE4130");
    });
    expect(dismissals()).toHaveLength(1);
  });
});

// Removals become swaps — the REAL reconcileAfterAccept (usePlanEdits' DOM
// tests stub it). On a TUM plan at 120 EC the band left for pure additions is
// a few EC, so the band trim used to delete swap adds as soon as the student
// accepted anything else, leaving Remove rows that are always refused.
describe("reconcileAfterAccept — swaps survive another accept", () => {
  const TUM = { minTotalEC: 120, maxTotalEC: 120, maxTotalECAdvice: 122, maxTotalECHard: 124, quarterLabel: "Sem" };
  const c = (code, ec, quarters) => ({
    code,
    name: code,
    ec,
    quarters,
    span: 1,
    type: "elective",
    category: "elective",
  });
  const e = (course, q) => ({ course, assignedQ: q, displayType: "elective" });
  const M = c("M", 5, [1, 3]);
  const R1 = c("R1", 6, [1]);
  const R2 = c("R2", 5, [2]);
  const A1 = c("A1", 6, [4]);
  const A2 = c("A2", 5, [4]);
  // 120 EC: 30 + 30 + 30 + 14 + R1 + R2 + M.
  const plan = [
    e(c("S1", 30, [1]), 1),
    e(c("S2", 30, [2]), 2),
    e(c("S3", 30, [3]), 3),
    e(c("S4", 14, [4]), 4),
    e(R1, 1),
    e(R2, 2),
    e(M, 1),
  ];
  const swaps = [
    { code: "R1", reason: "", swapFor: "A1" },
    { code: "R2", reason: "", swapFor: "A2" },
  ];
  const props = {
    ...baseProps,
    getRulesConfig: () => TUM,
    initialAiSug: [A1, A2],
    initialAiTargetQ: { A1: 4, A2: 4 },
    initialAiRemoveSug: swaps,
    initialAiMoveSug: [{ code: "M", from: 1, to: 3, reason: "" }],
  };

  it("accepting the move first leaves both swaps usable: adds pending, removals kept", () => {
    render(<Harness {...props} />);
    const moved = plan.map((p) => (p.course.code === "M" ? { ...p, assignedQ: 3 } : p));
    act(() => {
      hookApi.reconcileAfterAccept(moved);
    });
    expect(hookApi.aiSug.map((x) => x.code).sort()).toEqual(["A1", "A2"]);
    expect(hookApi.aiRemoveSug).toEqual(swaps);
    expect(hookApi.aiTargetQ).toEqual({ A1: 4, A2: 4 });
  });

  it("drops a swap removal once its add is gone (neither pending nor planned)", () => {
    render(<Harness {...props} initialAiSug={[A1]} />);
    act(() => {
      hookApi.reconcileAfterAccept(plan);
    });
    expect(hookApi.aiRemoveSug).toEqual([swaps[0]]);
  });

  it("keeps the caller's own notice instead of overwriting it with 'Suggestions updated'", () => {
    render(<Harness {...props} />);
    const swapped = plan.filter((p) => p.course.code !== "R1").concat([e(A1, 4)]);
    act(() => {
      hookApi.reconcileAfterAccept(swapped, { acceptedCodes: ["R1"], notice: "Swapped R1 for A1." });
    });
    expect(hookApi.aiNotice).toBe("Swapped R1 for A1.");
    expect(hookApi.aiRemoveSug).toEqual([swaps[1]]);
  });
});

// "Suggest for me" shows 5 cards per click (founder, 2026-09-27). Only that
// button asks for the cap: Plan B, coach mode and the panel need the whole package.
describe("askAI maxAdds", () => {
  async function sentBody(...args) {
    const fetchMock = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness {...baseProps} />);
    await act(async () => {
      hookApi.askAI(...args);
    });
    cleanup();
    return JSON.parse(fetchMock.mock.calls[0][1].body);
  }

  it("sends maxAdds 5 from Suggest for me", async () => {
    const body = await sentBody(
      "electric aircraft",
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      "browse"
    );
    expect(body.maxAdds).toBe(5);
  });

  it("sends no cap from the panel, Plan B or coach mode", async () => {
    expect((await sentBody("", false)).maxAdds).toBeUndefined();
    expect(
      (await sentBody("", true, undefined, undefined, undefined, undefined, undefined, "browse")).maxAdds
    ).toBeUndefined();
    expect(
      (await sentBody("fix it", false, undefined, undefined, "coach", undefined, undefined, "browse")).maxAdds
    ).toBeUndefined();
  });
});

// TUM pilot (2026-10): a plan at 123 EC (advice ceiling 122, hard cap 124) has
// no room for another course, so every add-only AI call ended in a 422
// total_ec_high — 14 of them in 12 h from the About You Continue alone. At the
// ceiling the hook now answers locally instead of calling the agent.
describe("EC ceiling: no add-only AI call when the plan has no room", () => {
  const AT_CEILING =
    "Your plan is at the EC limit, so the AI can't add more courses. Remove a course to make room, then ask again.";
  const TUM = {
    minTotalEC: 120,
    maxTotalEC: 120,
    maxTotalECAdvice: 122,
    maxTotalECHard: 124,
    quarterLabel: "Sem",
    quarterOverloadEC: 35, // as in tum.config.json; the default 19 overloads every 30 EC semester
    moduleColumns: [{ key: "general", label: "General", min: 0, max: null }],
  };
  const c = (code, ec, quarters, category = "elective") => ({
    code,
    name: code,
    ec,
    quarters,
    span: 1,
    type: "elective",
    category,
    tracks: [],
  });
  const e = (course, q) => ({ course, assignedQ: q, displayType: "elective" });
  const S4 = c("S4", 33, [4]);
  const plan123 = [e(c("S1", 30, [1]), 1), e(c("S2", 30, [2]), 2), e(c("S3", 30, [3]), 3), e(S4, 4)];
  const MM1 = c("MM1", 5, [1, 2, 3, 4], "mastermodule");
  const catalogue = [...plan123.map((p) => p.course), MM1];
  const props = { ...baseProps, planA: plan123, C: catalogue, getRulesConfig: () => TUM };

  it("fetchColumnSuggestions does not call the agent and explains why", async () => {
    const fetchMock = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness {...props} />);
    await act(async () => {
      hookApi.fetchColumnSuggestions();
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(hookApi.colSugLoading).toBe(false);
    expect(hookApi.colSug).toEqual({});
    expect(hookApi.colSugError).toBe(AT_CEILING);
  });

  it("fetchColumnSuggestions still calls the agent with headroom left", async () => {
    const fetchMock = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    const plan118 = [...plan123.slice(0, 3), e(c("S4", 28, [4]), 4)];
    render(<Harness {...props} planA={plan118} />);
    await act(async () => {
      hookApi.fetchColumnSuggestions();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("an empty-text Suggest does not call the agent, and a typed request afterwards still does", async () => {
    const fetchMock = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness {...props} />);
    await act(async () => {
      hookApi.askAI("", false);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(hookApi.aiError).toBe(AT_CEILING);
    expect(hookApi.loading).toBe(false);
    // The in-flight guard was released: a typed request (e.g. a swap) goes through.
    await act(async () => {
      hookApi.askAI("replace S4 with MM1", false);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a Browse search term is still add-only, and the blocked click closes its funnel row", async () => {
    const fetchMock = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(trackEvent).mockClear();
    render(<Harness {...props} />);
    await act(async () => {
      hookApi.askAI("robotics", false, undefined, undefined, undefined, undefined, undefined, "browse");
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(hookApi.aiError).toBe(AT_CEILING);
    const types = vi.mocked(trackEvent).mock.calls.map((call) => call[0]);
    expect(types.filter((x) => x === "ai_suggested")).toHaveLength(1);
    const completed = vi.mocked(trackEvent).mock.calls.filter((call) => call[0] === "ai_completed");
    expect(completed).toHaveLength(1);
    expect(completed[0][1].outcome).toBe("at_ceiling");
  });

  it("coach mode is never short-circuited", async () => {
    const fetchMock = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness {...props} />);
    await act(async () => {
      hookApi.askAI("", false, undefined, undefined, "coach");
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
