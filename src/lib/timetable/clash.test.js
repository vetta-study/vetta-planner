import { describe, expect, it } from "vitest";
import { findExamClashes, findSessionClashes, sameClashes, sameClashList } from "./clash.js";

const e = (code, weekday, startMin, endMin, dates) => ({ code, weekday, startMin, endMin, dates });

describe("findSessionClashes", () => {
  it("flags an overlap on a shared date", () => {
    const r = findSessionClashes([e("B", 2, 600, 720, ["d1"]), e("A", 2, 660, 780, ["d1", "d2"])]);
    expect(r).toEqual([{ kind: "session", a: "A", b: "B", weekday: 2, startMin: 660, endMin: 720 }]);
  });
  it("a touching boundary is not a clash (10-12 vs 12-14)", () => {
    expect(findSessionClashes([e("A", 2, 600, 720, ["d1"]), e("B", 2, 720, 840, ["d1"])])).toEqual([]);
  });
  it("same slot but disjoint weeks is not a clash", () => {
    expect(findSessionClashes([e("A", 2, 600, 720, ["d1"]), e("B", 2, 600, 720, ["d2"])])).toEqual([]);
  });
  it("two sessions of the same course never clash with each other", () => {
    expect(findSessionClashes([e("A", 2, 600, 720, ["d1"]), e("A", 2, 600, 720, ["d1"])])).toEqual([]);
  });
  it("reports one clash per course pair and slot", () => {
    const r = findSessionClashes([
      e("A", 2, 600, 720, ["d1"]),
      e("A", 2, 600, 720, ["d1"]),
      e("B", 2, 600, 720, ["d1"]),
    ]);
    expect(r).toHaveLength(1);
  });
});

describe("findExamClashes", () => {
  it("flags two exams on the same date with overlapping times", () => {
    const r = findExamClashes([
      { code: "B", date: "2027-02-10", startMin: 480, endMin: 600 },
      { code: "A", date: "2027-02-10", startMin: 540, endMin: 660 },
    ]);
    expect(r).toEqual([{ kind: "exam", a: "A", b: "B", date: "2027-02-10", startMin: 540, endMin: 600 }]);
  });
});

describe("sameClashes", () => {
  const c = (a, b, startMin) => ({ kind: "session", a, b, weekday: 1, startMin, endMin: 720 });
  const map = (list) => {
    const m = new Map();
    for (const x of list) for (const code of [x.a, x.b]) m.set(code, [...(m.get(code) || []), x]);
    return m;
  };
  it("is true for fresh maps with the same codes and clashes", () => {
    expect(sameClashes(map([c("A", "B", 600)]), map([c("A", "B", 600)]))).toBe(true);
    expect(sameClashes(new Map(), new Map())).toBe(true);
  });
  it("is false when a clash changed, appeared or went away", () => {
    expect(sameClashes(map([c("A", "B", 600)]), map([c("A", "B", 630)]))).toBe(false);
    expect(sameClashes(map([c("A", "B", 600)]), map([c("A", "B", 600), c("A", "C", 600)]))).toBe(false);
    expect(sameClashes(map([c("A", "B", 600)]), new Map())).toBe(false);
  });
});

describe("sameClashList", () => {
  const c = (a, b, termLabel) => ({ kind: "session", a, b, weekday: 1, startMin: 600, endMin: 720, termLabel });
  it("compares clashes and their term labels in order", () => {
    expect(sameClashList([c("A", "B", "WiSe")], [c("A", "B", "WiSe")])).toBe(true);
    expect(sameClashList([], [])).toBe(true);
    expect(sameClashList([c("A", "B", "WiSe")], [c("A", "B", "SoSe")])).toBe(false);
    expect(sameClashList([c("A", "B", "WiSe")], [])).toBe(false);
  });
});
