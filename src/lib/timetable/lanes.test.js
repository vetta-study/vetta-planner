import { describe, expect, it } from "vitest";
import { layoutLanes } from "./lanes.js";

const b = (id, startMin, endMin) => ({ id, startMin, endMin });

describe("layoutLanes", () => {
  it("puts overlapping blocks side by side and gives the whole cluster the same lane count", () => {
    const r = layoutLanes([b(1, 600, 720), b(2, 660, 780), b(3, 900, 960)]);
    const byId = Object.fromEntries(r.map((x) => [x.id, [x.lane, x.lanes]]));
    expect(byId).toEqual({ 1: [0, 2], 2: [1, 2], 3: [0, 1] });
  });
  it("reuses a freed lane inside one cluster", () => {
    const r = layoutLanes([b(1, 600, 900), b(2, 600, 660), b(3, 680, 720)]);
    const byId = Object.fromEntries(r.map((x) => [x.id, [x.lane, x.lanes]]));
    expect(byId).toEqual({ 1: [0, 2], 2: [1, 2], 3: [1, 2] });
  });
});
