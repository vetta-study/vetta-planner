import { beforeEach, expect, it, vi } from "vitest";

// enrichPlanCourses joins bare plan_courses rows to full course metadata — it
// feeds every hydrated/shared plan the student and advisor see. These tests pin
// the reshaping and the fail-soft fallbacks (no codes, missing course detail),
// not Drizzle itself.

const mockSelect = vi.fn();
const mockDb = { select: mockSelect };
vi.mock("../../db/client.js", () => ({
  getDb: () => mockDb,
  schema: {
    courses: { code: "code", tenantId: "tenant_id" },
  },
}));

vi.mock("drizzle-orm", () => ({
  and: (...args) => ({ and: args }),
  eq: (a, b) => ({ eq: [a, b] }),
  inArray: (a, b) => ({ inArray: [a, b] }),
}));

import { enrichPlanCourses } from "./enrichPlanCourses.js";

// db.select().from().where() → Promise.
function whereChain(result) {
  return { from: () => ({ where: () => Promise.resolve(result) }) };
}

beforeEach(() => vi.clearAllMocks());

it("returns [] for empty or nullish input without querying", async () => {
  expect(await enrichPlanCourses([], 1)).toEqual([]);
  expect(await enrichPlanCourses(null, 1)).toEqual([]);
  expect(mockSelect).not.toHaveBeenCalled();
});

it("returns placeholder-shaped rows when no row carries a course code", async () => {
  const rows = [{ assignedQ: 1, variant: "A" }];
  const result = await enrichPlanCourses(rows, 1);
  expect(mockSelect).not.toHaveBeenCalled();
  expect(result[0]).toMatchObject({
    code: "—",
    name: "Unknown course",
    ec: 0,
    type: "elective",
    category: null,
    tags: [],
    prereqs: [],
  });
});

it("enriches rows with course detail", async () => {
  const course = {
    code: "AE1",
    name: "Aerodynamics",
    ec: 5,
    type: "core",
    category: "me",
    tags: ["fluid"],
    prereqs: ["AE0"],
    desc: "d",
    quarters: [1, 2],
    span: 2,
  };
  mockSelect.mockReturnValueOnce(whereChain([course]));

  const [row] = await enrichPlanCourses([{ courseCode: "AE1", assignedQ: 1, variant: "A", note: "n" }], 7);

  expect(row).toMatchObject({
    courseCode: "AE1",
    code: "AE1",
    name: "Aerodynamics",
    ec: 5,
    type: "core",
    category: "me",
    tags: ["fluid"],
    prereqs: ["AE0"],
    quarters: [1, 2],
    span: 2,
    note: "n",
  });
});

it("omits `i18n` from an enriched row when the course has no translation", async () => {
  const course = { code: "AE1", name: "Aerodynamics", ec: 5, type: "core", quarters: [1], span: 1, i18n: null };
  mockSelect.mockReturnValueOnce(whereChain([course]));
  const [row] = await enrichPlanCourses([{ courseCode: "AE1", assignedQ: 1, variant: "A" }], 7);
  expect(row).not.toHaveProperty("i18n");
});

it("passes through `i18n` on an enriched row when the course has a translation", async () => {
  const course = {
    code: "AE1",
    name: "Aerodynamics",
    ec: 5,
    type: "core",
    quarters: [1],
    span: 1,
    i18n: { de: { name: "Aerodynamik" } },
  };
  mockSelect.mockReturnValueOnce(whereChain([course]));
  const [row] = await enrichPlanCourses([{ courseCode: "AE1", assignedQ: 1, variant: "A" }], 7);
  expect(row.i18n).toEqual({ de: { name: "Aerodynamik" } });
});

it("falls back to safe defaults when a code has no matching course row", async () => {
  mockSelect.mockReturnValueOnce(whereChain([]));
  const [row] = await enrichPlanCourses([{ courseCode: "GONE", assignedQ: 3, variant: "A" }], 7);
  expect(row).toMatchObject({
    code: "GONE",
    name: "GONE", // name falls back to the code
    ec: 0,
    type: "elective",
    category: null,
    tags: [],
    prereqs: [],
    quarters: [3], // falls back to [assignedQ]
    span: 1,
  });
});

// ── Custom courses ───────────────────────────────────────────────────────────
// The whole reason plan_courses.custom_* exists: a module from another Master's
// programme has no `courses` row, so the catalogue join misses and the old
// version of this feature rendered every custom entry as "Unknown course, 0 EC"
// — dropping its credits out of the total the submission gate reads.

it("enriches a custom course from its own stored columns, not the catalogue", async () => {
  mockSelect.mockReturnValueOnce(whereChain([]));
  const [row] = await enrichPlanCourses(
    [
      {
        courseCode: "ME4001",
        assignedQ: 2,
        variant: "A",
        displayType: "custom",
        customName: "Advanced Thermodynamics",
        customEc: 5,
        customLink: "https://x.test/c",
        customSpan: 2,
      },
    ],
    7
  );
  expect(row).toMatchObject({
    code: "ME4001",
    name: "Advanced Thermodynamics",
    ec: 5, // the point of the whole feature — NOT 0
    type: "custom",
    category: "custom",
    tags: ["custom"],
    quarters: [2],
    span: 2,
    customLink: "https://x.test/c",
  });
});

// Keyed on customName rather than displayType, because displayType is
// client-supplied: an old row carrying "custom" with no metadata behind it must
// fall through to the normal path, not render a nameless 0-EC card.
it("ignores displayType 'custom' when no custom metadata was stored", async () => {
  const course = { code: "AE1", name: "Aero", ec: 5, type: "core", quarters: [1], span: 1 };
  mockSelect.mockReturnValueOnce(whereChain([course]));
  const [row] = await enrichPlanCourses(
    [{ courseCode: "AE1", assignedQ: 1, variant: "A", displayType: "custom", customName: null }],
    7
  );
  expect(row.name).toBe("Aero");
  expect(row.ec).toBe(5);
});
