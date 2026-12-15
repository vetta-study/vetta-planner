// Timetable archive links — the four writers' shared helper
// (docs/plans/2026-10-04-course-archive-spec.md §5.3 "Timetable archive links",
// §6 A3; plan §6.1a "Timetable-link ownership").
//
// Behind featureFlags.archiveOfferings (absent = off). Off: the writers send
// exactly what they sent before and new timetable rows keep NULL links (the
// per-tenant coverage check, timetable-next T5, shows them), while existing
// links go stale when a term's year/slot changes; 0062 --relink makes every
// link true again. On: every writer of timetable rows
// appends these statements to its own db.batch, AFTER its row writes, so a
// link is never missing once the batch commits.
//
// ORDER: flip archiveOfferings only after migrations 0060, 0061 and 0062 are on
// that database (plan §3 ordering 6), and run
// `node scripts/migrations/0062-timetable-archive-links.js --relink --tenant <slug>`
// RIGHT BEFORE the flip (mandatory): while the flag is off nothing keeps the
// links true, so a term whose year/slot changed meanwhile still points at its
// old academic term; --relink recomputes every link of the tenant with these
// same statements (`allTerms`). The link columns
// (timetable_terms.academic_term_id, timetable_{sessions,exams}.offering_id)
// are deliberately NOT declared in db/schema.js ("migrate first, declare
// second"), which is why every statement here is raw SQL: a drizzle INSERT
// names every declared column, so declaring them early would break every
// timetable write before 0062 ran.
//
// TENANT SCOPING: every statement filters tenant_id = $tenantId on the table
// it writes and joins only rows of the same tenant; the composite
// (x_id, tenant_id) FKs from 0060/0062 make a cross-tenant link
// unrepresentable anyway.

import { sql } from "drizzle-orm";

/** True when the tenant row has the archive's timetable link writers on. */
export function archiveOfferingsOn(tenant) {
  return tenant?.featureFlags?.archiveOfferings === true;
}

// The timetable term(s) a call is about, as a filter on alias `alias`
// (default `tt`): by id, or by (academic_year, catalogue_slot) — unique per
// tenant — for a term whose id is not known yet because it is inserted by the
// same batch; `allTerms` is every term of the tenant (migration 0062 --relink).
function termFilter({ termId, academicYear, catalogueSlot, allTerms }, alias = "tt") {
  const a = sql.raw(alias);
  if (allTerms === true) return sql`true`;
  if (Number.isInteger(termId)) return sql`${a}.id = ${termId}`;
  if (Number.isInteger(academicYear) && Number.isInteger(catalogueSlot)) {
    return sql`${a}.academic_year = ${academicYear} and ${a}.catalogue_slot = ${catalogueSlot}`;
  }
  throw new Error("timetableLinkStatements: termId or (academicYear, catalogueSlot) required");
}

// ── SQL fragment builders, shared with migrations 0061/0062 ─────────────────
// `tenantExpr` is a value (bound as a parameter) or a sql fragment (a column
// such as x.tenant_id, or a validated literal inside a DO block).

/** The live code a timetable row's stored code stands for (rows keep the code
 * they were written with; a rename through course_code_aliases must resolve). */
export const liveCode = (tenantExpr, codeExpr) => sql`coalesce(
  (select a.new_code from course_code_aliases a where a.tenant_id = ${tenantExpr} and a.old_code = ${codeExpr}),
  ${codeExpr})`;

/** Join condition: the academic term (alias `at`) a timetable term (alias
 * `tt`, or `alias`) stands for — always its CURRENT (academic_year,
 * catalogue_slot), never its stored academic_term_id, which a year/slot change
 * makes stale. */
export const currentAcademicTerm = (alias = "tt") => {
  const t = sql.raw(alias);
  return sql`at.tenant_id = ${t}.tenant_id and at.academic_year = ${t}.academic_year and at.slot = ${t}.catalogue_slot`;
};

/** `<table> x … where x.tenant_id = <tenant>`: every timetable row of the
 * tenant with its term `tt`, current academic term `at`, live course `c` and
 * the offering `o` it should link to (NULL columns when there is none). */
