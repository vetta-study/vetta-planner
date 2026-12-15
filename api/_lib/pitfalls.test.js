import { beforeEach, expect, it, vi } from "vitest";

// getKnownPitfalls mines plan_validation events for the AI coach prompt. It must
// be fail-soft: no tenantId or any DB error returns the empty shape and never
// throws, so the chat keeps working with no data. These tests pin that contract
// plus the row → {code/quarter, count} coercion.

const mockExecute = vi.fn();
const mockDb = { execute: (...a) => mockExecute(...a) };
vi.mock("../../db/client.js", () => ({ getDb: () => mockDb }));

// sql is used both as a tagged template (sql`...`) and as an empty no-op (sql``).
vi.mock("drizzle-orm", () => ({
  sql: (strings, ...values) => ({ strings, values }),
}));

import { getKnownPitfalls } from "./pitfalls.js";

const EMPTY = {
  prerequisiteConflicts: [],
  missingCompulsory: [],
  overloadedQuarters: [],
  sampleSize: 0,
};

beforeEach(() => vi.clearAllMocks());

it("returns the empty shape without querying when tenantId is missing", async () => {
  expect(await getKnownPitfalls(null)).toEqual(EMPTY);
  expect(await getKnownPitfalls(0)).toEqual(EMPTY);
  expect(mockExecute).not.toHaveBeenCalled();
});

it("maps the four aggregate queries into the pitfalls shape with numeric coercion", async () => {
  mockExecute
    .mockResolvedValueOnce({ rows: [{ code: "AE1", count: "5" }] }) // prerequisiteConflicts
    .mockResolvedValueOnce({ rows: [{ code: "AE2", count: "3" }] }) // missingCompulsory
    .mockResolvedValueOnce({ rows: [{ quarter: "2", count: "4" }] }) // overloadedQuarters
    .mockResolvedValueOnce({ rows: [{ count: "42" }] }); // sampleSize

  const result = await getKnownPitfalls(7, { trackCode: "SP", profileCode: "S4S" });

  expect(mockExecute).toHaveBeenCalledTimes(4);
  expect(result).toEqual({
    prerequisiteConflicts: [{ code: "AE1", count: 5 }],
    missingCompulsory: [{ code: "AE2", count: 3 }],
    overloadedQuarters: [{ quarter: 2, count: 4 }],
    sampleSize: 42,
  });
});

it("accepts a bare-array result (no .rows wrapper) and defaults bad counts to 0", async () => {
  mockExecute
    .mockResolvedValueOnce([{ code: "AE1", count: null }])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ count: "x" }]); // non-numeric → 0

  const result = await getKnownPitfalls(7);
  expect(result.prerequisiteConflicts).toEqual([{ code: "AE1", count: 0 }]);
  expect(result.sampleSize).toBe(0);
});

it("returns the empty shape (never throws) when a query fails", async () => {
  mockExecute.mockRejectedValue(new Error("db down"));
  await expect(getKnownPitfalls(7)).resolves.toEqual(EMPTY);
});
