import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { formatStatusLine, getStudyguideStatus } from "./status.js";

// db.execute is mocked (AGENTS.md: 7c4b260 shipped a live 500 behind a green
// mocked suite), so this proves the tenant scoping and the formatting only.
// The SQL itself needs a read against a Neon branch:
//   node scripts/studyguide-status.mjs tudelft-ide

const dialect = new PgDialect();
const TENANT = { id: 42, slug: "tudelft-ide", featureFlags: { studyguide: true } };

function makeDb({ coverage = {}, lastImport = null, terms = [] } = {}) {
  const queries = [];
  return {
    queries,
    execute: async (q) => {
      const { sql, params } = dialect.sqlToQuery(q);
      const text = sql.replace(/\s+/g, " ").trim();
      queries.push({ text, params });
      if (text.includes("from courses c")) return { rows: [coverage] };
      if (text.includes("last_import")) return { rows: [{ last_import: lastImport }] };
      return { rows: terms };
    },
  };
}

describe("getStudyguideStatus", () => {
  it("computes flag, coverage, last import and the top terms", async () => {
    const db = makeDb({
      coverage: { total: 100, with_desc: 81, with_lecturers: 76 },
      lastImport: "2026-09-29",
      terms: [
        { term: "ux research", count: 4 },
        { term: "robot", count: "3" },
      ],
    });
    expect(await getStudyguideStatus(db, TENANT)).toEqual({
      slug: "tudelft-ide",
      flag: "on",
      descriptionsPct: 81,
      lecturersPct: 76,
      lastImport: "2026-09-29",
      zeroResultTop5: [
        { term: "ux research", count: 4 },
        { term: "robot", count: 3 },
      ],
    });
  });

  it("redacts an email address in a stored term before showing it to the admin", async () => {
    const db = makeDb({ coverage: { total: 1, with_desc: 1 }, terms: [{ term: "a.b@x.nl robots", count: 2 }] });
    const [top] = (await getStudyguideStatus(db, TENANT)).zeroResultTop5;
    expect(top.term).not.toMatch(/@/);
    expect(top.count).toBe(2);
  });

  it("rounds coverage down, so 100% means every course", async () => {
    const db = makeDb({ coverage: { total: 3, with_desc: 2, with_lecturers: 0 } });
    const status = await getStudyguideStatus(db, TENANT);
    expect(status.descriptionsPct).toBe(66);
    expect(status.lecturersPct).toBe(0);
    const almost = await getStudyguideStatus(makeDb({ coverage: { total: 1000, with_desc: 999 } }), TENANT);
    expect(almost.descriptionsPct).toBe(99);
  });

  it("reports an empty tenant as n/a, never import, no terms; flag off unless exactly true", async () => {
    const status = await getStudyguideStatus(makeDb({ coverage: { total: 0, with_desc: 0, with_lecturers: 0 } }), {
      id: 9,
      slug: "tum",
      featureFlags: { studyguide: "true" },
    });
    expect(status).toEqual({
      slug: "tum",
      flag: "off",
      descriptionsPct: null,
      lecturersPct: null,
      lastImport: null,
      zeroResultTop5: [],
    });
    const noFlags = await getStudyguideStatus(makeDb(), { id: 9, slug: "tum" });
    expect(noFlags.flag).toBe("off");
    expect(noFlags.descriptionsPct).toBeNull();
  });

  it("scopes every query, and every table in it, by the tenant id", async () => {
    const db = makeDb();
    await getStudyguideStatus(db, TENANT);
    expect(db.queries).toHaveLength(3);
    for (const { text, params } of db.queries) {
      const tables = text.match(/\b(?:from|join) (?:courses|course_details|events)\b/g) ?? [];
      const scoped = [...text.matchAll(/\btenant_id = \$(\d+)/g)].filter((m) => params[Number(m[1]) - 1] === 42);
      expect(tables.length).toBeGreaterThan(0);
      expect(scoped.length).toBe(tables.length);
    }
  });

  it("joins details on course AND tenant, and filters the right event types and window", async () => {
    const db = makeDb();
    await getStudyguideStatus(db, TENANT);
    const [coverage, imported, zero] = db.queries.map((q) => q.text);
    expect(coverage).toMatch(/left join course_details d on d\.course_id = c\.id and d\.tenant_id = \$\d/);
    expect(coverage).toContain("c.discontinued = false");
    expect(imported).toContain("type = 'courses_imported'");
    expect(zero).toContain("type = 'studyguide_zero_results'");
    expect(zero).toContain("created_at > now() - interval '30 days'");
  });

  it("refuses to run without a tenant id rather than issue an unscoped query", async () => {
    const db = makeDb();
    await expect(getStudyguideStatus(db, { slug: "x" })).rejects.toThrow(/tenant\.id/);
    await expect(getStudyguideStatus(db, null)).rejects.toThrow(/tenant\.id/);
    expect(db.queries).toHaveLength(0);
  });
});

describe("formatStatusLine", () => {
  it("prints the §11.1 line", () => {
    expect(
      formatStatusLine({
        slug: "tudelft-ide",
        flag: "on",
        descriptionsPct: 81,
        lecturersPct: 76,
        lastImport: "2026-09-29",
        zeroResultTop5: [
          { term: "ux research", count: 4 },
          { term: "robot", count: 3 },
        ],
      })
    ).toBe(
      'tudelft-ide · flag on · descriptions 81% · lecturers 76% · last import 2026-09-29 · zero-result top5: "ux research"(4) "robot"(3)'
    );
  });

  it("prints zeros as 0%, and empty values as n/a / never / none", () => {
    expect(
      formatStatusLine({
        slug: "tum",
        flag: "off",
        descriptionsPct: 0,
        lecturersPct: null,
        lastImport: null,
        zeroResultTop5: [],
      })
    ).toBe("tum · flag off · descriptions 0% · lecturers n/a · last import never · zero-result top5: none");
  });

  it("escapes a term so it cannot break the line", () => {
    const line = formatStatusLine({
      slug: "tum",
      flag: "on",
      descriptionsPct: 1,
      lecturersPct: 1,
      lastImport: null,
      zeroResultTop5: [{ term: 'say "hi"\nthere', count: 2 }],
    });
    expect(line).toContain('"say \\"hi\\"\\nthere"(2)');
    expect(line).not.toContain("\n");
  });
});
