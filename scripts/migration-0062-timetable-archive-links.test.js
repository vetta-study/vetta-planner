// Migration 0062 (timetable archive links): DDL + backfill shape, the
// pre-checks that refuse before any write, the 0/0/0 post-check and the
// down-step's declaration guard. The database is a fake that renders drizzle
// SQL to text; the real up/up/down/up rehearsal (incl. the FK actions, a
// cross-tenant link refused, and SET NULL keeping tenant_id) ran against a
// throwaway local Postgres (see the A3 report).

import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  declaredLinkColumns,
  down,
  EXPECTED,
  parseRelinkArgs,
  relink,
  relinkStatements,
  up,
  upStatements,
} from "./migrations/0062-timetable-archive-links.js";

const dialect = new PgDialect();
const textOf = (q) => dialect.sqlToQuery(q).sql.replace(/\s+/g, " ").trim();

const FKS = [
  { conname: "timetable_exams_offering_fk", confdeltype: "n" },
  { conname: "timetable_sessions_offering_fk", confdeltype: "n" },
  { conname: "timetable_terms_academic_term_fk", confdeltype: "a" },
];

function makeDb({
  version = 160004,
  tables = true,
  orphans = [],
  unlinked = 0,
  stale = 0,
  slugMatches = true,
  applied = false,
  links = [],
} = {}) {
  const state = { log: [], applied };
  const respond = (text) => {
    if (text.includes("current_database")) return { rows: [{ current_database: "test" }] };
    if (text.includes("server_version_num")) return { rows: [{ num: version, version: `PostgreSQL ${version}` }] };
    if (text.includes("to_regclass('public.academic_terms')"))
      return { rows: [{ at: tables ? "academic_terms" : null, co: tables ? "course_offerings" : null }] };
    if (text.includes("group by t.slug, x.kind, x.course_code")) return { rows: orphans };
    if (text.startsWith("select id, slug from tenants"))
      return {
        rows: text.includes("where slug")
          ? slugMatches
            ? [{ id: 1, slug: "tum" }]
            : []
          : [
              { id: 1, slug: "tum" },
              { id: 2, slug: "tudelft" },
            ],
      };
    if (text.includes("terms_stale"))
      return {
        rows: [
          {
            slug: "tum",
            terms_unlinked: 0,
            sessions_unlinked: unlinked,
            exams_unlinked: 0,
            terms_stale: stale,
            sessions_stale: 0,
            exams_stale: 0,
          },
        ],
      };
    if (text.startsWith("select o.* from course_offerings o")) return { rows: [{ id: 9, status: "confirmed" }] };
    if (text.includes("terms_unlinked"))
      return { rows: [{ slug: "tum", terms_unlinked: 0, sessions_unlinked: unlinked, exams_unlinked: 0 }] };
    if (text.includes("from information_schema.columns"))
      return {
        rows: state.applied
          ? [
              { table_name: "timetable_exams", column_name: "offering_id" },
              { table_name: "timetable_sessions", column_name: "offering_id" },
              { table_name: "timetable_terms", column_name: "academic_term_id" },
            ]
          : [],
      };
    if (text.includes("pg_get_constraintdef")) return { rows: state.applied ? FKS : [] };
    if (text.includes("from pg_indexes"))
      return { rows: state.applied ? [{ indexname: "a" }, { indexname: "b" }, { indexname: "c" }] : [] };
    if (text.startsWith("select 'timetable_terms' as tbl")) return { rows: links };
    return { rows: [] };
  };
  return {
    state,
    execute: (q) => {
      const text = textOf(q);
      state.log.push(text);
      return Promise.resolve(respond(text));
    },
    batch: vi.fn(async (statements) => {
      const out = await Promise.all(statements);
      const texts = state.log.slice(-statements.length).join("\n");
      if (/add column if not exists/.test(texts)) state.applied = true;
      if (/drop column if exists academic_term_id/.test(texts)) state.applied = false;
      return out;
    }),
  };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("0062 up statements", () => {
  const stmts = upStatements({ execute: (q) => q }).map(textOf);

  it("lock_timeout first; nullable columns; idempotent constraint re-adds; the spec FK actions", () => {
    expect(stmts[0]).toBe("set local lock_timeout = '5s'");
    expect(stmts).toContain("alter table timetable_terms add column if not exists academic_term_id integer");
    expect(stmts).toContain("alter table timetable_sessions add column if not exists offering_id integer");
    expect(stmts).toContain("alter table timetable_exams add column if not exists offering_id integer");
    for (const c of [
      "timetable_terms_academic_term_fk",
      "timetable_sessions_offering_fk",
      "timetable_exams_offering_fk",
    ]) {
      const dropAt = stmts.findIndex((s) => s.includes(`drop constraint if exists ${c}`));
      const addAt = stmts.findIndex((s) => s.includes(`add constraint ${c}`));
      expect(dropAt).toBeGreaterThan(0);
      expect(addAt).toBe(dropAt + 1);
    }
    const termFk = stmts.find((s) => s.includes("add constraint timetable_terms_academic_term_fk"));
    expect(termFk).toContain("foreign key (academic_term_id, tenant_id) references academic_terms (id, tenant_id)");
    expect(termFk).not.toMatch(/on delete/);
    for (const t of ["sessions", "exams"]) {
      expect(stmts.find((s) => s.includes(`add constraint timetable_${t}_offering_fk`))).toContain(
        "foreign key (offering_id, tenant_id) references course_offerings (id, tenant_id) on delete set null (offering_id)"
      );
    }
    expect(stmts).toContain(
      "create unique index if not exists timetable_terms_academic_term_idx on timetable_terms (academic_term_id) where academic_term_id is not null"
    );
  });

  it("the link backfill writes only NULL links, joins per tenant, resolves codes through aliases", () => {
    const term = stmts.find((s) => s.startsWith("update timetable_terms tt set academic_term_id"));
    expect(term).toContain(
      "at.tenant_id = tt.tenant_id and at.academic_year = tt.academic_year and at.slot = tt.catalogue_slot"
    );
    expect(term).toContain("and tt.academic_term_id is null");
    for (const t of ["timetable_sessions", "timetable_exams"]) {
      const s = stmts.find((x) => x.startsWith(`update ${t} x set offering_id = o.id`));
      expect(s).toContain("tt.id = x.term_id and tt.tenant_id = x.tenant_id");
      expect(s).toContain("and c.tenant_id = x.tenant_id and c.code = coalesce(");
      expect(s).toContain("course_code_aliases a where a.tenant_id = x.tenant_id and a.old_code = x.course_code");
      expect(s).toContain(
        "o.tenant_id = x.tenant_id and o.course_id = c.id and o.academic_term_id = tt.academic_term_id"
      );
      expect(s).toContain("and x.offering_id is null");
    }
  });

  it("ends with an in-transaction guard that rolls back any unlinked row", () => {
    expect(stmts.at(-1)).toMatch(
      /^do \$\$ begin if exists \(select 1 from timetable_terms where academic_term_id is null\)/
    );
    expect(stmts.at(-1)).toContain("raise exception");
  });
});

describe("0062 up", () => {
  it("refuses before any write on Postgres < 15", async () => {
    const db = makeDb({ version: 140010 });
    await expect(up(db)).rejects.toThrow(/needs Postgres >= 15/);
    expect(db.batch).not.toHaveBeenCalled();
    expect(db.state.log[0]).toContain("current_database");
  });

  it("refuses before 0060/0061", async () => {
    const db = makeDb({ tables: false });
    await expect(up(db)).rejects.toThrow(/run 0060 and 0061 first/);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("refuses while orphans (or unbacked terms/pairs) exist, listing them", async () => {
    const db = makeDb({ orphans: [{ slug: "tum", kind: "session", course_code: "GONE1", rows: 2 }] });
    await expect(up(db)).rejects.toThrow(/1 orphan code\(s\)/);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("applies in one batch and passes the 0/0/0 post-check; a second run is the same no-op batch", async () => {
    const db = makeDb();
    await up(db);
    await up(db);
    expect(db.batch).toHaveBeenCalledTimes(2);
  });

  it("fails the post-check when a tenant is not 0/0/0", async () => {
    const db = makeDb({ unlinked: 1 });
    await expect(up(db)).rejects.toThrow(/expected 0\/0\/0/);
  });

  it("expects three columns, three FKs and three indexes", () => {
    expect(EXPECTED).toEqual({ columns: 3, fks: 3, indexes: 3 });
  });
});

describe("0062 down", () => {
  it("declaredLinkColumns reads only the timetable table blocks — and the real db/schema.js declares none", () => {
    const schema = readFileSync("db/schema.js", "utf8");
    expect(declaredLinkColumns(schema)).toEqual([]);
    const declared = `
      export const timetableTerms = pgTable("timetable_terms", { academicTermId: integer("academic_term_id") });
      export const timetableSessions = pgTable("timetable_sessions", { id: serial("id") });
      export const timetableExams = pgTable("timetable_exams", { offeringId: integer("offering_id") });
      export const courseOfferings = pgTable("course_offerings", { academicTermId: integer("academic_term_id") });`;
    expect(declaredLinkColumns(declared)).toEqual(["timetable_terms.academic_term_id", "timetable_exams.offering_id"]);
    // a column of the same name on another table does not count
    expect(
      declaredLinkColumns(
        'pgTable("timetable_terms", {}); pgTable("course_offerings", { a: integer("academic_term_id") })'
      )
    ).toEqual([]);
  });

  it("refuses while declared, before touching anything", async () => {
    const db = makeDb({ applied: true });
    await expect(
      down(db, { schemaSource: 'pgTable("timetable_sessions", { offeringId: integer("offering_id") })' })
    ).rejects.toThrow(/still declares timetable_sessions\.offering_id/);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("dumps every non-NULL link, then drops the three columns", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0062-"));
    const db = makeDb({ applied: true, links: [{ tbl: "timetable_sessions", id: 4, link: 9 }] });
    await down(db, { schemaSource: "", backupDir: dir });
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(dir, files[0]), "utf8")).links).toEqual([
      { tbl: "timetable_sessions", id: 4, link: 9 },
    ]);
    expect(db.state.log.filter((t) => t.includes("drop column if exists"))).toEqual([
      "alter table timetable_exams drop column if exists offering_id",
      "alter table timetable_sessions drop column if exists offering_id",
      "alter table timetable_terms drop column if exists academic_term_id",
    ]);
    expect(db.state.applied).toBe(false);
  });

  it("is a no-op without the columns (no backup)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0062-"));
    await expect(down(makeDb(), { schemaSource: "", backupDir: dir })).resolves.toBeUndefined();
    expect(readdirSync(dir)).toHaveLength(0);
  });
});

