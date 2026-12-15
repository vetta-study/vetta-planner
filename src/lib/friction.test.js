// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Tests for the W5 friction EPISODE machinery (src/lib/friction.js).
//
// The thing under test is not "does it build a payload" — it is the property
// that makes W5 shippable at all: a state that is recomputed on every render
// must produce exactly ONE event when it appears and ONE when it clears, and
// nothing in between. Get that wrong and the effect emits per render per
// quarter, which is thousands of events per session and blows through the
// identity rate limit in api/analytics.js (772 / 10 min), evicting
// session_ended and course_added. Most of what follows is therefore
// re-reconciling unchanged state and asserting silence.

import { describe, expect, it } from "vitest";
import { activeFrictionStates, FRICTION_KINDS, MAX_OPEN_EPISODES, reconcileFriction } from "./friction.js";

const conflict = (code, unmet) => ({ code, name: `Name of ${code}`, missing: [], unmet });
const overCap = (quarter, ec) => ({ quarter, ec });

describe("activeFrictionStates", () => {
  it("returns nothing for a clean plan", () => {
    expect(activeFrictionStates({ overCapQuarters: [], conflicts: [] })).toEqual([]);
    expect(activeFrictionStates({})).toEqual([]);
    expect(activeFrictionStates()).toEqual([]);
  });

  it("keys an ec_cap state by its quarter and rounds EC to one decimal", () => {
    const [s] = activeFrictionStates({ overCapQuarters: [overCap(2, 20.449)] });
    expect(s.key).toBe("ec_cap|2");
    expect(s.kind).toBe("ec_cap");
    expect(s.context).toEqual({ quarter: 2, ec: 20.4 });
  });

  it("keys a prereq_conflict state by course code", () => {
    const [s] = activeFrictionStates({ conflicts: [conflict("AE4130", [{ req: "AE1000", reason: "missing" }])] });
    expect(s.key).toBe("prereq_conflict|AE4130");
    expect(s.context).toEqual({ course_code: "AE4130", unmet_count: 1, reason: "missing" });
  });

  it("never carries the course NAME — that is catalogue content, not behaviour", () => {
    const [s] = activeFrictionStates({ conflicts: [conflict("AE4130", [{ req: "AE1000", reason: "missing" }])] });
    expect(JSON.stringify(s.context)).not.toContain("Name of");
  });

  it("classifies the unmet reason as missing / ordering / mixed", () => {
    const reasonOf = (unmet) => activeFrictionStates({ conflicts: [conflict("X", unmet)] })[0].context.reason;
    expect(reasonOf([{ reason: "missing" }])).toBe("missing");
    expect(reasonOf([{ reason: "ordering" }])).toBe("ordering");
    expect(reasonOf([{ reason: "ordering" }, { reason: "missing" }])).toBe("mixed");
    // getConflicts only ever emits those two, but an unrecognised tag must not
    // silently read as "ordering" — anything not ordering is a missing prereq.
    expect(reasonOf([{ reason: "something-else" }])).toBe("missing");
  });

  it("skips malformed entries rather than emitting a key of 'undefined'", () => {
    const out = activeFrictionStates({
      overCapQuarters: [overCap(null, 20), overCap("2", 20), overCap(3, 21)],
      conflicts: [conflict(undefined, []), conflict("", []), conflict("AE1", [])],
    });
    expect(out.map((s) => s.key)).toEqual(["ec_cap|3", "prereq_conflict|AE1"]);
  });

  it("exposes exactly the three kinds the server allowlists", () => {
    expect([...FRICTION_KINDS]).toEqual(["ec_cap", "prereq_conflict"]);
  });
});

