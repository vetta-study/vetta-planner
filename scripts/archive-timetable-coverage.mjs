#!/usr/bin/env node

// Archive-link coverage, per tenant (docs/plans/2026-10-04-timetable-next-spec.md
// §6.5 "T5", §5.3; archive spec §5.3 "Timetable archive links"). READ-ONLY.
//
// What the timetable relies on once archive A3 is in: every timetable_terms
// row has academic_term_id and every timetable_sessions / timetable_exams row
// has offering_id (migration 0062's backfill, then A3's writers behind
// featureFlags.archiveOfferings). This re-reads that per tenant, so the result
// can be pasted in the A3 PR and re-run before the flag flips. It also covers
// exam rows imported (T1) before the columns existed, and rows written while
// the flag was off (they keep NULL links, and a term whose year/slot changed
// keeps its old ones; `0062-timetable-archive-links.js --relink` makes them
// true — mandatory right before the flip anyway).
//
// Besides the 0/0/0 counts it checks that each link points at the right row
// ("mislinked"), by A3's rule — links always follow the term's CURRENT
// (academic_year, catalogue_slot) — built from A3's own SQL builders
// (currentAcademicTerm, rowLinkTargets), so it is 0062 --relink's "stale"
// count: a term linked to another academic term, and a session/exam whose
// offering is not the (live code, current academic term) one (codes resolved
// through course_code_aliases).
//
// Exit codes ("could not check" is never "checked and clean"):
//   0 CLEAN     every tenant 0/0/0 and nothing mislinked
//   1 GAPS      something is unlinked or mislinked (listed, at most 50 lines)
//   2 DEGRADED  nothing was compared: no DATABASE_URL, the archive tables or
//               link columns are missing (0060-0062 not applied), an unknown
//               --tenant, or a query failed
//
// Usage: node scripts/archive-timetable-coverage.mjs [--tenant <slug>]
// Founder-run (needs DATABASE_URL); never writes.

import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { toRows } from "../api/_lib/admin/shared.js";
import { currentAcademicTerm, rowLinkTargets } from "../api/_lib/archive/timetableLinks.js";
import { isValidTenantSlug } from "../api/_lib/rateLimit.js";

export const EXIT_CLEAN = 0;
export const EXIT_GAPS = 1;
export const EXIT_DEGRADED = 2;
const TAG = "[archive-timetable-coverage]";
const USAGE = "Usage: node scripts/archive-timetable-coverage.mjs [--tenant <slug>]";
const DETAIL_LIMIT = 50;

// `--tenant <slug>` or `--tenant=<slug>`; anything else is refused rather than
// ignored (an ignored `--tenant=…` would silently check every tenant).
export function parseCoverageArgs(argv) {
  const args = argv.slice(2);
  if (args.length === 0) return { slug: null };
  let slug;
  if (args.length === 2 && args[0] === "--tenant") slug = args[1];
  else if (args.length === 1 && args[0].startsWith("--tenant=")) slug = args[0].slice("--tenant=".length);
  else return { error: USAGE };
  if (!slug || slug.startsWith("--")) return { error: USAGE };
  if (!isValidTenantSlug(slug)) return { error: `${TAG} invalid --tenant "${slug}": lowercase letters, digits and -` };
  return { slug };
}

// Rows of `table` (alias x) whose stored offering is not the one the term's
// CURRENT (year, slot) and the row's live code define — the writers' own
// derivation (rowLinkTargets, api/_lib/archive/timetableLinks.js), so this is
// exactly 0062 --relink's "stale" rule. Callers append `and x.tenant_id = …`.
const mislinkedRowsFrom = (table) => sql`${rowLinkTargets(table, sql`x.tenant_id`)}
      and x.offering_id is not null and x.offering_id is distinct from o.id`;

// Terms (alias tt) linked to an academic term other than their current
// (year, slot)'s — 0062 --relink's terms_stale. Callers append the tenant.
const mislinkedTermsFrom = sql`timetable_terms tt
      left join academic_terms at on ${currentAcademicTerm()}
      where tt.academic_term_id is not null and tt.academic_term_id is distinct from at.id`;

const slugFilter = (slug) => (slug ? sql`where t.slug = ${slug}` : sql``);

const perTenantQuery = (slug) => sql`
  select t.slug,
    (select count(*)::int from timetable_terms    x where x.tenant_id = t.id and x.academic_term_id is null) as terms_unlinked,
    (select count(*)::int from timetable_sessions x where x.tenant_id = t.id and x.offering_id      is null) as sessions_unlinked,
    (select count(*)::int from timetable_exams    x where x.tenant_id = t.id and x.offering_id      is null) as exams_unlinked,
    (select count(*)::int from ${mislinkedTermsFrom} and tt.tenant_id = t.id)
    + (select count(*)::int from ${mislinkedRowsFrom("timetable_sessions")} and x.tenant_id = t.id)
    + (select count(*)::int from ${mislinkedRowsFrom("timetable_exams")} and x.tenant_id = t.id) as mislinked
  from tenants t ${slugFilter(slug)}
  order by t.slug`;

