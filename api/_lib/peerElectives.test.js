import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mock the DB client before importing peerElectives.js ─────────────────────
// peerElectives.js calls getDb() which requires DATABASE_URL, so tests run
// against a stubbed db.execute. `sql` is mocked to keep its template parts so
// the tests can read the query text that would have been sent.

const mockExecute = vi.fn();
const mockDb = { execute: mockExecute };

vi.mock("../../db/client.js", () => ({ getDb: () => mockDb }));

vi.mock("drizzle-orm", () => ({
  sql: Object.assign((strings, ...values) => ({ sql: strings, values }), { raw: (s) => ({ sql: [s], values: [] }) }),
}));

import { getPeerElectives } from "./peerElectives.js";

// Flatten a (possibly nested) mocked sql`` fragment into text; bound values
// render as $v so the assertions never depend on parameter numbering.
function text(frag) {
  if (!frag || typeof frag !== "object" || !frag.sql) return "$v";
  return frag.sql.reduce((out, s, i) => out + s + (i < frag.values.length ? text(frag.values[i]) : ""), "");
}
const sentSql = () => text(mockExecute.mock.calls[0][0]).replace(/\s+/g, " ");

beforeEach(() => {
  vi.clearAllMocks();
  mockExecute.mockResolvedValue({ rows: [] });
});

describe("getPeerElectives", () => {
  it("returns [] without querying when tenantId is missing", async () => {
    const result = await getPeerElectives(null, "ASM", "MM");
    expect(result).toEqual([]);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it("returns [] without querying when trackCode is missing", async () => {
    const result = await getPeerElectives(1, null, "MM");
    expect(result).toEqual([]);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it("filters out courses below the MIN_STUDENTS=3 privacy floor", async () => {
    mockExecute.mockResolvedValue({
      rows: [
        { courseCode: "AE1", studentCount: 5 },
        { courseCode: "AE2", studentCount: 2 },
        { courseCode: "AE3", studentCount: "3" }, // count() can arrive as a string
      ],
    });
    const result = await getPeerElectives(1, "ASM", "MM");
    expect(result).toEqual([
      { courseCode: "AE1", studentCount: 5 },
      { courseCode: "AE3", studentCount: 3 },
    ]);
  });

  it("caps results at MAX_RESULTS=12", async () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ courseCode: `C${i}`, studentCount: 10 }));
    mockExecute.mockResolvedValue({ rows });
    const result = await getPeerElectives(1, "ASM", "MM");
    expect(result.length).toBe(12);
  });

  it("returns [] (fail-soft) when the query throws", async () => {
    mockExecute.mockRejectedValue(new Error("db down"));
    const result = await getPeerElectives(1, "ASM", "MM");
    expect(result).toEqual([]);
  });

  it("queries without a profile filter when profileCode is omitted", async () => {
    await getPeerElectives(1, "ASM");
    expect(sentSql()).not.toContain("profile_code =");
    await getPeerElectives(1, "ASM", "MM");
    expect(text(mockExecute.mock.calls[1][0])).toContain("cp.profile_code =");
  });

  it("excludes compulsory (core/profile) rows — e.g. the thesis — via displayType", async () => {
    await getPeerElectives(1, "ASM", "MM");
    expect(sentSql()).toContain("pc.display_type NOT IN ('core', 'profile')");
  });

  // Duplicate-plan bug (production QA 2026-10-04): a student's abandoned
  // duplicate plans must not count toward a course's popularity.
  it("counts each student's current plan only, on its active variant", async () => {
    await getPeerElectives(1, "ASM", "MM");
    const q = sentSql();
    expect(q).toContain("DISTINCT ON (p.user_id)");
    expect(q).toContain("FROM current_plans cp");
    expect(q).toContain("pc.variant = cp.active_variant");
  });
});
