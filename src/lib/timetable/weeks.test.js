import { describe, expect, it } from "vitest";
import { addDays, fmtMin, isIsoDate, isoWeekday, mondayOf } from "./dates.js";
import { inHoliday, lectureWeeks, weekCount } from "./weeks.js";

const WISE = {
  lectureStart: "2026-10-12",
  lectureEnd: "2027-02-05",
  holidays: [{ from: "2026-12-24", to: "2027-01-06", label: "Christmas" }],
};

describe("dates", () => {
  it("adds days across a month and a year boundary", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
  });
  it("knows 12 Oct 2026 is a Monday and Sunday is 7", () => {
    expect(isoWeekday("2026-10-12")).toBe(1);
    expect(isoWeekday("2026-10-18")).toBe(7);
  });
  it("finds the Monday of a week", () => {
    expect(mondayOf("2026-10-15")).toBe("2026-10-12");
    expect(mondayOf("2027-01-03")).toBe("2026-12-28");
  });
  it("rejects impossible dates", () => {
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("2026-10-12")).toBe(true);
    expect(isIsoDate(20261012)).toBe(false);
  });
  it("formats minutes", () => {
    expect(fmtMin(8 * 60 + 5)).toBe("08:05");
  });
});

describe("lectureWeeks", () => {
  it("counts weeks across New Year without restarting (ISO 53 -> 1 is irrelevant)", () => {
    const w = lectureWeeks(WISE);
    expect(w[0]).toEqual({ index: 1, monday: "2026-10-12" });
    expect(w.at(-1)).toEqual({ index: 17, monday: "2027-02-01" });
    expect(weekCount(WISE)).toBe(17);
    expect(w.find((x) => x.monday === "2027-01-04").index).toBe(13);
  });
  it("starts from the Monday of a mid-week lecture start", () => {
    expect(lectureWeeks({ lectureStart: "2026-10-14", lectureEnd: "2026-10-20", holidays: [] })).toEqual([
      { index: 1, monday: "2026-10-12" },
      { index: 2, monday: "2026-10-19" },
    ]);
  });
});

describe("inHoliday", () => {
  it("includes both ends of a holiday range", () => {
    expect(inHoliday(WISE, "2026-12-24")).toBe(true);
    expect(inHoliday(WISE, "2027-01-06")).toBe(true);
    expect(inHoliday(WISE, "2027-01-07")).toBe(false);
  });
});