export function rowLinkTargets(table, tenantExpr) {
  return sql`${sql.raw(table)} x
      join timetable_terms tt on tt.id = x.term_id and tt.tenant_id = x.tenant_id
      left join academic_terms at on ${currentAcademicTerm()}
      left join courses c on c.tenant_id = x.tenant_id and c.code = ${liveCode(tenantExpr, sql`x.course_code`)}
      left join course_offerings o on o.tenant_id = x.tenant_id and o.course_id = c.id and o.academic_term_id = at.id
      where x.tenant_id = ${tenantExpr}`;
}

// Every row of `table` in the targeted term(s) gets the offering of its
// (live code, current academic term) — or NULL when there is none, so a link
// left by an earlier (year, slot) never survives.
function linkRows(table, tenantId, filter, codeFilter) {
  const t = sql.raw(table);
  return sql`
    with target as (
      select x.id, o.id as offering_id
      from ${rowLinkTargets(table, tenantId)}${codeFilter} and ${filter}
    )
    update ${t} x set offering_id = target.offering_id
    from target
    where x.id = target.id and x.tenant_id = ${tenantId} and x.offering_id is distinct from target.offering_id`;
}

// A JSON value that is an integer number (2 and 2.0, as Number.isInteger
// reads them; never a string): the CASE guards the casts.
const jsonInteger = (textExpr, typeExpr) =>
  sql`(${typeExpr} = 'number' and (${textExpr})::numeric = trunc((${textExpr})::numeric))`;

// The tenant's slots per academic year — exactly slotsPerYearOf()
// (scripts/lib/academicTerms.mjs, used by 0061): a JSON integer 1..12, else
// NULL. Read in SQL so every caller (API, import script, 0062 --relink) uses
// the stored config.
const slotsPerYear = (tenantId) => {
  const text = sql`t.rules_config #>> '{timetable,slotsPerYear}'`;
  const type = sql`jsonb_typeof(t.rules_config #> '{timetable,slotsPerYear}')`;
  return sql`(select case when ${type} = 'number' then case
      when ${jsonInteger(text, type)} and (${text})::numeric between 1 and 12 then (${text})::numeric::int end end
    from tenants t where t.id = ${tenantId})`;
};

// Backfill step 4's rule (0061, src/lib/timetable/offeringSlots.js): a
// non-discontinued course whose season pattern covers the academic term's
// slot — slot of q = ((q - 1) mod S) + 1, integer q >= 1 only. NULL S = no
// pattern (0061 gives such a tenant no planned offerings).
const inSeasonPattern = (tenantId) => sql`(not c.discontinued and case when jsonb_typeof(c.quarters) = 'array'
    then exists (select 1 from jsonb_array_elements(c.quarters) q
      where case when jsonb_typeof(q) = 'number'
        then (q::text)::numeric = trunc((q::text)::numeric) and (q::text)::numeric >= 1
          and ((q::text)::numeric - 1) % ${slotsPerYear(tenantId)} + 1 = at.slot
        else false end)
    else false end)`;

// The demotion of finding 2 (offerings alias `o`, courses `c`, academic terms
// `at`): a `confirmed` offering of source `timetable` whose (course, academic
// term) has no timetable session or exam left.
function orphanedTimetableOfferings(tenantId, courseCode, sourceFilter = sql`o.source = 'timetable'`) {
  const courseScope = courseCode == null ? sql`` : sql` and c.code = ${liveCode(tenantId, sql`${courseCode}`)}`;
  // A row stands for course c when its stored code is c's code or an old code
  // aliased to it — liveCode() read backwards, so the lookup can use the
  // (tenant_id, term_id, course_code) index (a live code is never itself an
  // alias: renames and imports delete such aliases).
  const rowsOf = (table) => sql`exists (select 1 from ${sql.raw(table)} x
      where x.tenant_id = tt.tenant_id and x.term_id = tt.id
        and x.course_code in (select c.code union all
          select a.old_code from course_code_aliases a where a.tenant_id = ${tenantId} and a.new_code = c.code))`;
  return sql`o.tenant_id = ${tenantId} and o.status = 'confirmed' and ${sourceFilter}
      and c.id = o.course_id and c.tenant_id = o.tenant_id${courseScope}
      and at.id = o.academic_term_id and at.tenant_id = o.tenant_id
      and not exists (select 1 from timetable_terms tt
        where tt.tenant_id = o.tenant_id and tt.academic_year = at.academic_year and tt.catalogue_slot = at.slot
          and (${rowsOf("timetable_sessions")} or ${rowsOf("timetable_exams")}))`;
}

