import { describe, expect, it } from "vitest";
import { pairExams, pairSessions, sessionFamily } from "./pairing.js";

const slot = (over) => ({
  kind: "lecture",
  groupLabel: null,
  weekday: 1,
  startMin: 600,
  endMin: 690,
  weeks: null,
  room: "R1",
  ...over,
});
const rec = (externalId, over) => ({ externalId, ...slot(over) });
const row = (id, over) => ({ id, note: null, ...slot(over) });
const link = (externalId, localId) => ({ id: 100 + localId, externalId, localId });

describe("sessionFamily", () => {
  it("splits LV|group|kind|n", () => {
    expect(sessionFamily("950|A|lecture|2")).toEqual({ family: "950|A|lecture", n: 2 });
    expect(sessionFamily("plain")).toEqual({ family: "plain", n: 0 });
  });
});

describe("pairSessions (amendment 4)", () => {
  it("pairs an unchanged slot with its row even when the ordinal shifted", () => {
    // Wed series (was n=2) is now listed first; Mon series moved to Tue.
    const rows = [row(1, { weekday: 1 }), row(2, { weekday: 3 })];
    const links = new Map([
      [1, link("950||lecture|1", 1)],
      [2, link("950||lecture|2", 2)],
    ]);
    const pairs = pairSessions(
      [rec("950||lecture|1", { weekday: 3 }), rec("950||lecture|2", { weekday: 2 })],
      rows,
      links
    );
    const byRow = Object.fromEntries(pairs.map((p) => [p.row?.id, p.record]));
    expect(byRow[2]).toMatchObject({ weekday: 3, externalId: "950||lecture|2" }); // exact slot kept its row + id
    expect(byRow[1]).toMatchObject({ weekday: 2, externalId: "950||lecture|1" }); // moved slot = update of row 1
    expect(pairs.every((p) => p.row)).toBe(true);
  });

  it("adopts an unlinked row with the identical slot instead of inserting a duplicate", () => {
    const pairs = pairSessions([rec("950||lecture|1")], [row(9)], new Map());
    expect(pairs).toEqual([{ record: rec("950||lecture|1"), row: row(9), link: null }]);
  });

  it("creates what has no partner and never reuses an adopted external id", () => {
    const rows = [row(1, { weekday: 4 })];
    const links = new Map([[1, link("950||lecture|1", 1)]]);
    const pairs = pairSessions(
      [rec("950||lecture|1", { weekday: 1 }), rec("950||lecture|2", { weekday: 4 })],
      rows,
      links
    );
    const create = pairs.find((p) => !p.row);
    const update = pairs.find((p) => p.row);
    expect(update.record).toMatchObject({ weekday: 4, externalId: "950||lecture|1" });
    expect(create.record).toMatchObject({ weekday: 1, externalId: "950||lecture|2" });
  });

  it("renames a create whose id an adopted record took", () => {
    const rows = [row(1, { weekday: 5 })];
    const links = new Map([[1, link("950||lecture|1", 1)]]);
    // n=2 exact-matches row 1 (adopts id …|1); n=1 has no partner left → must not reuse …|1
    const pairs = pairSessions(
      [rec("950||lecture|1", { weekday: 2 }), rec("950||lecture|2", { weekday: 5 })],
      rows,
      links
    );
    const ids = pairs.map((p) => p.record.externalId).sort();
    expect(ids).toEqual(["950||lecture|1", "950||lecture|2"]);
    expect(new Set(ids).size).toBe(2);
  });

  it("renames an adoption whose id a linked pair was rewritten to (no duplicate id in a batch)", () => {
    // Row 1 is linked as …|2. Record …|1 moved (no slot match) → paired by order
    // with row 1 and rewritten to …|2; record …|2 adopts the unlinked row 9.
    const rows = [row(1, { weekday: 1 }), row(9, { weekday: 5 })];
    const links = new Map([[1, link("950||lecture|2", 1)]]);
    const pairs = pairSessions(
      [rec("950||lecture|1", { weekday: 2 }), rec("950||lecture|2", { weekday: 5 })],
      rows,
      links
    );
    const byRow = Object.fromEntries(pairs.map((p) => [p.row?.id, p.record.externalId]));
    expect(byRow[1]).toBe("950||lecture|2");
    expect(byRow[9]).toBe("950||lecture|1");
    expect(new Set(pairs.map((p) => p.record.externalId)).size).toBe(pairs.length);
  });

  it("an adoption keeps its own id when nothing else claims it", () => {
    const pairs = pairSessions([rec("950||lecture|3")], [row(9)], new Map(), ["950||lecture|1"]);
    expect(pairs[0]).toMatchObject({ row: { id: 9 }, record: { externalId: "950||lecture|3" } });
  });

  it("leaves linked rows of a family that lost a series unpaired (retire phase decides)", () => {
    const rows = [row(1), row(2, { weekday: 3 })];
    const links = new Map([
      [1, link("950||lecture|1", 1)],
      [2, link("950||lecture|2", 2)],
    ]);
    const pairs = pairSessions([rec("950||lecture|1")], rows, links);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].row.id).toBe(1);
  });
});

describe("pairExams", () => {
  const exam = (over) => ({ date: "2027-02-10", startMin: 480, endMin: 600, room: null, label: null, ...over });
  it("follows the link, else adopts the identical unlinked exam, else creates", () => {
    const rows = [
      { id: 1, ...exam() },
      { id: 2, ...exam({ date: "2027-03-01" }) },
    ];
    const byRow = new Map([[1, { externalId: "x1", localId: 1 }]]);
    const byExt = new Map([["x1", { externalId: "x1", localId: 1 }]]);
    const out = pairExams(
      [
        { externalId: "x1", ...exam({ room: "MW 2001" }) },
        { externalId: "x2", ...exam({ date: "2027-03-01" }) },
        { externalId: "x3", ...exam({ date: "2027-04-01" }) },
      ],
      rows,
      byRow,
      byExt
    );
    expect(out.map((p) => p.row?.id ?? null)).toEqual([1, 2, null]);
  });
});
