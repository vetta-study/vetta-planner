import { beforeEach, expect, it, vi } from "vitest";

// ── Boundary mocks for api/_lib/dismissedCourses.js ─────────────────────────
// Read path (getDismissedCourseCodes) fails soft — mirrors api/_lib/affinity.js.
// Write paths (dismissCourse/undismissCourse) throw on failure since the
// caller (api/ai-feedback.js) is a direct student action that needs to know.

let selectResult = [];
let selectShouldThrow = null;

const selectChain = {
  from: () => selectChain,
  where: () => {
    if (selectShouldThrow) throw selectShouldThrow;
    return Promise.resolve(selectResult);
  },
};

const insertWhereArgs = [];
const insertChain = {
  values: (v) => {
    insertWhereArgs.push(v);
    return insertChain;
  },
  onConflictDoNothing: () => Promise.resolve(undefined),
};

const deleteWhereArgs = [];
const deleteChain = {
  where: (w) => {
    deleteWhereArgs.push(w);
    return Promise.resolve(undefined);
  },
};

const mockDb = {
  select: vi.fn(() => selectChain),
  insert: vi.fn(() => insertChain),
  delete: vi.fn(() => deleteChain),
};

vi.mock("../../db/client.js", () => ({
  getDb: () => mockDb,
  schema: {
    aiDismissedCourses: {
      tenantId: "aiDismissedCourses.tenantId",
      userId: "aiDismissedCourses.userId",
      courseCode: "aiDismissedCourses.courseCode",
    },
  },
}));

vi.mock("drizzle-orm", () => ({ and: (...a) => ({ and: a }), eq: (a, b) => ({ eq: [a, b] }) }));

import { dismissCourse, getDismissedCourseCodes, undismissCourse } from "./dismissedCourses.js";

beforeEach(() => {
  vi.clearAllMocks();
  selectResult = [];
  selectShouldThrow = null;
  insertWhereArgs.length = 0;
  deleteWhereArgs.length = 0;
});

it("returns [] without querying the db when tenantId is missing", async () => {
  expect(await getDismissedCourseCodes(null, "user-1")).toEqual([]);
  expect(mockDb.select).not.toHaveBeenCalled();
});

it("returns [] without querying the db when userId is missing", async () => {
  expect(await getDismissedCourseCodes(1, null)).toEqual([]);
  expect(mockDb.select).not.toHaveBeenCalled();
});

it("returns the course codes for the (tenant, user) scope", async () => {
  selectResult = [{ courseCode: "AE1234" }, { courseCode: "AE5678" }];
  expect(await getDismissedCourseCodes(1, "user-1")).toEqual(["AE1234", "AE5678"]);
});

it("fails soft (returns []) when the query throws", async () => {
  selectShouldThrow = new Error("db down");
  expect(await getDismissedCourseCodes(1, "user-1")).toEqual([]);
});

it("dismissCourse inserts scoped to (tenant, user, courseCode)", async () => {
  await dismissCourse(1, "user-1", "AE1234");
  expect(insertWhereArgs).toEqual([{ tenantId: 1, userId: "user-1", courseCode: "AE1234" }]);
});

it("undismissCourse deletes scoped to (tenant, user, courseCode)", async () => {
  await undismissCourse(1, "user-1", "AE1234");
  expect(deleteWhereArgs).toHaveLength(1);
  expect(deleteWhereArgs[0].and).toEqual([
    { eq: ["aiDismissedCourses.tenantId", 1] },
    { eq: ["aiDismissedCourses.userId", "user-1"] },
    { eq: ["aiDismissedCourses.courseCode", "AE1234"] },
  ]);
});