/**
 * Statements that make the archive links of one timetable term — or of one
 * course in it (`courseCode`), or of every term (`allTerms`, 0062 --relink) —
 * true after a write. All idempotent; run them after the row writes, inside
 * the same db.batch.
 *
 *   1. find-or-create the academic term on (tenant, academic_year,
 *      catalogue_slot): label on create only; dates filled only while both are
 *      NULL, and only from a term that is published or has >= 1 session (a
 *      draft made for its label carries invented NOT NULL dates — D5);
 *   2. clear the stale links step 3 needs out of the way, and only those: a
 *      targeted term's own stale link, and a stale link of ANOTHER term that
 *      holds the academic term a targeted term is about to take (only a term
 *      moved while the flag was off can; it is left NULL — honest, shown by
 *      the coverage check, fixed by 0062 --relink — instead of tripping the
 *      one-timetable-per-academic-term index);
 *   3. timetable_terms.academic_term_id = the academic term of the term's
 *      CURRENT (year, slot), overwriting a stale link;
 *   4. find-or-create a `confirmed` offering (source `timetable`) for every
 *      course with sessions or exams in the term (codes resolved through
 *      course_code_aliases), in the academic term of its current (year, slot);
 *      an existing `planned` one is promoted to `confirmed` — and only a
 *      `catalogue_pattern` one becomes source `timetable`: a planned
 *      `manual`/`tumonline`/`studyguide` row keeps its source, fetched_at and
 *      fields (provenance). Every confirmation made here sets
 *      confirmed_by = 'timetable' (migration 0060), so step 6 can undo exactly
 *      it. A `cancelled` one is left as the admin set it;
 *   5. offering_id on the term's sessions and exams, recomputed from (live
 *      code, current academic term): moved when the term moved, NULL when no
 *      offering matches;
 *   6-8. a `confirmed` offering whose (course, academic term) has no session
 *      or exam left (rows deleted, or the term moved away):
 *      6. a `manual`/`tumonline`/`studyguide` one the timetable confirmed
 *         (confirmed_by = 'timetable') goes back to `planned`, its source and
 *         its own language/capacity/lecturers untouched, the marker cleared;
 *      7. a `timetable` one goes back to what backfill step 4 gives it without
 *         the timetable: `planned`, source `catalogue_pattern`, no
 *         confirmed_by/fetched_at/language/capacity/lecturers, when the course
 *         is not discontinued and its season pattern covers the slot (archive
 *         spec §5.3 steps 3-4, "confirmed wins" — so without the timetable,
 *         the pattern does);
 *      8. otherwise a `timetable` one is deleted — only the timetable ever made
 *         it, and nothing references it (no row is linked to it after step 5).
 *      `cancelled` and `planned` offerings, and a manual/tumonline/studyguide
 *      one confirmed by anything but the timetable, are never touched. A
 *      course save narrows 6-8 to that course; a term save covers the tenant
 *      (a moved term leaves offerings behind in its old slot).
 *
 * `part`: "term" = steps 1-3 only, "course" = steps 4-8 only (a bulk writer
 * runs the term part once per term and the course part per course batch);
 * default both.
 *
 * @param {object} db drizzle db (only `execute` is used)
 * @param {{ tenantId: number, termId?: number, academicYear?: number,
 *           catalogueSlot?: number, courseCode?: string, allTerms?: boolean,
 *           part?: "term" | "course" }} target
 */
