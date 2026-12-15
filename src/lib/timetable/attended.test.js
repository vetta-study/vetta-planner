import { describe, expect, it } from "vitest";
import { attendedSessions, groupsByKind } from "./attended.js";

const s = (id, kind, groupLabel) => ({ id, kind, groupLabel, weekday: 1, startMin: 600, endMin: 720, weeks: null });
const LEC = s(1, "lecture", null);
const TA = s(2, "tutorial", "A");
const TB = s(3, "tutorial", "B");
const LAB1 = s(4, "lab", "1");

describe("groupsByKind", () => {
  it("lists sorted labels per grouped kind only", () => {
    expect(groupsByKind([LEC, TB, TA, LAB1])).toEqual({ tutorial: ["A", "B"], lab: ["1"] });
  });
});

describe("attendedSessions", () => {
  it("attends ungrouped sessions and asks for a group when there is a real choice", () => {
    const r = attendedSessions([LEC, TA, TB], undefined);
    expect(r.attended.map((x) => x.id)).toEqual([1]);
    expect(r.pending.map((x) => x.id)).toEqual([2, 3]);
    expect(r.needsGroup).toEqual(["tutorial"]);
  });
  it("attends only the chosen group", () => {
    const r = attendedSessions([LEC, TA, TB], { tutorial: "B" });
    expect(r.attended.map((x) => x.id)).toEqual([1, 3]);
    expect(r.pending).toEqual([]);
    expect(r.needsGroup).toEqual([]);
  });
  it("auto-attends a kind that has exactly one group (one group is not a choice)", () => {
    const r = attendedSessions([LEC, LAB1], {});
    expect(r.attended.map((x) => x.id)).toEqual([1, 4]);
    expect(r.needsGroup).toEqual([]);
  });
  it("ignores a stale choice that no longer exists", () => {
    const r = attendedSessions([TA, TB], { tutorial: "Z" });
    expect(r.needsGroup).toEqual(["tutorial"]);
  });
});