// What to fix, one line per (tenant, problem, term, code) — unlinked and
// mislinked alike. The --tenant filter sits in every branch, so a one-tenant
// run never groups another tenant's rows.
const detailsQuery = (slug) => {
  // problem labels are fixed strings of this file, never input
  const label = (problem) => sql.raw(`'${problem}'::text`);
  const inScope = () => (slug ? sql` and t.slug = ${slug}` : sql``);
  const rowsWithout = (table, problem) => sql`
    select t.slug, ${label(problem)}, tt.label, x.course_code, count(*)::int
    from ${sql.raw(table)} x join timetable_terms tt on tt.id = x.term_id and tt.tenant_id = x.tenant_id
      join tenants t on t.id = x.tenant_id
    where x.offering_id is null${inScope()} group by 1, 2, 3, 4`;
  const rowsMislinked = (table, problem) => sql`
    select t.slug, ${label(problem)}, tt.label, x.course_code, count(*)::int
    from tenants t, ${mislinkedRowsFrom(table)}
      and t.id = x.tenant_id${inScope()}
    group by 1, 2, 3, 4`;
  return sql`
  select * from (
    select t.slug, 'term without academic term' as problem, tt.label as term, null::text as course_code, 1 as rows
    from timetable_terms tt join tenants t on t.id = tt.tenant_id
    where tt.academic_term_id is null${inScope()}
    union all
    select t.slug, 'term linked to another year/slot', tt.label, null::text, 1
    from tenants t, ${mislinkedTermsFrom} and t.id = tt.tenant_id${inScope()}
    union all ${rowsWithout("timetable_sessions", "session without offering")}
    union all ${rowsWithout("timetable_exams", "exam without offering")}
    union all ${rowsMislinked("timetable_sessions", "session linked to another term or course")}
    union all ${rowsMislinked("timetable_exams", "exam linked to another term or course")}
  ) d
  order by 1, 2, 3, 4
  limit ${DETAIL_LIMIT}`;
};

const presenceQuery = sql`
  select
    to_regclass('public.academic_terms') is not null as academic_terms,
    to_regclass('public.course_offerings') is not null as course_offerings,
    (select count(*)::int from information_schema.columns where table_schema = 'public'
      and ((table_name = 'timetable_terms' and column_name = 'academic_term_id')
        or (table_name in ('timetable_sessions', 'timetable_exams') and column_name = 'offering_id'))) as link_columns`;

// neon-http returns { rows }; other drivers (pg-proxy) the row array itself.
const rowsOf = toRows;

const degraded = (base, reason) => ({ ...base, verdict: "DEGRADED", exitCode: EXIT_DEGRADED, reason });

const hasGap = (r) =>
  Number(r.terms_unlinked) + Number(r.sessions_unlinked) + Number(r.exams_unlinked) + Number(r.mislinked) > 0;

/**
 * Read-only coverage check. `db` needs only `execute(sql) → { rows }`.
 * @returns {Promise<{database, perTenant, details, verdict, exitCode, reason?}>}
 */
export async function checkCoverage(db, { slug = null } = {}) {
  const base = { database: null, perTenant: [], details: [] };
  try {
    const name = await db.execute(sql`select current_database()`);
    base.database = rowsOf(name)[0]?.current_database ?? null;
    const [p] = rowsOf(await db.execute(presenceQuery));
    if (!p?.academic_terms || !p?.course_offerings || Number(p?.link_columns) !== 3) {
      return degraded(
        base,
        `archive tables/link columns missing (academic_terms ${!!p?.academic_terms}, course_offerings ` +
          `${!!p?.course_offerings}, link columns ${Number(p?.link_columns ?? 0)}/3) — apply migrations 0060-0062 first`
      );
    }
    base.perTenant = rowsOf(await db.execute(perTenantQuery(slug)));
    if (base.perTenant.length === 0) return degraded(base, slug ? `no tenant "${slug}"` : "no tenant rows");
    if (!base.perTenant.some(hasGap)) return { ...base, verdict: "CLEAN", exitCode: EXIT_CLEAN };
    base.details = rowsOf(await db.execute(detailsQuery(slug)));
    return { ...base, verdict: "GAPS", exitCode: EXIT_GAPS };
  } catch (err) {
    return degraded(base, `query failed: ${err.message}`);
  }
}

export function formatCoverage(r) {
  const lines = [`${TAG} current_database(): ${r.database ?? "?"}`];
  if (r.perTenant?.length) {
    lines.push(`${TAG} terms/sessions/exams without link, per tenant (must be 0/0/0):`);
    for (const t of r.perTenant) {
      const counts = `${t.terms_unlinked}/${t.sessions_unlinked}/${t.exams_unlinked}`;
      lines.push(`  ${String(t.slug).padEnd(20)} ${counts.padEnd(12)} mislinked ${t.mislinked}`);
    }
  }
  if (r.details?.length) {
    lines.push(
      `${TAG} to fix (first ${DETAIL_LIMIT}; node scripts/migrations/0062-timetable-archive-links.js --relink --tenant <slug>, or remove orphans):`
    );
    for (const d of r.details) {
      lines.push(`  ${d.slug}  ${d.problem}  ${d.term}  ${d.course_code ?? "-"}  ${d.rows}`);
    }
  }
  if (r.verdict === "DEGRADED") lines.push(`${TAG} ${r.reason} — nothing was compared; this is NOT a clean result.`);
  lines.push(`${TAG} ${r.verdict} (exit ${r.exitCode})`);
  return lines.join("\n");
}

async function main() {
  const args = parseCoverageArgs(process.argv);
  if (args.error) {
    console.error(args.error);
    return EXIT_DEGRADED;
  }
  const { config } = await import("dotenv");
  config({ path: ".env.local" });
  config({ path: ".env" });
  if (!process.env.DATABASE_URL) {
    console.error(`${TAG} DEGRADED — DATABASE_URL is not set, so nothing was compared (NOT a clean result).`);
    return EXIT_DEGRADED;
  }
  const { getDb } = await import("../db/client.js");
  const r = await checkCoverage(getDb(), { slug: args.slug });
  console.log(formatCoverage(r));
  return r.exitCode;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error(`${TAG} DEGRADED — ${e.message}`);
      process.exit(EXIT_DEGRADED);
    });
}
