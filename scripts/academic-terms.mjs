#!/usr/bin/env node
// Creates one academic term (docs/plans/2026-10-04-course-archive-spec.md §7 A3).
// After A3 this is how a future term (e.g. SoSe 2028) comes into existence —
// never as a draft timetable term made only for its label, whose NOT NULL
// lecture dates would be invented (§5.3 step 1, D5). A timetable term saved
// later for the same (year, slot) links to it (featureFlags.archiveOfferings).
//
// DRY RUN by default: prints current_database(), the tenant, the validated
// term and what already exists for (tenant, year, slot); writes nothing.
// --live inserts it with `on conflict do nothing` (an existing term — label or
// dates — is never changed here) and prints the row back.
//
// Needs migration 0060 (academic_terms). Founder-run; never from CI.
//
// Usage: node scripts/academic-terms.mjs --tenant <slug> --add <year> <slot> --label "<label>"
//        [--starts YYYY-MM-DD --ends YYYY-MM-DD] [--live]

import { fileURLToPath } from "node:url";
import { isValidTenantSlug } from "../api/_lib/rateLimit.js";
import { academicTermError, slotsPerYearOf } from "./lib/academicTerms.mjs";

const USAGE =
  'Usage: node scripts/academic-terms.mjs --tenant <slug> --add <year> <slot> --label "<label>" ' +
  "[--starts YYYY-MM-DD --ends YYYY-MM-DD] [--live]";

// Pure, so every check runs (and is tested) before any env or DB is touched.
export function parseAcademicTermsArgs(argv) {
  const at = (name) => argv.indexOf(`--${name}`);
  const arg = (name) => (at(name) === -1 ? null : (argv[at(name) + 1] ?? null));
  const slug = arg("tenant");
  const addAt = at("add");
  const label = arg("label");
  if (!slug || addAt === -1 || label == null) return { error: USAGE, exitCode: 2 };
  const yearRaw = argv[addAt + 1];
  const slotRaw = argv[addAt + 2];
  const academicYear = /^\d{4}$/.test(yearRaw ?? "") ? Number(yearRaw) : Number.NaN;
  const slot = /^\d{1,2}$/.test(slotRaw ?? "") ? Number(slotRaw) : Number.NaN;
  if (!Number.isInteger(academicYear) || !Number.isInteger(slot)) return { error: USAGE, exitCode: 2 };
  if (!isValidTenantSlug(slug)) {
    return { error: `[academic-terms] invalid --tenant "${slug}": lowercase letters, digits and -`, exitCode: 1 };
  }
  return {
    slug,
    academicYear,
    slot,
    label: label.trim(),
    startsOn: arg("starts"),
    endsOn: arg("ends"),
    live: argv.includes("--live"),
  };
}

async function main() {
  const args = parseAcademicTermsArgs(process.argv);
  if (args.error) {
    console.error(args.error);
    process.exit(args.exitCode);
  }
  const { config } = await import("dotenv");
  config({ path: ".env.local" });
  config({ path: ".env" });
  const { eq, sql } = await import("drizzle-orm");
  const { getDb, schema } = await import("../db/client.js");

  const db = getDb();
  const dbName = await db.execute(sql`select current_database()`);
  console.log("[academic-terms] current_database():", dbName.rows[0], args.live ? "LIVE" : "DRY RUN");

  const [tenant] = await db
    .select({ id: schema.tenants.id, slug: schema.tenants.slug, rulesConfig: schema.tenants.rulesConfig })
    .from(schema.tenants)
    .where(eq(schema.tenants.slug, args.slug))
    .limit(1);
  if (!tenant) throw new Error(`unknown tenant ${args.slug}`);
  const S = slotsPerYearOf(tenant.rulesConfig);
  const term = {
    academicYear: args.academicYear,
    slot: args.slot,
    label: args.label,
    startsOn: args.startsOn,
    endsOn: args.endsOn,
  };
  const problem = academicTermError(term, S);
  if (problem) {
    console.error(`[academic-terms] refused: ${problem}`);
    return { ok: false };
  }
  const reg = await db.execute(sql`select to_regclass('public.academic_terms') as reg`);
  if (reg.rows[0]?.reg == null) throw new Error("academic_terms is missing: run migration 0060 first");

  const existing = await db.execute(sql`
    select id, label, starts_on::text as starts_on, ends_on::text as ends_on from academic_terms
    where tenant_id = ${tenant.id} and academic_year = ${term.academicYear} and slot = ${term.slot}`);
  console.log(`[academic-terms] tenant ${tenant.slug} (S = ${S}), term:`, term);
  if (existing.rows.length) {
    console.log("[academic-terms] already exists, nothing to do:", existing.rows[0]);
    return { ok: true };
  }
  if (!args.live) {
    console.log("[academic-terms] dry run: would insert it. Re-run with --live.");
    return { ok: true };
  }
  const inserted = await db.execute(sql`
    insert into academic_terms (tenant_id, academic_year, slot, label, starts_on, ends_on)
    values (${tenant.id}, ${term.academicYear}, ${term.slot}, ${term.label}, ${term.startsOn}, ${term.endsOn})
    on conflict (tenant_id, academic_year, slot) do nothing
    returning id`);
  const check = await db.execute(sql`
    select id, academic_year, slot, label, starts_on::text as starts_on, ends_on::text as ends_on from academic_terms
    where tenant_id = ${tenant.id} and academic_year = ${term.academicYear} and slot = ${term.slot}`);
  console.log(`[academic-terms] inserted ${inserted.rows.length}; post-check:`, check.rows[0]);
  return { ok: true };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
    .then((r) => process.exit(r?.ok ? 0 : 1))
    .catch((e) => {
      console.error("[academic-terms] failed:", e.message);
      process.exit(1);
    });
}
