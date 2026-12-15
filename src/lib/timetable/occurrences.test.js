import { describe, expect, it } from "vitest";
import { sessionDates, weeklyCandidates } from "./occurrences.js";

const TERM = {
  lectureStart: "2026-10-14", // a Wednesday
  lectureEnd: "2026-11-06",
  holidays: [{ from: "2026-10-26", to: "2026-10-26" }],
};
const MON = { weekday: 1, weeks: null };

describe("weeklyCandidates", () => {
  it("drops a Monday that falls before a mid-week lecture start", () => {
    expect(weeklyCandidates(MON, TERM).map((c) => c.date)).toEqual(["2026-10-19", "2026-10-26", "2026-11-02"]);
    expect(weeklyCandidates(MON, TERM)[0].week).toBe(2);
  });
});

describe("sessionDates", () => {
  it("skips holidays", () => {
    expect(sessionDates(MON, TERM)).toEqual(["2026-10-19", "2026-11-02"]);
  });
  it("applies the weeks filter by lecture-week index", () => {
    expect(sessionDates({ weekday: 1, weeks: [2, 4] }, TERM)).toEqual(["2026-10-19", "2026-11-02"]);
    expect(sessionDates({ weekday: 3, weeks: [1] }, TERM)).toEqual(["2026-10-14"]);
  });
  it("returns nothing when the filter matches no week", () => {
    expect(sessionDates({ weekday: 1, weeks: [9] }, TERM)).toEqual([]);
  });
});