describe("reconcileFriction — one event per episode", () => {
  it("opens an episode on the transition INTO the state", () => {
    const active = activeFrictionStates({ overCapQuarters: [overCap(1, 21)] });
    const r = reconcileFriction(new Map(), active, 1000);
    expect(r.entered).toEqual([{ kind: "ec_cap", context: { quarter: 1, ec: 21 } }]);
    expect(r.resolved).toEqual([]);
    expect(r.next.size).toBe(1);
  });

  it("emits NOTHING when the same state is reconciled again — the render-loop guard", () => {
    const active = activeFrictionStates({ overCapQuarters: [overCap(1, 21)] });
    let open = reconcileFriction(new Map(), active, 1000).next;
    // Stand in for 500 re-renders with the plan unchanged.
    for (let i = 0; i < 500; i++) {
      const r = reconcileFriction(open, active, 2000 + i);
      expect(r.entered).toEqual([]);
      expect(r.resolved).toEqual([]);
      open = r.next;
    }
    expect(open.size).toBe(1);
  });

  it("does not re-open when the state persists but its details change", () => {
    // The student piles MORE EC onto an already-over-cap quarter. Same episode:
    // the quarter did not stop being over cap, so nothing transitioned.
    const open = reconcileFriction(new Map(), activeFrictionStates({ overCapQuarters: [overCap(1, 21)] }), 0).next;
    const r = reconcileFriction(open, activeFrictionStates({ overCapQuarters: [overCap(1, 28)] }), 5000);
    expect(r.entered).toEqual([]);
    expect(r.resolved).toEqual([]);
    // And the recorded EC stays the ONSET reading, not the latest one.
    expect(r.next.get("ec_cap|1").context.ec).toBe(21);
  });

  it("closes the episode with resolved_within_s when the state clears", () => {
    const open = reconcileFriction(new Map(), activeFrictionStates({ overCapQuarters: [overCap(1, 21)] }), 1000).next;
    const r = reconcileFriction(open, [], 46_000);
    expect(r.entered).toEqual([]);
    expect(r.resolved).toEqual([{ kind: "ec_cap", context: { quarter: 1, ec: 21 }, resolved_within_s: 45 }]);
    expect(r.next.size).toBe(0);
  });

  it("re-arms only after the state has cleared", () => {
    const active = activeFrictionStates({ overCapQuarters: [overCap(1, 21)] });
    const afterOpen = reconcileFriction(new Map(), active, 0).next;
    const afterClose = reconcileFriction(afterOpen, [], 1000);
    expect(afterClose.resolved).toHaveLength(1);
    const reopened = reconcileFriction(afterClose.next, active, 2000);
    expect(reopened.entered).toHaveLength(1);
  });

  it("tracks quarters and courses as independent episodes", () => {
    const a = activeFrictionStates({
      overCapQuarters: [overCap(1, 21), overCap(3, 22)],
      conflicts: [conflict("AE1", [{ reason: "missing" }])],
    });
    const first = reconcileFriction(new Map(), a, 0);
    expect(first.entered).toHaveLength(3);

    // Q1 is fixed; Q3 and the conflict are untouched.
    const b = activeFrictionStates({
      overCapQuarters: [overCap(3, 22)],
      conflicts: [conflict("AE1", [{ reason: "missing" }])],
    });
    const second = reconcileFriction(first.next, b, 10_000);
    expect(second.entered).toEqual([]);
    expect(second.resolved).toEqual([{ kind: "ec_cap", context: { quarter: 1, ec: 21 }, resolved_within_s: 10 }]);
    expect(second.next.size).toBe(2);
  });

  it("omits resolved_within_s rather than reporting a fabricated 0", () => {
    // Clocks that disagree (performance.now() start, Date.now() end) can hand
    // back a negative duration. A missing field is honest; "fixed instantly" is
    // not — same rule timing.js applies to duration_ms.
    const open = new Map([["ec_cap|1", { kind: "ec_cap", context: { quarter: 1, ec: 21 }, at: 9000 }]]);
    const r = reconcileFriction(open, [], 10);
    expect(r.resolved[0]).not.toHaveProperty("resolved_within_s");

    const bad = new Map([["ec_cap|1", { kind: "ec_cap", context: {}, at: Number.NaN }]]);
    expect(reconcileFriction(bad, [], 10).resolved[0]).not.toHaveProperty("resolved_within_s");
  });

  it("collapses duplicate keys inside one pass to a single episode", () => {
    const dup = [
      { key: "ec_cap|1", kind: "ec_cap", context: { quarter: 1, ec: 21 } },
      { key: "ec_cap|1", kind: "ec_cap", context: { quarter: 1, ec: 99 } },
    ];
    const r = reconcileFriction(new Map(), dup, 0);
    expect(r.entered).toHaveLength(1);
    expect(r.next.size).toBe(1);
  });

  it("caps how many episodes one pass can open", () => {
    const many = Array.from({ length: MAX_OPEN_EPISODES + 40 }, (_, i) => ({
      key: `prereq_conflict|C${i}`,
      kind: "prereq_conflict",
      context: { course_code: `C${i}`, unmet_count: 1, reason: "missing" },
    }));
    const r = reconcileFriction(new Map(), many, 0);
    expect(r.entered).toHaveLength(MAX_OPEN_EPISODES);
    expect(r.next.size).toBe(MAX_OPEN_EPISODES);
  });

  it("never evicts an already-open episode to make room for a new one", () => {
    // Otherwise a full map would flip-flop between resolving and re-encountering
    // the same episodes on alternating passes — the exact event storm the
    // ceiling exists to prevent.
    const many = Array.from({ length: MAX_OPEN_EPISODES }, (_, i) => ({
      key: `prereq_conflict|C${i}`,
      kind: "prereq_conflict",
      context: { course_code: `C${i}`, unmet_count: 1, reason: "missing" },
    }));
    const open = reconcileFriction(new Map(), many, 0).next;
    const withNewcomer = [{ key: "ec_cap|1", kind: "ec_cap", context: { quarter: 1, ec: 21 } }, ...many];
    const r = reconcileFriction(open, withNewcomer, 1000);
    expect(r.entered).toEqual([]);
    expect(r.resolved).toEqual([]);
    expect(r.next.size).toBe(MAX_OPEN_EPISODES);
  });

  it("tolerates a missing or non-Map previous state", () => {
    const active = activeFrictionStates({ overCapQuarters: [overCap(1, 21)] });
    expect(reconcileFriction(undefined, active, 0).entered).toHaveLength(1);
    expect(reconcileFriction(null, active, 0).entered).toHaveLength(1);
    expect(reconcileFriction(new Map(), null, 0).entered).toEqual([]);
  });
});
