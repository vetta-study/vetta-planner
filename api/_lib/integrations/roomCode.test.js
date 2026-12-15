import { describe, expect, it } from "vitest";
import { normaliseRoomCode } from "./roomCode.js";

describe("normaliseRoomCode", () => {
  it.each([
    ["5606.EG.011", "5606.EG.011"],
    ["  5606.eg.011 ", "5606.EG.011"],
    ["5606.EG.011@5606", "5606.EG.011"],
    ["0101.01.100", "0101.01.100"],
    ["1234.Z1.A.B2", "1234.Z1.A.B2"],
    ["Hörsaal MW 0001 (5606.EG.011)", "5606.EG.011"],
  ])("%j → %j", (input, out) => {
    expect(normaliseRoomCode(input)).toBe(out);
  });

  it.each([
    "MW 0001",
    "",
    "   ",
    "5606.EG",
    "A606.EG.011",
    "5606.EG.011.",
    "x",
    null,
    undefined,
    42,
  ])("%j has no code", (input) => {
    expect(normaliseRoomCode(input)).toBeNull();
  });
});