export function timetableLinkStatements(
  db,
  { tenantId, termId, academicYear, catalogueSlot, courseCode, allTerms, part } = {}
) {
  if (!Number.isInteger(tenantId)) throw new Error("timetableLinkStatements: tenantId required");
  if (part !== undefined && part !== "term" && part !== "course") {
    throw new Error(`timetableLinkStatements: bad part ${part}`);
  }
  const selector = { termId, academicYear, catalogueSlot, allTerms };
  const filter = termFilter(selector);
  const codeFilter = courseCode == null ? sql`` : sql` and x.course_code = ${courseCode}`;
  const datesKnown = sql`(tt.status = 'published' or exists (
      select 1 from timetable_sessions s where s.tenant_id = tt.tenant_id and s.term_id = tt.id))`;
  const orphaned = orphanedTimetableOfferings(tenantId, courseCode);
  const orphanedConfirmation = orphanedTimetableOfferings(
    tenantId,
    courseCode,
    sql`o.source in ('manual','tumonline','studyguide') and o.confirmed_by = 'timetable'`
  );
  const termPart = [
    db.execute(sql`
      insert into academic_terms (tenant_id, academic_year, slot, label, starts_on, ends_on)
      select tt.tenant_id, tt.academic_year, tt.catalogue_slot, tt.label,
             case when ${datesKnown} then tt.lecture_start end,
             case when ${datesKnown} then tt.lecture_end end
      from timetable_terms tt
      where tt.tenant_id = ${tenantId} and ${filter}
      on conflict (tenant_id, academic_year, slot) do update
        set starts_on = excluded.starts_on, ends_on = excluded.ends_on, updated_at = now()
        where academic_terms.tenant_id = ${tenantId}
          and academic_terms.starts_on is null and academic_terms.ends_on is null
          and excluded.starts_on is not null`),
    db.execute(sql`
      update timetable_terms tt set academic_term_id = null
      where tt.tenant_id = ${tenantId} and tt.academic_term_id is not null
        and ((${filter} and not exists (select 1 from academic_terms at where at.id = tt.academic_term_id and ${currentAcademicTerm()}))
          or tt.academic_term_id in (select at.id from timetable_terms t2 join academic_terms at on ${currentAcademicTerm("t2")}
            where t2.tenant_id = ${tenantId} and ${termFilter(selector, "t2")} and t2.id <> tt.id))`),
    db.execute(sql`
      update timetable_terms tt set academic_term_id = at.id
      from academic_terms at
      where tt.tenant_id = ${tenantId} and ${filter}
        and ${currentAcademicTerm()}
        and tt.academic_term_id is distinct from at.id`),
  ];
  const coursePart = [
    db.execute(sql`
      insert into course_offerings (tenant_id, course_id, academic_term_id, status, source, confirmed_by, fetched_at)
      select distinct c.tenant_id, c.id, at.id, 'confirmed', 'timetable', 'timetable', now()
      from (
        select x.term_id, x.course_code from timetable_sessions x where x.tenant_id = ${tenantId}${codeFilter}
        union
        select x.term_id, x.course_code from timetable_exams x where x.tenant_id = ${tenantId}${codeFilter}
      ) r
      join timetable_terms tt on tt.id = r.term_id and tt.tenant_id = ${tenantId}
      join academic_terms at on ${currentAcademicTerm()}
      join courses c on c.tenant_id = ${tenantId} and c.code = ${liveCode(tenantId, sql`r.course_code`)}
      where ${filter}
      on conflict (course_id, academic_term_id) do update
        set status = 'confirmed', confirmed_by = 'timetable',
            source = case when course_offerings.source = 'catalogue_pattern' then 'timetable' else course_offerings.source end,
            fetched_at = case when course_offerings.source = 'catalogue_pattern' then now() else course_offerings.fetched_at end,
            updated_at = now()
        where course_offerings.tenant_id = ${tenantId} and course_offerings.status = 'planned'`),
    db.execute(linkRows("timetable_sessions", tenantId, filter, codeFilter)),
    db.execute(linkRows("timetable_exams", tenantId, filter, codeFilter)),
    db.execute(sql`
      update course_offerings o set status = 'planned', confirmed_by = null, updated_at = now()
      from courses c, academic_terms at
      where ${orphanedConfirmation}`),
    db.execute(sql`
      update course_offerings o
      set status = 'planned', source = 'catalogue_pattern', confirmed_by = null, fetched_at = null,
          language = null, capacity = null, lecturers = '[]'::jsonb, updated_at = now()
      from courses c, academic_terms at
      where ${orphaned}
        and ${inSeasonPattern(tenantId)} is true`),
    db.execute(sql`
      delete from course_offerings o
      using courses c, academic_terms at
      where ${orphaned}
        and ${inSeasonPattern(tenantId)} is not true`),
  ];
  if (part === "term") return termPart;
  if (part === "course") return coursePart;
  return [...termPart, ...coursePart];
}

/**
 * A writer's batch with the link statements appended when the tenant has
 * archiveOfferings on — and returned untouched (same array) when it is off.
 */
export function withArchiveLinks(db, tenant, writes, target) {
  if (!archiveOfferingsOn(tenant)) return writes;
  return [...writes, ...timetableLinkStatements(db, { tenantId: tenant.id, ...target })];
}
