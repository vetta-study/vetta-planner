// The archive's timetable link statements (archive spec §5.3, §6 A3), rendered
// with drizzle's real Postgres dialect. Their effect on real rows is rehearsed
// against a throwaway local Postgres (see the A3 report); here: shape,
// tenant scoping and the flag gate.

import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { archiveOfferingsOn, timetableLinkStatements, withArchiveLinks } from "./timetableLinks.js";

const dialect = new PgDialect();
const db = { execute: (q) => q };
const render = (q) => {
  const { sql, params } = dialect.sqlToQuery(q);
  return { text: sql.replace(/\s+/g, " ").trim(), params };
};

describe("archiveOfferingsOn", () => {
  it("is on only for an explicit true", () => {
    expect(archiveOfferingsOn({ featureFlags: { archiveOfferings: true } })).toBe(true);
    expect(archiveOfferingsOn({ featureFlags: { archiveOfferings: false } })).toBe(false);
    expect(archiveOfferingsOn({ featureFlags: { archiveOfferings: "true" } })).toBe(false);
    expect(archiveOfferingsOn({ featureFlags: {} })).toBe(false);
    expect(archiveOfferingsOn(null)).toBe(false);
  });
});

describe("withArchiveLinks", () => {
  const writes = ["w1", "w2"];
  it("flag off: returns the very same array (byte-identical writes)", () => {
    expect(withArchiveLinks(db, { id: 3, featureFlags: {} }, writes, { termId: 7 })).toBe(writes);
  });
  it("flag on: appends the nine link statements after the writes", () => {
    const out = withArchiveLinks(db, { id: 3, featureFlags: { archiveOfferings: true } }, writes, { termId: 7 });
    expect(out).toHaveLength(11);
    expect(out.slice(0, 2)).toEqual(writes);
  });
});

describe("timetableLinkStatements", () => {
  it("requires a tenant and a term selector", () => {
    expect(() => timetableLinkStatements(db, { termId: 7 })).toThrow(/tenantId/);
    expect(() => timetableLinkStatements(db, { tenantId: 3 })).toThrow(/termId or/);
  });

  it("every statement is scoped to the tenant on the table it writes", () => {
    const [academic, clearStale, termLink, offerings, sessions, exams, demote, drop] = timetableLinkStatements(db, {
      tenantId: 3,
      termId: 7,
    }).map(render);
    expect(academic.text).toMatch(/^insert into academic_terms .* where tt\.tenant_id = \$1 and tt\.id = \$2 /);
    expect(academic.text).toMatch(/where academic_terms\.tenant_id = \$\d+ and academic_terms\.starts_on is null/);
    expect(termLink.text).toMatch(/^update timetable_terms tt .* where tt\.tenant_id = \$1 and tt\.id = \$2 /);
    expect(offerings.text).toMatch(/^insert into course_offerings/);
    expect(offerings.text).toMatch(
      /where course_offerings\.tenant_id = \$\d+ and course_offerings\.status = 'planned'/
    );
    expect(clearStale.text).toMatch(
      /^update timetable_terms tt set academic_term_id = null where tt\.tenant_id = \$1 /
    );
    for (const s of [sessions, exams]) {
      expect(s.text).toContain("join timetable_terms tt on tt.id = x.term_id and tt.tenant_id = x.tenant_id");
      expect(s.text).toMatch(/where x\.tenant_id = \$\d+ and tt\.id = \$\d+ \)/);
      expect(s.text).toContain("o.tenant_id = x.tenant_id and o.course_id = c.id");
      expect(s.text).toContain("and x.offering_id is distinct from target.offering_id");
    }
    for (const s of [demote, drop]) expect(s.text).toMatch(/where o\.tenant_id = \$1 and/);
    for (const s of [academic, clearStale, termLink, offerings, sessions, exams, demote, drop]) {
      expect(s.params.filter((p) => p === 3).length).toBeGreaterThan(0);
    }
  });

  it("dates come only from a published or timetabled term, and only fill NULL dates", () => {
    const [academic] = timetableLinkStatements(db, { tenantId: 3, termId: 7 }).map(render);
    expect(academic.text).toContain(
      "case when (tt.status = 'published' or exists ( select 1 from timetable_sessions s"
    );
    expect(academic.text).toContain("on conflict (tenant_id, academic_year, slot) do update");
    expect(academic.text).toContain("academic_terms.starts_on is null and academic_terms.ends_on is null");
    // the label is written on create only
    expect(academic.text).not.toMatch(/set .*label/);
  });

  it("selects a term inserted in the same batch by (year, slot)", () => {
    const [academic] = timetableLinkStatements(db, { tenantId: 3, academicYear: 2027, catalogueSlot: 2 }).map(render);
    expect(academic.text).toContain("tt.academic_year = $2 and tt.catalogue_slot = $3");
    expect(academic.params.slice(0, 3)).toEqual([3, 2027, 2]);
  });

  it("a course save narrows offerings and row links to that course code", () => {
    const stmts = timetableLinkStatements(db, { tenantId: 3, termId: 7, courseCode: "IN2346" }).map(render);
    expect(stmts[3].text).toMatch(/from timetable_sessions x where x\.tenant_id = \$\d+ and x\.course_code = \$\d+/);
    expect(stmts[3].text).toMatch(/from timetable_exams x where x\.tenant_id = \$\d+ and x\.course_code = \$\d+/);
    for (const s of stmts.slice(3)) expect(s.params).toContain("IN2346");
    for (const s of stmts.slice(4, 6))
      expect(s.text).toMatch(/where x\.tenant_id = \$\d+ and x\.course_code = \$\d+ and tt\.id/);
    // terms are not narrowed by course
    for (const s of stmts.slice(0, 3)) expect(s.params).not.toContain("IN2346");
  });

  it("resolves a timetable row's code through course_code_aliases of the same tenant", () => {
    const [, , , offerings, sessions] = timetableLinkStatements(db, { tenantId: 3, termId: 7 }).map(render);
    expect(offerings.text).toMatch(
      /select a\.new_code from course_code_aliases a where a\.tenant_id = \$\d+ and a\.old_code = r\.course_code/
    );
    expect(sessions.text).toMatch(
      /select a\.new_code from course_code_aliases a where a\.tenant_id = \$\d+ and a\.old_code = x\.course_code/
    );
  });
});

