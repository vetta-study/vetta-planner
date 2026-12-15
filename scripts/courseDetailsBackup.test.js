import { beforeEach, describe, expect, it, vi } from "vitest";

// Covers scripts/lib/courseDetailsBackup.mjs (06-spec §1.2). Top-level so the
// vitest include glob (scripts/*.test.js) picks it up.

vi.mock("drizzle-orm", () => ({
  and: (...args) => ({ and: args }),
  eq: (a, b) => ({ eq: [a, b] }),
  inArray: (a, b) => ({ inArray: [a, b] }),
}));
vi.mock("../db/client.js", () => ({
  schema: {
    courses: { id: "c.id", tenantId: "c.tenant_id", code: "c.code" },
    courseDetails: new Proxy({}, { get: (_t, k) => `d.${String(k)}` }),
  },
}));

import { dumpCourseDetails, restoreCourseDetails } from "./lib/courseDetailsBackup.mjs";

let selectResults = [];
const written = [];
function makeDb() {
  const chain = (desc) => ({
    ...desc,
    from: () => chain(desc),
    innerJoin: () => chain(desc),
    where: ($where) => chain({ ...desc, $where }),
    set: ($set) => chain({ ...desc, $set }),
    values: ($values) => chain({ ...desc, $values }),
    onConflictDoUpdate: ($conflict) => chain({ ...desc, $conflict }),
    // biome-ignore lint/suspicious/noThenProperty: thenable query mock.
    then: (resolve) => resolve(selectResults.shift() ?? []),
  });
  return {
    select: ($select) => chain({ op: "select", $select }),
    insert: (table) => chain({ op: "insert", table }),
    update: (table) => chain({ op: "update", table }),
    batch: vi.fn(async (statements) => {
      written.push(...statements);
      return statements;
    }),
  };
}

const LECTURERS = [{ name: "Dr. S. Colombo", role: null }];

beforeEach(() => {
  selectResults = [];
  written.length = 0;
});

describe("dumpCourseDetails", () => {
  it("selects the code plus every details column, lecturers included", async () => {
    const db = makeDb();
    const spy = vi.spyOn(db, "select");
    selectResults = [[{ code: "IDEM305", tenantId: 2, lecturers: LECTURERS }]];
    const rows = await dumpCourseDetails(db, 2, ["IDEM305"]);
    expect(rows).toEqual([{ code: "IDEM305", tenantId: 2, lecturers: LECTURERS }]);
    const cols = Object.keys(spy.mock.calls[0][0]);
    expect(cols).toContain("code");
    expect(cols).toContain("lecturers");
    expect(cols).toContain("blocks");
    expect(cols).not.toContain("id");
    expect(cols).not.toContain("courseId");
  });

  it("returns [] for an empty code list without querying", async () => {
    const db = makeDb();
    const spy = vi.spyOn(db, "select");
    expect(await dumpCourseDetails(db, 2, [])).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("restoreCourseDetails", () => {
  const dump = [
    { tenantId: 2, code: "IDEM305", objectives: "Learn", lecturers: LECTURERS, blocks: {} },
    { tenantId: 2, code: "GONE1", objectives: "x" },
  ];

  it("replace: upserts by the course's current id and reports codes that no longer exist", async () => {
    selectResults = [[{ id: 900, tenantId: 2, code: "IDEM305" }]];
    const r = await restoreCourseDetails(makeDb(), dump, { mode: "replace" });
    expect(r).toEqual({ restored: 1, skippedCodes: ["GONE1"] });
    expect(written).toHaveLength(1);
    expect(written[0].op).toBe("insert");
    expect(written[0].$values).toMatchObject({ tenantId: 2, courseId: 900, lecturers: LECTURERS });
  });

  it("fill: only fills fields that are empty on the live row", async () => {
    selectResults = [
      [{ id: 900, tenantId: 2, code: "IDEM305" }],
      [{ courseId: 900, objectives: "Kept", lecturers: [], blocks: {} }],
    ];
    const r = await restoreCourseDetails(makeDb(), dump, { mode: "fill" });
    expect(r.restored).toBe(1);
    expect(written[0].op).toBe("update");
    expect(written[0].$set).toEqual({ lecturers: LECTURERS });
  });

  it("refuses an unknown mode", async () => {
    await expect(restoreCourseDetails(makeDb(), dump, { mode: "merge" })).rejects.toThrow(/unknown mode/);
  });
});
