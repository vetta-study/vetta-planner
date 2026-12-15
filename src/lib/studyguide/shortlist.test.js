import { describe, expect, it } from "vitest";
import {
  partitionShortlist,
  readShortlist,
  SHORTLIST_MAX,
  shortlistKey,
  toggleCode,
  writeShortlist,
} from "./shortlist.js";

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = String(v);
    },
    data,
  };
}

const throwing = {
  getItem() {
    throw new Error("SecurityError");
  },
  setItem() {
    throw new Error("QuotaExceededError");
  },
};

describe("shortlist storage", () => {
  it("keys per tenant", () => {
    const s = memoryStorage();
    writeShortlist("tum", ["A1"], s);
    writeShortlist("tudelft-ide", ["B1"], s);
    expect(shortlistKey("tum")).toBe("aePlanner.shortlist.tum");
    expect(readShortlist("tum", s).codes).toEqual(["A1"]);
    expect(readShortlist("tudelft-ide", s).codes).toEqual(["B1"]);
  });

  it("drops junk, duplicates and anything past the cap", () => {
    const many = Array.from({ length: 30 }, (_, i) => `C${i + 10}`);
    const s = memoryStorage({ [shortlistKey("x")]: JSON.stringify(["A1", "A1", 3, "<script>", ...many]) });
    const { codes, persisted } = readShortlist("x", s);
    expect(codes[0]).toBe("A1");
    expect(codes).not.toContain("<script>");
    expect(codes.length).toBe(SHORTLIST_MAX);
    expect(persisted).toBe(true);
  });

  it("falls back to an empty, unsaved list when storage throws or is corrupt", () => {
    expect(readShortlist("x", throwing)).toEqual({ codes: [], persisted: false });
    expect(writeShortlist("x", ["A1"], throwing)).toBe(false);
    expect(writeShortlist("x", ["A1"], null)).toBe(false);
    const corrupt = memoryStorage({ [shortlistKey("x")]: "{not json" });
    expect(readShortlist("x", corrupt)).toEqual({ codes: [], persisted: false });
  });
});

describe("toggleCode", () => {
  it("adds, removes, ignores invalid codes, and stops at the cap", () => {
    expect(toggleCode([], "A1")).toEqual(["A1"]);
    expect(toggleCode(["A1"], "A1")).toEqual([]);
    expect(toggleCode(["A1"], "bad code")).toEqual(["A1"]);
    const full = Array.from({ length: SHORTLIST_MAX }, (_, i) => `C${i + 10}`);
    expect(toggleCode(full, "Z1")).toBe(full);
  });
});

describe("partitionShortlist", () => {
  it("splits codes into live and stale against the index", () => {
    const rows = new Map([["A1", {}]]);
    expect(partitionShortlist(["A1", "GONE9"], rows)).toEqual({ live: ["A1"], stale: ["GONE9"] });
  });
});