// Review finding 1 (PR #215): a term whose (year, slot) changed while the flag
// was off keeps a stale link; --relink recomputes every link of a tenant and
// is the mandatory last step before archiveOfferings is flipped on.
describe("0062 --relink", () => {
  it("per tenant: lock_timeout, the writers' link statements over every term, then an in-transaction guard", () => {
    const stmts = relinkStatements({ execute: (q) => q }, 4).map(textOf);
    expect(stmts[0]).toBe("set local lock_timeout = '5s'");
    expect(stmts[1]).toMatch(/^insert into academic_terms .* where tt\.tenant_id = \$1 and true /);
    expect(stmts.some((s) => s.startsWith("update timetable_terms tt set academic_term_id = null"))).toBe(true);
    expect(
      stmts.some((s) => /^with target as .* update timetable_sessions x set offering_id = target\.offering_id/.test(s))
    ).toBe(true);
    expect(stmts.at(-1)).toMatch(
      /^do \$\$ begin if exists \(select 1 from timetable_terms tt where tt\.tenant_id = 4 /
    );
    expect(stmts.at(-1)).toContain("raise exception");
    expect(() => relinkStatements({ execute: (q) => q }, "4; drop table x")).toThrow(/tenantId/);
  });

  it("refuses before any write when the link columns do not exist", async () => {
    const db = makeDb({ applied: false });
    await expect(relink(db, { backupDir: mkdtempSync(join(tmpdir(), "mig0062-")) })).rejects.toThrow(
      /run the 0062 up first/
    );
    expect(db.state.log[0]).toContain("current_database");
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("refuses while orphans exist, and for an unknown --tenant", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0062-"));
    const db = makeDb({ applied: true, orphans: [{ slug: "tum", kind: "session", course_code: "GONE1", rows: 2 }] });
    await expect(relink(db, { backupDir: dir })).rejects.toThrow(/1 orphan code\(s\)/);
    expect(db.batch).not.toHaveBeenCalled();
    await expect(
      relink(makeDb({ applied: true, slugMatches: false }), { slug: "nope", backupDir: dir })
    ).rejects.toThrow(/no tenant "nope"/);
  });

  it("dumps the links and timetable offerings first, one batch per tenant, post-check must be all 0", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0062-"));
    const db = makeDb({ applied: true, links: [{ tbl: "timetable_terms", id: 1, link: 3 }] });
    await relink(db, { backupDir: dir });
    expect(db.batch).toHaveBeenCalledTimes(2);
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/-0062-relink\.json$/);
    const dump = JSON.parse(readFileSync(join(dir, files[0]), "utf8"));
    expect(dump.links).toEqual([{ tbl: "timetable_terms", id: 1, link: 3 }]);
    expect(dump.offerings).toEqual([{ id: 9, status: "confirmed" }]);
    await relink(makeDb({ applied: true }), { slug: "tum", backupDir: dir });
  });

  it("fails loudly when a link is still stale or unlinked afterwards", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0062-"));
    await expect(relink(makeDb({ applied: true, stale: 1 }), { backupDir: dir })).rejects.toThrow(
      /relink validation FAILED/
    );
  });
});

