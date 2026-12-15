// The editor's `offered` marker read (timetable-next spec §6.5, archive spec
// §6 A3): course_offerings of each timetable term, raw SQL (the table and the
// link column are undeclared), tenant-scoped, behind archiveOfferings.

import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { loadTermOfferings, withTermOfferings } from "./timetableOfferings.js";

const dialect = new PgDialect();
const render = (q) => {
  const { sql: text, params } = dialect.sqlToQuery(q);
  return { text: text.replace(/\s+/g, " ").trim(), params };
};
const fakeDb = (rows) => ({ execute: vi.fn(async () => ({ rows })) });

const ROWS = [
  { term_id: 7, academic_term_id: 40, code: "IN1", status: "confirmed" },
  { term_id: 7, academic_term_id: 40, code: "IN2", status: "planned" },
  { term_id: 7, academic_term_id: 40, code: "IN3", status: "cancelled" },
  // a linked term with no offering at all: one row from the left join
  { term_id: 8, academic_term_id: 41, code: null, status: null },
  // a term the link migration / writers have not linked yet
  { term_id: 9, academic_term_id: null, code: null, status: null },
];

describe("loadTermOfferings", () => {
  it("one statement, scoped to the tenant on every table it reads", async () => {
    const db = fakeDb([]);
    await loadTermOfferings(db, 3);
    expect(db.execute).toHaveBeenCalledTimes(1);
    const { text, params } = render(db.execute.mock.calls[0][0]);
    expect(text).toMatch(
      /^select tt\.id as term_id, at\.id as academic_term_id, c\.code, o\.status from timetable_terms tt/
    );
    // the stored link counts only while it matches the term's CURRENT (year, slot) (A3)
    expect(text).toContain(
      "left join academic_terms at on at.id = tt.academic_term_id and at.tenant_id = tt.tenant_id and at.academic_year = tt.academic_year and at.slot = tt.catalogue_slot"
    );
    expect(text).toContain("left join course_offerings o on o.tenant_id = tt.tenant_id and o.academic_term_id = at.id");
    expect(text).toContain("join courses c on c.tenant_id = o.tenant_id and c.id = o.course_id");
    expect(text).toMatch(/where tt\.tenant_id = \$1/);
    expect(params).toEqual([3]);
    // read-only
    expect(text).not.toMatch(/\b(insert|update|delete)\b/i);
  });

  it("groups by timetable term: code → status, {} for a linked term without offerings, null when unlinked", async () => {
    const out = await loadTermOfferings(fakeDb(ROWS), 3);
    expect(out.get(7)).toEqual({ IN1: "confirmed", IN2: "planned", IN3: "cancelled" });
    expect(out.get(8)).toEqual({});
    expect(out.get(9)).toBeNull();
  });

  it("accepts a driver that returns the row array itself (pg-proxy) as well as { rows } (neon-http)", async () => {
    const db = { execute: vi.fn(async () => ROWS) };
    expect((await loadTermOfferings(db, 3)).get(7)).toEqual({ IN1: "confirmed", IN2: "planned", IN3: "cancelled" });
  });

  it("refuses a missing tenant id instead of reading every tenant", async () => {
    await expect(loadTermOfferings(fakeDb([]), undefined)).rejects.toThrow(/tenantId/);
  });
});

describe("withTermOfferings", () => {
  const terms = [{ id: 7 }, { id: 8 }, { id: 9 }, { id: 10 }];

  it("flag off: the very same array, no query (byte-identical response)", async () => {
    const db = fakeDb(ROWS);
    const out = await withTermOfferings(db, { id: 3, featureFlags: {} }, terms);
    expect(out).toBe(terms);
    expect(db.execute).not.toHaveBeenCalled();
  });

  it("flag on: every term gains `offerings` (null for a term the read never saw)", async () => {
    const db = fakeDb(ROWS);
    const out = await withTermOfferings(db, { id: 3, featureFlags: { archiveOfferings: true } }, terms);
    expect(out.map((t) => t.offerings)).toEqual([
      { IN1: "confirmed", IN2: "planned", IN3: "cancelled" },
      {},
      null,
      null,
    ]);
    expect(terms[0]).not.toHaveProperty("offerings");
  });

  it("flag on, read fails (tables missing): reports and returns the list without markers", async () => {
    const db = { execute: vi.fn().mockRejectedValue(new Error('relation "course_offerings" does not exist')) };
    const onError = vi.fn();
    const out = await withTermOfferings(db, { id: 3, featureFlags: { archiveOfferings: true } }, terms, onError);
    expect(out).toBe(terms);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("course_offerings") })
    );
  });

  it("a throwing reporter never breaks the term list", async () => {
    const db = { execute: vi.fn().mockRejectedValue(new Error("boom")) };
    const out = await withTermOfferings(db, { id: 3, featureFlags: { archiveOfferings: true } }, terms, () => {
      throw new Error("reporter down");
    });
    expect(out).toBe(terms);
  });
});