// Review findings 1 + 2 (PR #215): a term whose (year, slot) changed must take
// its links along, and a timetable-made offering whose last row is gone must
// not stay `confirmed`.
describe("links follow the term's current (year, slot) (review finding 1)", () => {
  const byName = (stmts) => {
    const r = stmts.map(render);
    return {
      academic: r.find((s) => s.text.startsWith("insert into academic_terms")),
      clearStale: r.find((s) => s.text.startsWith("update timetable_terms tt set academic_term_id = null")),
      termLink: r.find((s) => s.text.startsWith("update timetable_terms tt set academic_term_id = at.id")),
      offerings: r.find((s) => s.text.startsWith("insert into course_offerings")),
      sessions: r.find((s) => /^with target as .* update timetable_sessions x/.test(s.text)),
      exams: r.find((s) => /^with target as .* update timetable_exams x/.test(s.text)),
    };
  };

  it("offerings and row links join the academic term by the term's (year, slot), never by its stored link", () => {
    const s = byName(timetableLinkStatements(db, { tenantId: 3, termId: 7 }));
    const current =
      "at.tenant_id = tt.tenant_id and at.academic_year = tt.academic_year and at.slot = tt.catalogue_slot";
    for (const st of [s.offerings, s.sessions, s.exams]) {
      expect(st.text).toContain(current);
      expect(st.text).not.toContain("tt.academic_term_id");
    }
  });

  it("a stale non-NULL term link elsewhere in the tenant is cleared first (the unique link index)", () => {
    const s = byName(timetableLinkStatements(db, { tenantId: 3, termId: 7 }));
    expect(s.clearStale.text).toMatch(/where tt\.tenant_id = \$1 and tt\.academic_term_id is not null/);
    expect(s.clearStale.text).toContain(
      "and not exists (select 1 from academic_terms at where at.id = tt.academic_term_id"
    );
    const order = timetableLinkStatements(db, { tenantId: 3, termId: 7 }).map((q) => render(q).text);
    expect(order.indexOf(s.clearStale.text)).toBeLessThan(order.indexOf(s.termLink.text));
  });

  it("a row link is overwritten, and set NULL when the row's (code, term) has no offering", () => {
    const s = byName(timetableLinkStatements(db, { tenantId: 3, termId: 7 }));
    for (const st of [s.sessions, s.exams]) {
      expect(st.text).toContain(
        "left join course_offerings o on o.tenant_id = x.tenant_id and o.course_id = c.id and o.academic_term_id = at.id"
      );
      expect(st.text).toMatch(
        /set offering_id = target\.offering_id from target where x\.id = target\.id and x\.tenant_id = \$\d+ and x\.offering_id is distinct from target\.offering_id$/
      );
      expect(st.text).not.toMatch(/offering_id is null/);
    }
  });

  it("allTerms (the 0062 --relink mode) covers every term of the tenant", () => {
    const stmts = timetableLinkStatements(db, { tenantId: 3, allTerms: true }).map(render);
    expect(stmts[0].text).toMatch(/where tt\.tenant_id = \$1 and true /);
    for (const st of stmts) expect(st.params).toContain(3);
  });
});

