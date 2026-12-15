import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

// Covers scripts/prune-studyguide-queries.mjs (06-spec §8). db.execute is
// mocked, so this proves the statement order and the dry-run guarantee only;
// the SQL itself is verified by running the dry run against a Neon branch.

import { pruneStudyguideQueries } from "./prune-studyguide-queries.mjs";

const dialect = new PgDialect();
const text = (q) => dialect.sqlToQuery(q).sql.replace(/\s+/g, " ").trim();

function makeDb({ eligible = 3, pruned = 3 } = {}) {
  const statements = [];
  return {
    statements,
    execute: async (q) => {
      const s = text(q);
      statements.push(s);
      if (s.includes("current_database()")) return { rows: [{ current_database: "neondb" }] };
      if (s.startsWith("with pruned")) return { rows: [{ n: pruned }] };
      return { rows: [{ n: eligible }] };
    },
  };
}

describe("pruneStudyguideQueries", () => {
  it("dry run: prints current_database() first, counts, and writes nothing", async () => {
    const db = makeDb({ eligible: 4 });
    const lines = [];
    const out = await pruneStudyguideQueries(db, { log: (l) => lines.push(l) });

    expect(out).toEqual({ live: false, eligible: 4, pruned: 0 });
    expect(db.statements[0]).toBe("select current_database()");
    expect(db.statements).toHaveLength(2);
    expect(db.statements.some((s) => /\bupdate\b/i.test(s))).toBe(false);
    expect(lines[0]).toMatch(/current_database\(\): neondb/);
    expect(lines.join("\n")).toMatch(/q_norm: 4/);
  });

  it("--live: one update statement, scoped to the type, the age and the key", async () => {
    const db = makeDb({ eligible: 2, pruned: 2 });
    const lines = [];
    const out = await pruneStudyguideQueries(db, { live: true, log: (l) => lines.push(l) });

    expect(out).toEqual({ live: true, eligible: 2, pruned: 2 });
    expect(db.statements[0]).toBe("select current_database()");
    const updates = db.statements.filter((s) => /\bupdate events\b/.test(s));
    expect(updates).toHaveLength(1);
    expect(updates[0]).toContain("set payload = payload - 'q_norm'");
    expect(updates[0]).toContain("type = 'studyguide_zero_results'");
    expect(updates[0]).toContain("created_at < now() - interval '90 days'");
    expect(updates[0]).toContain("payload ? 'q_norm'");
    expect(lines.at(-1)).toMatch(/rows updated \(q_norm removed\): 2/);
  });

  it("the count and the update select the same rows", async () => {
    const db = makeDb();
    await pruneStudyguideQueries(db, { live: true, log: () => {} });
    const where = (s) => s.slice(s.indexOf("where"), s.indexOf("q_norm'", s.indexOf("where")) + 7);
    expect(where(db.statements[1])).toBe(where(db.statements[2]));
  });
});
