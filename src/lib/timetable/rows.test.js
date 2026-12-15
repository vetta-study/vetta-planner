import { describe, expect, it } from "vitest";
import { checkGroups, diffRows, normalizeExam, normalizeSession, normalizeTerm, sessionKey, slotKey } from "./rows.js";

const TERM_IN = {
  label: " WiSe 2026/27 ",
  academicYear: 2026,
  catalogueSlot: 1,
  lectureStart: "2026-10-12",
  lectureEnd: "2027-02-05",
  holidays: [{ from: "2026-12-24", to: "2027-01-06", label: "Christmas" }],
  timezone: "Europe/Berlin",
};

describe("normalizeTerm", () => {
  it("accepts a valid term and trims the label", () => {
    expect(normalizeTerm(TERM_IN, 2).value.label).toBe("WiSe 2026/27");
  });
  it("rejects a slot outside 1..slotsPerYear", () => {
    expect(normalizeTerm({ ...TERM_IN, catalogueSlot: 3 }, 2).error).toMatch(/slot/i);
  });
  it("rejects end before start and an unknown timezone", () => {
    expect(normalizeTerm({ ...TERM_IN, lectureEnd: "2026-10-01" }, 2).error).toBeTruthy();
    expect(normalizeTerm({ ...TERM_IN, timezone: "UTC" }, 2).error).toBeTruthy();
  });
});

describe("normalizeSession", () => {
  const ok = {
    kind: "tutorial",
    groupLabel: " A ",
    weekday: 2,
    startMin: 600,
    endMin: 690,
    weeks: [3, 1, 3],
    room: "",
    note: null,
  };
  it("normalises group, weeks and empty room", () => {
    expect(normalizeSession(ok, 17).value).toEqual({
      kind: "tutorial",
      groupLabel: "A",
      weekday: 2,
      startMin: 600,
      endMin: 690,
      weeks: [1, 3],
      room: null,
      note: null,
    });
  });
  it("keeps a numeric id", () => {
    expect(normalizeSession({ ...ok, id: 9 }, 17).value.id).toBe(9);
  });
  it("rejects bad times, weekday 7, and weeks outside the term", () => {
    expect(normalizeSession({ ...ok, endMin: 600 }, 17).error).toBeTruthy();
    expect(normalizeSession({ ...ok, weekday: 7 }, 17).error).toBeTruthy();
    expect(normalizeSession({ ...ok, weeks: [18] }, 17).error).toBeTruthy();
    expect(normalizeSession({ ...ok, weeks: [] }, 17).error).toBeTruthy();
  });
});

describe("normalizeExam", () => {
  it("rejects an impossible date", () => {
    expect(normalizeExam({ date: "2027-02-30", startMin: 480, endMin: 600 }).error).toBeTruthy();
  });
});

describe("checkGroups", () => {
  it("rejects a kind that mixes grouped and ungrouped sessions", () => {
    expect(
      checkGroups([
        { kind: "tutorial", groupLabel: "A" },
        { kind: "tutorial", groupLabel: null },
      ])
    ).toMatch(/tutorial/);
    expect(
      checkGroups([
        { kind: "lecture", groupLabel: null },
        { kind: "tutorial", groupLabel: "A" },
      ])
    ).toBeNull();
  });
});

describe("diffRows", () => {
  const existing = [
    {
      id: 1,
      revision: 0,
      kind: "lecture",
      groupLabel: null,
      weekday: 1,
      startMin: 600,
      endMin: 720,
      weeks: null,
      room: "A",
      note: null,
    },
    {
      id: 2,
      revision: 3,
      kind: "tutorial",
      groupLabel: "A",
      weekday: 2,
      startMin: 600,
      endMin: 660,
      weeks: null,
      room: null,
      note: null,
    },
  ];
  it("an unchanged resend touches nothing", () => {
    const r = diffRows(
      existing,
      existing.map(({ revision, ...x }) => x),
      sessionKey
    );
    expect(r).toEqual({ toInsert: [], toUpdate: [], toDelete: [], unknownIds: [] });
  });
  it("updates changed rows with revision + 1, inserts new, deletes missing", () => {
    const incoming = [
      { ...existing[0], room: "B" },
      { kind: "lab", groupLabel: null, weekday: 4, startMin: 840, endMin: 960, weeks: null, room: null, note: null },
    ];
    const r = diffRows(existing, incoming, sessionKey);
    expect(r.toUpdate).toEqual([{ id: 1, row: incoming[0], revision: 1 }]);
    expect(r.toInsert).toEqual([incoming[1]]);
    expect(r.toDelete).toEqual([2]);
  });
  it("reports ids that do not belong to this course, and duplicates", () => {
    const r = diffRows(existing, [{ ...existing[0] }, { ...existing[0] }, { ...existing[1], id: 99 }], sessionKey);
    expect(r.unknownIds.sort()).toEqual([1, 99]);
  });
});

describe("slotKey / sessionKey", () => {
  const row = { kind: "lecture", groupLabel: null, weekday: 1, startMin: 600, endMin: 720, weeks: null, room: "A" };
  it("slotKey ignores the note; sessionKey does not", () => {
    expect(slotKey({ ...row, note: "moved" })).toBe(slotKey({ ...row, note: null }));
    expect(sessionKey({ ...row, note: "moved" })).not.toBe(sessionKey({ ...row, note: null }));
  });
  it("both change when the slot changes", () => {
    expect(slotKey({ ...row, room: "B" })).not.toBe(slotKey(row));
    expect(sessionKey({ ...row, room: "B" })).not.toBe(sessionKey(row));
  });
});
