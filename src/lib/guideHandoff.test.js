import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  publishBrowseState,
  readGuideParams,
  recallBrowseFilters,
  rememberBrowseFilters,
  saveBrowseState,
  savePendingAdd,
  stripGuideParams,
  takeBrowseState,
  takePendingAdd,
} from "./guideHandoff.js";

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

describe("readGuideParams", () => {
  it("reads each hand-off param", () => {
    expect(readGuideParams("?add=IDEM305")).toMatchObject({ add: "IDEM305", any: true });
    expect(readGuideParams("?shortlist=A1,B2,A1").shortlist).toEqual(["A1", "B2"]);
    expect(readGuideParams("?view=timetable&course=AE4130")).toMatchObject({
      timetable: true,
      timetableCourse: "AE4130",
    });
    expect(readGuideParams("?view=timetable")).toMatchObject({ timetable: true, timetableCourse: null, any: true });
    expect(readGuideParams("?restoreBrowse=1").restoreBrowse).toBe(true);
    expect(readGuideParams("?step=3").any).toBe(false);
  });

  it("rejects malformed codes and oversize shortlists", () => {
    expect(readGuideParams("?add=<script>").add).toBeNull();
    expect(readGuideParams("?add=A").add).toBeNull();
    expect(readGuideParams("?shortlist=A1,<b>").shortlist).toEqual([]);
    const many = Array.from({ length: 21 }, (_, i) => `C${i + 10}`).join(",");
    expect(readGuideParams(`?shortlist=${many}`).shortlist).toEqual([]);
    expect(readGuideParams("?view=plan&course=AE4130")).toMatchObject({ timetable: false, timetableCourse: null });
    // Still "any": the param is stripped even when its value is refused.
    expect(readGuideParams("?add=<x>").any).toBe(true);
  });
});

describe("stripGuideParams", () => {
  it("removes only the hand-off params", () => {
    const out = stripGuideParams(
      new URLSearchParams("step=3&add=X1&shortlist=A1&view=timetable&course=X1&restoreBrowse=1")
    );
    expect(out.toString()).toBe("step=3");
    expect(stripGuideParams(new URLSearchParams("view=plan&add=X1")).toString()).toBe("view=plan");
  });
});

describe("session storage round trip", () => {
  beforeEach(() => vi.stubGlobal("sessionStorage", memoryStorage()));
  afterEach(() => {
    vi.unstubAllGlobals();
    publishBrowseState(null);
  });

  it("saves the published Browse state with scrollY and reads it back once", () => {
    vi.stubGlobal("scrollY", 640);
    publishBrowseState({ search: "robot", filters: { fQ: 2, fCat: "x", bogus: 1 } });
    saveBrowseState("tum");
    expect(takeBrowseState("tum")).toEqual({ search: "robot", filters: { fQ: 2, fCat: "x" }, scrollY: 640 });
    expect(takeBrowseState("tum")).toBeNull();
  });

  it("restores the pre-2026-10-01 assessment value 'project' as 'noexam'", () => {
    publishBrowseState({ search: "", filters: { fAssess: "project" } });
    saveBrowseState("tum");
    expect(takeBrowseState("tum").filters).toEqual({ fAssess: "noexam" });
  });

  it("malformed JSON or throwing storage yields null, never a throw", () => {
    sessionStorage.setItem("aePlanner.browseState.tum", "{nope");
    expect(takeBrowseState("tum")).toBeNull();
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => saveBrowseState("tum")).not.toThrow();
    expect(takeBrowseState("tum")).toBeNull();
    expect(() => savePendingAdd("tum", "X1")).not.toThrow();
    expect(takePendingAdd("tum")).toBeNull();
  });

  it("pending add is per tenant and consumed once", () => {
    savePendingAdd("tudelft-ide", "IDEM305");
    expect(takePendingAdd("tum")).toBeNull();
    expect(takePendingAdd("tudelft-ide")).toBe("IDEM305");
    expect(takePendingAdd("tudelft-ide")).toBeNull();
  });
});

// P2.4 (browse-relevance spec §7): Browse filters survive closing and
// reopening Browse within the tab (TU Delft, where Browse closes).
describe("rememberBrowseFilters / recallBrowseFilters", () => {
  beforeEach(() => vi.stubGlobal("sessionStorage", memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it("round-trips the filters, is not cleared by reading, and drops unknown keys", () => {
    rememberBrowseFilters("tudelft", { fQ: 2, fEC: 5, filterPPD: true, bogus: 1 });
    expect(recallBrowseFilters("tudelft")).toEqual({ fQ: 2, fEC: 5, filterPPD: true });
    expect(recallBrowseFilters("tudelft")).toEqual({ fQ: 2, fEC: 5, filterPPD: true });
  });

  it("is per tenant", () => {
    rememberBrowseFilters("tudelft", { fQ: 2 });
    expect(recallBrowseFilters("tum")).toBeNull();
  });

  it("maps the pre-2026-10-01 assessment value", () => {
    rememberBrowseFilters("tudelft", { fAssess: "project" });
    expect(recallBrowseFilters("tudelft")).toEqual({ fAssess: "noexam" });
  });

  it("never throws when storage is blocked", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => rememberBrowseFilters("tudelft", { fQ: 1 })).not.toThrow();
    expect(recallBrowseFilters("tudelft")).toBeNull();
  });
});
