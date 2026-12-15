import { describe, expect, it } from "vitest";
import { slotsOfPattern } from "./offeringSlots.js";

describe("slotsOfPattern", () => {
  it("S = 2 (TUM): positions 1/3 are WiSe, 2/4 SoSe", () => {
    expect(slotsOfPattern([1, 3], 2)).toEqual([1]);
    expect(slotsOfPattern([2, 4], 2)).toEqual([2]);
    expect(slotsOfPattern([1, 2, 3, 4], 2)).toEqual([1, 2]);
    expect(slotsOfPattern([3], 2)).toEqual([1]);
  });

  it("S = 4 (TU Delft, IDE): the quarter is the slot", () => {
    expect(slotsOfPattern([1], 4)).toEqual([1]);
    expect(slotsOfPattern([3, 1, 3], 4)).toEqual([1, 3]);
    expect(slotsOfPattern([1, 2, 3, 4], 4)).toEqual([1, 2, 3, 4]);
  });

  it("ignores junk entries and refuses an unusable S", () => {
    expect(slotsOfPattern([0, -1, 1.5, "2", 2], 4)).toEqual([2]);
    expect(slotsOfPattern([1], 0)).toEqual([]);
    expect(slotsOfPattern([1], 13)).toEqual([]);
    expect(slotsOfPattern([1], null)).toEqual([]);
    expect(slotsOfPattern(null, 2)).toEqual([]);
  });
});