describe("timetable offerings are demoted when their rows are gone (review finding 2)", () => {
  const demoteOf = (target) =>
    timetableLinkStatements(db, { tenantId: 3, ...target })
      .map(render)
      .filter((s) => /^(update|delete from) course_offerings o/.test(s.text));

  it("after the row links: demote to planned/catalogue_pattern when the season pattern covers the slot, else delete", () => {
    const all = timetableLinkStatements(db, { tenantId: 3, termId: 7 }).map(render);
    const [, demote, drop] = demoteOf({ termId: 7 });
    expect(all.slice(-2).map((s) => s.text)).toEqual([demote.text, drop.text]);
    expect(demote.text).toMatch(
      /^update course_offerings o set status = 'planned', source = 'catalogue_pattern', confirmed_by = null, fetched_at = null, language = null, capacity = null, lecturers = '\[\]'::jsonb, updated_at = now\(\) from courses c, academic_terms at where o\.tenant_id = \$1 and o\.status = 'confirmed' and o\.source = 'timetable'/
    );
    expect(drop.text).toMatch(
      /^delete from course_offerings o using courses c, academic_terms at where o\.tenant_id = \$1 and o\.status = 'confirmed' and o\.source = 'timetable'/
    );
    for (const s of [demote, drop]) {
      // only when no session or exam of that (course, academic term) is left
      expect(s.text).toContain(
        "and not exists (select 1 from timetable_terms tt where tt.tenant_id = o.tenant_id and tt.academic_year = at.academic_year and tt.catalogue_slot = at.slot"
      );
      expect(s.text).toMatch(
        /exists \(select 1 from timetable_sessions x where x\.tenant_id = tt\.tenant_id and x\.term_id = tt\.id/
      );
      expect(s.text).toMatch(
        /exists \(select 1 from timetable_exams x where x\.tenant_id = tt\.tenant_id and x\.term_id = tt\.id/
      );
      // the pattern rule of backfill step 4: non-discontinued, slot in slotsOfPattern(quarters, S)
      expect(s.text).toContain("not c.discontinued");
      expect(s.text).toContain("((q::text)::numeric - 1) % (select");
      expect(s.text).toContain("rules_config #>> '{timetable,slotsPerYear}'");
    }
    expect(demote.text).toMatch(/and \(not c\.discontinued .*\) is true$/);
    expect(drop.text).toMatch(/and \(not c\.discontinued .*\) is not true$/);
  });

  it("a cancelled or non-timetable offering is never touched", () => {
    const [revert, ...rest] = demoteOf({ termId: 7 });
    expect(rest).toHaveLength(2);
    expect(revert.text).toContain(
      "o.status = 'confirmed' and o.source in ('manual','tumonline','studyguide') and o.confirmed_by = 'timetable'"
    );
    for (const s of rest) {
      expect(s.text).toContain("o.status = 'confirmed' and o.source = 'timetable'");
    }
  });

  it("a course save narrows the demotion to that course (codes through aliases); a term save covers the tenant", () => {
    const narrowed = demoteOf({ termId: 7, courseCode: "IN2346" });
    expect(narrowed).toHaveLength(3);
    for (const s of narrowed) {
      expect(s.params).toContain("IN2346");
      expect(s.text).toMatch(
        /and c\.code = coalesce\( \(select a\.new_code from course_code_aliases a where a\.tenant_id = \$\d+ and a\.old_code = \$\d+\)/
      );
    }
    for (const s of demoteOf({ termId: 7 })) expect(s.params).not.toContain("IN2346");
  });
});

// Review round 3 (PR #215), items C-F, H, I.
describe("round 3: provenance, scoping, config parsing, demotion shape, parts", () => {
  const stmtsOf = (target) => timetableLinkStatements(db, { tenantId: 3, ...target }).map(render);

  it("C: a planned manual/tumonline/studyguide offering keeps its source on promotion (only catalogue_pattern becomes timetable)", () => {
    const offerings = stmtsOf({ termId: 7 }).find((s) => s.text.startsWith("insert into course_offerings"));
    expect(offerings.text).toContain(
      "source = case when course_offerings.source = 'catalogue_pattern' then 'timetable' else course_offerings.source end"
    );
    expect(offerings.text).toContain(
      "fetched_at = case when course_offerings.source = 'catalogue_pattern' then now() else course_offerings.fetched_at end"
    );
    expect(offerings.text).not.toMatch(/do update set status = 'confirmed', source = 'timetable'/);
  });

  it("D: step 2 clears only the targeted terms' stale links and the stale links they would collide with", () => {
    const clear = stmtsOf({ termId: 7 }).find((s) =>
      s.text.startsWith("update timetable_terms tt set academic_term_id = null")
    );
    expect(clear.params).toContain(7);
    expect(clear.text).toMatch(
      /and \(\(tt\.id = \$\d+ and not exists \(select 1 from academic_terms at where at\.id = tt\.academic_term_id/
    );
    expect(clear.text).toMatch(
      /or tt\.academic_term_id in \(select at\.id from timetable_terms t2 join academic_terms at on at\.tenant_id = t2\.tenant_id and at\.academic_year = t2\.academic_year and at\.slot = t2\.catalogue_slot where t2\.tenant_id = \$\d+ and t2\.id = \$\d+ and t2\.id <> tt\.id\)\)/
    );
  });

  it("E: slotsPerYear is a JSON integer 1..12 only (strings and fractions are NULL, like slotsPerYearOf)", () => {
    const demote = stmtsOf({ termId: 7 }).at(-2);
    expect(demote.text).toContain("jsonb_typeof(t.rules_config #> '{timetable,slotsPerYear}') = 'number'");
    expect(demote.text).toContain(
      "(t.rules_config #>> '{timetable,slotsPerYear}')::numeric = trunc((t.rules_config #>> '{timetable,slotsPerYear}')::numeric)"
    );
    expect(demote.text).not.toContain("~ '^([1-9]|1[0-2])$'");
    // 2.0 is a JSON integer too: cast through numeric, never straight to int ("2.0"::int throws)
    expect(demote.text).toContain("then (t.rules_config #>> '{timetable,slotsPerYear}')::numeric::int end end");
    // quarters elements: integer JSON numbers >= 1 (2.0 counts, as Number.isInteger does)
    expect(demote.text).toContain("(q::text)::numeric = trunc((q::text)::numeric) and (q::text)::numeric >= 1");
  });

  it("F: demotion resets the offering to what 0061 step 4 creates (no language, capacity or lecturers)", () => {
    const demote = stmtsOf({ termId: 7 }).at(-2);
    expect(demote.text).toMatch(
      /^update course_offerings o set status = 'planned', source = 'catalogue_pattern', confirmed_by = null, fetched_at = null, language = null, capacity = null, lecturers = '\[\]'::jsonb, updated_at = now\(\)/
    );
  });

  it("H: the SQL fragment builders are exported for the migrations", async () => {
    const mod = await import("./timetableLinks.js");
    for (const name of ["liveCode", "currentAcademicTerm", "rowLinkTargets"]) expect(typeof mod[name]).toBe("function");
    const t = render(mod.rowLinkTargets("timetable_exams", 3)).text;
    expect(t).toMatch(/^timetable_exams x join timetable_terms tt on tt\.id = x\.term_id/);
    expect(t).toContain(
      "left join course_offerings o on o.tenant_id = x.tenant_id and o.course_id = c.id and o.academic_term_id = at.id"
    );
    expect(t).toMatch(/where x\.tenant_id = \$\d+$/);
  });

  it("I: part 'term' = steps 1-3, part 'course' = steps 4-8, default = all eight", () => {
    const all = stmtsOf({ termId: 7, courseCode: "MW1" }).map((s) => s.text);
    expect(stmtsOf({ termId: 7, part: "term" }).map((s) => s.text)).toEqual(
      stmtsOf({ termId: 7 })
        .slice(0, 3)
        .map((s) => s.text)
    );
    expect(stmtsOf({ termId: 7, courseCode: "MW1", part: "course" }).map((s) => s.text)).toEqual(all.slice(3));
    expect(() => timetableLinkStatements(db, { tenantId: 3, termId: 7, part: "x" })).toThrow(/part/);
  });
});

// Review round 4, item 1: the timetable's own confirmation of a planned
// manual/tumonline/studyguide offering is recorded (confirmed_by) and undone —
// status back to planned, source and fields kept — when its rows are gone.
describe("round 4: confirmed_by", () => {
  const stmtsOf = (target) => timetableLinkStatements(db, { tenantId: 3, ...target }).map(render);

  it("every timetable confirmation records confirmed_by = 'timetable' (insert and promotion)", () => {
    const offerings = stmtsOf({ termId: 7 }).find((s) => s.text.startsWith("insert into course_offerings"));
    expect(offerings.text).toMatch(
      /^insert into course_offerings \(tenant_id, course_id, academic_term_id, status, source, confirmed_by, fetched_at\) select distinct c\.tenant_id, c\.id, at\.id, 'confirmed', 'timetable', 'timetable', now\(\)/
    );
    expect(offerings.text).toMatch(/do update set status = 'confirmed', confirmed_by = 'timetable',/);
  });

  it("a timetable-confirmed manual/tumonline/studyguide row goes back to planned, source and fields kept, marker cleared", () => {
    const all = stmtsOf({ termId: 7 });
    expect(all).toHaveLength(9);
    const revert = all.find((s) =>
      /^update course_offerings o set status = 'planned', confirmed_by = null, updated_at = now\(\)/.test(s.text)
    );
    expect(revert).toBeDefined();
    expect(revert.text).toContain(
      "o.status = 'confirmed' and o.source in ('manual','tumonline','studyguide') and o.confirmed_by = 'timetable'"
    );
    expect(revert.text).not.toMatch(/language|capacity|lecturers|source =/);
    expect(revert.text).toContain("and not exists (select 1 from timetable_terms tt");
    // after the row links, with the other demotion statements
    expect(all.indexOf(revert)).toBeGreaterThan(5);
  });

  it("source='timetable' rows keep the demote/delete rule, and demotion clears the marker", () => {
    const all = stmtsOf({ termId: 7 });
    const demote = all.at(-2);
    expect(demote.text).toMatch(
      /set status = 'planned', source = 'catalogue_pattern', confirmed_by = null, fetched_at = null,/
    );
    expect(demote.text).toContain("o.status = 'confirmed' and o.source = 'timetable'");
    expect(all.at(-1).text).toMatch(
      /^delete from course_offerings o .* o\.status = 'confirmed' and o\.source = 'timetable'/
    );
  });

  it("parts: term = 3, course = 6", () => {
    expect(stmtsOf({ termId: 7, part: "term" })).toHaveLength(3);
    expect(stmtsOf({ termId: 7, part: "course" })).toHaveLength(6);
  });
});