// Review round 3 (PR #215), items G and H.
describe("0062 --relink round 3", () => {
  it("G: --tenant without a value refuses (never 'all tenants'); no --tenant = all", () => {
    expect(parseRelinkArgs(["node", "x", "--relink"])).toEqual({ slug: null });
    expect(parseRelinkArgs(["node", "x", "--relink", "--tenant", "tum"])).toEqual({ slug: "tum" });
    for (const argv of [
      ["node", "x", "--relink", "--tenant"],
      ["node", "x", "--relink", "--tenant", "--down"],
      ["node", "x", "--relink", "--tenant", ""],
    ]) {
      expect(parseRelinkArgs(argv)).toMatchObject({
        exitCode: 2,
        error: expect.stringMatching(/--tenant needs a slug/),
      });
    }
  });

  it("G: the relink offering dump is select o.* (every column, for a hand restore)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0062-"));
    const db = makeDb({ applied: true });
    await relink(db, { backupDir: dir });
    expect(db.state.log.some((t) => t.startsWith("select o.* from course_offerings o where o.tenant_id in ("))).toBe(
      true
    );
  });

  it("H: the guard and the migrations use timetableLinks.js's fragment builders, not their own copies", () => {
    for (const f of [
      "scripts/migrations/0062-timetable-archive-links.js",
      "scripts/migrations/0061-archive-offerings-backfill.js",
    ]) {
      const src = readFileSync(f, "utf8");
      expect(src).not.toMatch(/const liveCode =/);
      expect(src).not.toMatch(/function rowTargets\(/);
    }
    const guard = textOf(relinkStatements({ execute: (q) => q }, 4).at(-1));
    expect(guard).toContain(
      "timetable_sessions x join timetable_terms tt on tt.id = x.term_id and tt.tenant_id = x.tenant_id left join academic_terms at on at.tenant_id = tt.tenant_id and at.academic_year = tt.academic_year and at.slot = tt.catalogue_slot"
    );
    expect(guard).toContain("left join academic_terms at on at.tenant_id = tt.tenant_id");
    expect(guard).toMatch(/tt\.academic_term_id is distinct from at\.id/);
  });
});

// Review round 4, item 2: --tenant=<slug> works, and any other argument refuses
// (a typo must never widen a relink to every tenant).
describe("0062 parseRelinkArgs round 4", () => {
  const argv = (...a) => ["node", "0062.js", "--relink", ...a];
  it("accepts --tenant=<slug> like --tenant <slug>", () => {
    expect(parseRelinkArgs(argv("--tenant=tum"))).toEqual({ slug: "tum" });
    expect(parseRelinkArgs(argv("--tenant", "tum"))).toEqual({ slug: "tum" });
  });
  it.each([
    [["--tenat", "tum"]],
    [["tum"]],
    [["--tenant=tum", "--live"]],
    [["--tenant="]],
    [["--tenant=tum", "--tenant", "tudelft"]],
    [["--down"]],
  ])("refuses %j with exit 2", (extra) => {
    expect(parseRelinkArgs(argv(...extra))).toMatchObject({ exitCode: 2 });
  });
});
