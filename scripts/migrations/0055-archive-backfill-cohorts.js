#!/usr/bin/env node
// Course-data archive A1, data: one programme + one regulation per existing
// tenant (IDE: three programmes, SPD with two regulations), then the students'
// cohort columns from what we already know
// (docs/plans/2026-10-04-course-archive-spec.md §5.1 "archive-backfill-cohorts",
// plan §6.1a, amendments D2 intake_source, D8 legacyTrackCode, D10 rules stay
// {} until A2, D13 admin/staff rows untouched).
//
// NEEDS 0053 (programmes, regulations) and 0054 (memberships cohort columns)
// on the same database; refuses otherwise. Neither table nor the columns need
// to be declared in db/schema.js — everything here is raw SQL. Nothing reads
// these values yet, so running it changes no page.
//
// WHAT IT WRITES (constants below, reviewed in the PR; `on conflict do nothing`):
//   programmes + regulations — PROGRAMMES. i18n, source_url, verified_at stay
//     NULL until the founder checks names and source documents. A tenant that
//     does not exist on this database is listed and skipped, never created.
//   memberships, role = 'student' only, and only where the target column is
//     NULL (a value already there is never overwritten):
//     - single-programme tenants (tum, tum-sandbox, tudelft): programme_id and
//       regulation_id = the one programme/regulation;
//     - tudelft-ide: the current plan's track_code (currentPlansCte, the plan
//       the student app opens) -> the non-draft regulation whose
//       rules.legacyTrackCode equals it -> its programme. No current plan or an
//       unknown track leaves both NULL (rule 1 of spec §4.4 keeps working off
//       the plan);
//     - intake_year/intake_slot: tudelft-ide from the cohort code's starts_on
//       (pseudonymous_credentials.cohort_code_id): month >= 8 -> (year, 1),
//       month 1-2 -> (year - 1, 3), else NULL; intake_source 'cohort_code'.
//       Then, every tenant above, still NULL: from the current plan's timetable
//       anchor, ONLY when validAnchor holds (src/lib/timetable/anchor.js) for
//       the membership's intake offset; column 1's term is
//       idx = Y*S + slot - 1 - (period - 1) -> (floor(idx / S), idx mod S + 1),
//       intake_source 'anchor' (demand rule 0 ignores anchor-sourced values,
//       spec §9). Never from created_at.
//   Admin/advisor rows are never touched (D13: their programme_id is a scope).
//
// TENANT SCOPING: tenant ids are resolved by slug once, and every statement
// names its tenant (`m.tenant_id = <id>`, `p.tenant_id = <id>`, …) — no
// statement spans tenants. The composite FKs from 0054 make a cross-tenant
// programme/regulation unrepresentable; a mistake aborts the batch.
//
// TRANSACTION: all inserts and updates run in one db.batch() (one BEGIN/COMMIT
// on Neon's HTTP transaction endpoint), opened with `set local lock_timeout =
// '5s'`. Statements later in the batch see the rows written earlier in it.
// A second run inserts nothing and updates nothing (every write is guarded by
// `on conflict do nothing` / `is null`).
//
// MANIFEST: the up-step writes what it changed — the programmes and regulations
// it inserted and, per (user_id, tenant_id), the values it set — to
// scripts/migrations/backups/<ISO>-0055-archive-backfill-cohorts.up.json
// (always, even when nothing changed). If the file cannot be written the
// manifest is printed to stdout instead: keep it, the down-step needs it.
//
// DOWN-STEP (--down [--force]):
//   1. prints current_database();
//   2. reads every not-yet-reverted manifest in the backups directory; none ->
//      refuses (it never reconstructs what the up did from assumption);
//   3. REFUSES while any membership has intake_source in ('student','admin',
//      'sso') — a person has started writing these columns — unless --force;
//   4. REFUSES while a foreign key from a table other than memberships
//      references programmes/regulations (A2's regulation_courses cascades
//      from regulations; run the A2 downs first);
//   5. one batch, per tenant: nulls exactly the columns the manifest says it
//      set, and only where the value is still the one it wrote (a later edit is
//      kept and counted); deletes the regulations it inserted that no
//      membership references, then the programmes it inserted that no
//      membership and no remaining regulation references;
//   6. renames the manifests to *.up.reverted.json and prints the post-check.
// Vercel rollback reverts code, not data: run this before 0054 --down when the
// cohort values must go and the columns stay.
//
// Usage (up):   node scripts/migrations/0055-archive-backfill-cohorts.js
// Usage (down): node scripts/migrations/0055-archive-backfill-cohorts.js --down [--force]

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { currentPlansCte } from "../../api/_lib/admin/shared.js";
import { getDb } from "../../db/client.js";
import { intakeOffset } from "../../src/lib/planStructure.js";

const TAG = "[migration 0055]";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const MANIFEST_SUFFIX = "-0055-archive-backfill-cohorts.up.json";
const REVERTED_SUFFIX = "-0055-archive-backfill-cohorts.up.reverted.json";

const MSC_AEROSPACE_TUM = {
  slug: "msc-aerospace",
  name: "MSc Aerospace",
  degree: "MSc",
  ectsTotal: 120,
  // FPSO 22.02.2024 (tum.json _note); TUMonline curriculum 5344 "SPO 20241".
  // Window per plan §6.1 — DECISION PENDING (spec §16 Q3/Q7): students who
  // started before WiSe 2024/25 are still mapped to SPO-2024 here, the only
  // regulation we have.
  regulations: [{ code: "SPO-2024", from: [2024, 1], to: null, rules: {} }],
};

// Spec §5.1 table, verbatim. degree/ECTS for the three IDE programmes are not in
// the table; MSc / 120 follow tudelft-ide.config.json (minTotalEC 120).
export const PROGRAMMES = {
  tum: [MSC_AEROSPACE_TUM],
  "tum-sandbox": [MSC_AEROSPACE_TUM],
  tudelft: [
    {
      slug: "msc-ae",
      name: "MSc Aerospace Engineering",
      degree: "MSc",
      ectsTotal: 120,
      // Catalogue is the 2026-27 study guide (tudelft.config.json studyguide.academicYear).
      regulations: [{ code: "OER-2026-27", from: null, to: null, rules: {} }],
    },
  ],
  "tudelft-ide": [
    {
      slug: "ipd",
      name: "MSc Integrated Product Design",
      degree: "MSc",
      ectsTotal: 120,
      regulations: [{ code: "TER-2026-27", from: null, to: null, rules: { legacyTrackCode: "IPD" } }],
    },
    {
      slug: "dfi",
      name: "MSc Design for Interaction",
      degree: "MSc",
      ectsTotal: 120,
      regulations: [{ code: "TER-2026-27", from: null, to: null, rules: { legacyTrackCode: "DFI" } }],
    },
    {
      slug: "spd",
      name: "MSc Strategic Product Design",
      degree: "MSc",
      ectsTotal: 120,
      regulations: [
        // Track SPD: "started Sept 2026 or later".
        { code: "TER-2026-27", from: [2026, 1], to: null, rules: { legacyTrackCode: "SPD" } },
        // Track SPD24: "started Sept 2024 to Feb 2026"; Feb 2026 = Q3 of 2025/26.
        { code: "TER-2026-27-SPD2024", from: [2024, 1], to: [2025, 3], rules: { legacyTrackCode: "SPD24" } },
      ],
    },
  ],
};

// Tenants whose regulations carry legacyTrackCode pick programme + regulation
// from the current plan's track; every other tenant must have exactly one
// programme with exactly one regulation.
export function tenantMode(programmes) {
  const regulations = programmes.flatMap((p) => p.regulations);
  if (regulations.length > 0 && regulations.every((r) => typeof r.rules?.legacyTrackCode === "string")) {
    return "track";
  }
  if (programmes.length === 1 && regulations.length === 1) return "single";
  throw new Error(`${TAG} PROGRAMMES: a tenant needs one programme + one regulation, or legacyTrackCode on all`);
}

// Only tudelft-ide's cohort codes carry a TU Delft quarter start (spec §5.1).
export const COHORT_CODE_TENANTS = ["tudelft-ide"];

// rulesConfig.timetable.slotsPerYear, same test as timetableSlotsPerYear()
// (api/_lib/timetableData.js) — null means the anchor rule is skipped.
export function slotsPerYearOf(rules) {
  const v = rules?.timetable?.slotsPerYear;
  return Number.isInteger(v) && v >= 1 && v <= 12 ? v : null;
}

async function printDatabase(db, tag) {
  const rows = await db.execute(sql`select current_database()`);
  console.log(`${TAG}${tag} current_database():`, rows.rows[0]);
  return rows.rows[0]?.current_database ?? null;
}

async function preconditions(db) {
  const tables = (
    await db.execute(sql`
      select to_regclass('public.programmes') as programmes, to_regclass('public.regulations') as regulations
    `)
  ).rows[0];
  const columns = (
    await db.execute(sql`
      select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'memberships'
        and column_name in ('programme_id', 'regulation_id', 'intake_year', 'intake_slot', 'intake_source')
    `)
  ).rows.map((r) => r.column_name);
  return { tables: tables?.programmes != null && tables?.regulations != null, cohortColumns: columns.length === 5 };
}

async function loadTenants(db, slugs) {
  const rows = (
    await db.execute(sql`
      select id, slug, rules_config from tenants
      where slug in (select jsonb_array_elements_text(${JSON.stringify(slugs)}::jsonb))
      order by slug
    `)
  ).rows;
  return new Map(rows.map((r) => [r.slug, r]));
}

function programmeStatements(db, tenantId, programme) {
  const out = [
    db.execute(sql`
      insert into programmes (tenant_id, slug, name, degree, ects_total)
      values (${tenantId}, ${programme.slug}, ${programme.name}, ${programme.degree}, ${programme.ectsTotal})
      on conflict (tenant_id, slug) do nothing
      returning id, tenant_id, slug
    `),
  ];
  for (const r of programme.regulations) {
    out.push(
      db.execute(sql`
        insert into regulations (tenant_id, programme_id, code, valid_from_year, valid_from_slot,
                                 valid_to_year, valid_to_slot, rules)
        select p.tenant_id, p.id, ${r.code}, ${r.from?.[0] ?? null}::smallint, ${r.from?.[1] ?? null}::smallint,
               ${r.to?.[0] ?? null}::smallint, ${r.to?.[1] ?? null}::smallint, ${JSON.stringify(r.rules)}::jsonb
        from programmes p
        where p.tenant_id = ${tenantId} and p.slug = ${programme.slug}
        on conflict (programme_id, code) do nothing
        returning id, tenant_id, programme_id, code
      `)
    );
  }
  return out;
}

// Single-programme tenant: everyone gets the one programme, then its one
// regulation (only when the membership's programme is that programme).
function singleProgrammeStatements(db, tenantId, programme) {
  const reg = programme.regulations[0];
  return [
    db.execute(sql`
      update memberships m set programme_id = p.id
      from programmes p
      where m.tenant_id = ${tenantId} and m.role = 'student' and m.programme_id is null
        and p.tenant_id = ${tenantId} and p.slug = ${programme.slug}
      returning m.user_id, m.tenant_id, m.programme_id
    `),
    db.execute(sql`
      update memberships m set regulation_id = r.id
      from regulations r
      join programmes p on p.id = r.programme_id and p.tenant_id = r.tenant_id
      where m.tenant_id = ${tenantId} and m.role = 'student' and m.regulation_id is null
        and r.tenant_id = ${tenantId} and p.slug = ${programme.slug} and r.code = ${reg.code}
        and m.programme_id = r.programme_id
      returning m.user_id, m.tenant_id, m.regulation_id
    `),
  ];
}

// IDE: the current plan's track -> the one non-draft regulation carrying that
// legacyTrackCode (uniqueness checked before the batch) -> its programme.
function trackMappedStatements(db, tenantId) {
  return [
    db.execute(sql`
      with ${currentPlansCte(tenantId)}
      update memberships m set programme_id = r.programme_id
      from current_plans cp
      join regulations r on r.tenant_id = ${tenantId} and r.status <> 'draft'
                        and r.rules->>'legacyTrackCode' = cp.track_code
      where m.tenant_id = ${tenantId} and m.role = 'student' and m.programme_id is null
        and cp.user_id = m.user_id
      returning m.user_id, m.tenant_id, m.programme_id
    `),
    db.execute(sql`
      with ${currentPlansCte(tenantId)}
      update memberships m set regulation_id = r.id
      from current_plans cp
      join regulations r on r.tenant_id = ${tenantId} and r.status <> 'draft'
                        and r.rules->>'legacyTrackCode' = cp.track_code
      where m.tenant_id = ${tenantId} and m.role = 'student' and m.regulation_id is null
        and cp.user_id = m.user_id and m.programme_id = r.programme_id
      returning m.user_id, m.tenant_id, m.regulation_id
    `),
  ];
}

function cohortCodeIntakeStatement(db, tenantId) {
  return db.execute(sql`
    update memberships m
    set intake_year = case when extract(month from cc.starts_on) >= 8
                           then extract(year from cc.starts_on)::smallint
                           else (extract(year from cc.starts_on) - 1)::smallint end,
        intake_slot = case when extract(month from cc.starts_on) >= 8 then 1 else 3 end,
        intake_source = 'cohort_code'
    from pseudonymous_credentials pc
    join pseudonymous_cohort_codes cc on cc.id = pc.cohort_code_id and cc.tenant_id = pc.tenant_id
    where m.tenant_id = ${tenantId} and m.role = 'student'
      and m.intake_year is null and m.intake_slot is null and m.intake_source is null
      and pc.user_id = m.user_id and pc.tenant_id = ${tenantId}
      and (extract(month from cc.starts_on) >= 8 or extract(month from cc.starts_on) in (1, 2))
    returning m.user_id, m.tenant_id, m.intake_year, m.intake_slot, m.intake_source
  `);
}

// validAnchor: catalogueSlotOf(period, S, offset) === slot, i.e.
// ((period - 1 + offset) % S) + 1 = slot, offset = intakeOffset(rules, m.intake).
// The anchor's shape is checked as api/timetable.js parseAnchor stores it.
function anchoredPlansSql(tenantId) {
  return sql`${currentPlansCte(tenantId)},
    anchored as (
      -- CASE, not a bare cast: quals from the outer query may be evaluated
      -- before this WHERE, and a malformed anchor must read as NULL, not abort.
      select cp.user_id,
             case when s.anchor->>'academicYear' ~ '^[0-9]{4}$' then (s.anchor->>'academicYear')::int end as y,
             case when s.anchor->>'slot' ~ '^[0-9]{1,2}$' then (s.anchor->>'slot')::int end as slot,
             case when s.anchor->>'period' ~ '^[0-9]{1,2}$' then (s.anchor->>'period')::int end as period
      from current_plans cp
      join timetable_plan_settings s on s.plan_id = cp.id and s.tenant_id = ${tenantId}
      where jsonb_typeof(s.anchor) = 'object'
        and coalesce(s.anchor->>'academicYear', '') ~ '^[0-9]{4}$'
        and coalesce(s.anchor->>'slot', '') ~ '^[0-9]{1,2}$'
        and coalesce(s.anchor->>'period', '') ~ '^[0-9]{1,2}$'
    )`;
}

function anchorIntakeStatement(db, tenantId, slotsPerYear, springOffset) {
  const S = slotsPerYear;
  return db.execute(sql`
    with ${anchoredPlansSql(tenantId)}
    update memberships m
    set intake_year = ((a.y * ${S} + a.slot - 1 - (a.period - 1)) / ${S})::smallint,
        intake_slot = ((a.y * ${S} + a.slot - 1 - (a.period - 1)) % ${S} + 1)::smallint,
        intake_source = 'anchor'
    from anchored a
    where m.tenant_id = ${tenantId} and m.role = 'student'
      and m.intake_year is null and m.intake_slot is null and m.intake_source is null
      and a.user_id = m.user_id
      and a.slot between 1 and ${S} and a.period >= 1
      and ((a.period - 1 + case when m.intake = 'spring' then ${springOffset} else 0 end) % ${S}) + 1 = a.slot
      and a.y * ${S} + a.slot - 1 - (a.period - 1) >= 0
    returning m.user_id, m.tenant_id, m.intake_year, m.intake_slot, m.intake_source
  `);
}

// Per-tenant report: students, what is set, intake by source, and why the rest
// is still NULL. Read-only.
async function report(db, tenant, mode, slotsPerYear, springOffset) {
  const tid = tenant.id;
  const counts = (
    await db.execute(sql`
      select count(*)::int as students,
             count(*) filter (where programme_id is not null)::int as programme_set,
             count(*) filter (where regulation_id is not null)::int as regulation_set,
             count(*) filter (where intake_source = 'cohort_code')::int as intake_cohort_code,
             count(*) filter (where intake_source = 'anchor')::int as intake_anchor,
             count(*) filter (where intake_source in ('student', 'admin', 'sso'))::int as intake_other,
             count(*) filter (where intake_year is null)::int as intake_null
      from memberships where tenant_id = ${tid} and role = 'student'
    `)
  ).rows[0];
  const reasons = (
    await db.execute(sql`
      with ${anchoredPlansSql(tid)}
      select
        count(*) filter (where m.programme_id is null and cp.user_id is null)::int as programme_null_no_current_plan,
        count(*) filter (where m.programme_id is null and cp.user_id is not null)::int as programme_null_unmapped_track,
        count(*) filter (where m.intake_year is null and cp.user_id is null)::int as intake_null_no_current_plan,
        count(*) filter (where m.intake_year is null and cp.user_id is not null and a.user_id is null)::int
          as intake_null_no_anchor,
        count(*) filter (where m.intake_year is null and a.user_id is not null)::int as intake_null_anchor_not_valid
      from memberships m
      left join current_plans cp on cp.user_id = m.user_id
      left join anchored a on a.user_id = m.user_id
      where m.tenant_id = ${tid} and m.role = 'student'
    `)
  ).rows[0];
  const leftNull = { ...reasons };
  if (mode === "single") {
    delete leftNull.programme_null_no_current_plan;
    delete leftNull.programme_null_unmapped_track;
  }
  if (slotsPerYear === null) leftNull.intake_rule_skipped = "rulesConfig.timetable.slotsPerYear not configured";
  console.log(
    `${TAG} ${tenant.slug} (${mode}, S=${slotsPerYear ?? "-"}, springOffset=${springOffset}):`,
    JSON.stringify({ ...counts, leftNull })
  );
  return counts;
}

function mergeManifest(results, kinds) {
  const programmes = [];
  const regulations = [];
  const pairs = new Map();
  results.forEach((res, i) => {
    const rows = res?.rows ?? [];
    const kind = kinds[i];
    if (kind === "programme") programmes.push(...rows);
    else if (kind === "regulation") regulations.push(...rows);
    else if (kind === "membership") {
      for (const row of rows) {
        const key = `${row.user_id}|${row.tenant_id}`;
        const entry = pairs.get(key) ?? { user_id: row.user_id, tenant_id: row.tenant_id, set: {} };
        for (const col of ["programme_id", "regulation_id", "intake_year", "intake_slot", "intake_source"]) {
          if (col in row) entry.set[col] = row[col];
        }
        pairs.set(key, entry);
      }
    }
  });
  return { programmes, regulations, memberships: [...pairs.values()] };
}

// The manifest holds student user ids next to their programme and start term:
// personal data (archive spec §10). Owner-only file mode, never printed — if
// neither the backup dir nor the OS temp dir is writable, only counts go to
// stdout. Delete it once the down-step window closes (DPA record).
function writeManifest(manifest, backupDir) {
  const body = JSON.stringify(manifest, null, 2);
  const name = `${new Date().toISOString().replace(/[:.]/g, "-")}${MANIFEST_SUFFIX}`;
  for (const dir of [backupDir, tmpdir()]) {
    try {
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = resolve(dir, name);
      writeFileSync(path, body, { mode: 0o600 });
      console.log(
        `${TAG} manifest written (personal data — delete after the down window; --down reads ${backupDir}):`,
        path
      );
      return path;
    } catch (err) {
      console.log(`${TAG} manifest could NOT be written to ${dir} (${err.message})`);
    }
  }
  console.log(
    `${TAG} NO MANIFEST: ${manifest.memberships?.length ?? 0} memberships, ${manifest.programmes?.length ?? 0} programmes, ${manifest.regulations?.length ?? 0} regulations were set. --down cannot revert them without it.`
  );
  return null;
}

export async function up(db = getDb(), { backupDir = BACKUP_DIR } = {}) {
  const database = await printDatabase(db, "");
  const pre = await preconditions(db);
  if (!pre.tables || !pre.cohortColumns) {
    throw new Error(
      `${TAG} REFUSED: needs migration 0053 (programmes, regulations: ${pre.tables ? "ok" : "missing"}) and ` +
        `0054 (memberships cohort columns: ${pre.cohortColumns ? "ok" : "missing"}) on this database first.`
    );
  }

  const tenants = await loadTenants(db, Object.keys(PROGRAMMES));
  const missing = Object.keys(PROGRAMMES).filter((s) => !tenants.has(s));
  if (missing.length) console.log(`${TAG} tenants not on this database, skipped: ${missing.join(", ")}`);

  // A track-mapped tenant must not already hold two non-draft regulations with
  // the same legacyTrackCode: UPDATE … FROM would pick one at random.
  for (const [slug, programmes] of Object.entries(PROGRAMMES)) {
    if (!tenants.has(slug) || tenantMode(programmes) !== "track") continue;
    const dupes = (
      await db.execute(sql`
        select rules->>'legacyTrackCode' as code, count(*)::int as n from regulations
        where tenant_id = ${tenants.get(slug).id} and status <> 'draft' and rules ? 'legacyTrackCode'
        group by 1 having count(*) > 1
      `)
    ).rows;
    if (dupes.length) {
      throw new Error(`${TAG} REFUSED: ${slug} has duplicate legacyTrackCode regulations: ${JSON.stringify(dupes)}`);
    }
  }

  const statements = [db.execute(sql`set local lock_timeout = '5s'`)];
  const kinds = ["lock"];
  const push = (stmt, kind) => {
    statements.push(stmt);
    kinds.push(kind);
  };
  const plan = [];
  for (const [slug, programmes] of Object.entries(PROGRAMMES)) {
    const tenant = tenants.get(slug);
    if (!tenant) continue;
    const mode = tenantMode(programmes);
    const slotsPerYear = slotsPerYearOf(tenant.rules_config);
    const springOffset = intakeOffset(tenant.rules_config, "spring");
    plan.push({ tenant, mode, slotsPerYear, springOffset });
    for (const p of programmes) {
      const [programmeInsert, ...regulationInserts] = programmeStatements(db, tenant.id, p);
      push(programmeInsert, "programme");
      for (const s of regulationInserts) push(s, "regulation");
    }
    const membershipStatements =
      mode === "single"
        ? singleProgrammeStatements(db, tenant.id, programmes[0])
        : trackMappedStatements(db, tenant.id);
    for (const s of membershipStatements) push(s, "membership");
    if (COHORT_CODE_TENANTS.includes(slug)) push(cohortCodeIntakeStatement(db, tenant.id), "membership");
    if (slotsPerYear !== null) push(anchorIntakeStatement(db, tenant.id, slotsPerYear, springOffset), "membership");
  }

  const results = await db.batch(statements);
  const manifest = {
    migration: "0055",
    database,
    ranAt: new Date().toISOString(),
    tenants: Object.fromEntries(plan.map((p) => [p.tenant.slug, p.tenant.id])),
    ...mergeManifest(results, kinds),
  };
  console.log(
    `${TAG} applied: ${manifest.programmes.length} programmes and ${manifest.regulations.length} regulations ` +
      `inserted, ${manifest.memberships.length} memberships changed`
  );
  writeManifest(manifest, backupDir);

  // Post-check (validation query): every constant row exists; single-programme
  // tenants have no student left without programme or regulation; nothing but
  // students carries a backfilled value.
  const failures = [];
  for (const { tenant, mode, slotsPerYear, springOffset } of plan) {
    const expected = PROGRAMMES[tenant.slug].flatMap((p) => p.regulations.map((r) => `${p.slug}/${r.code}`));
    const found = (
      await db.execute(sql`
        select p.slug || '/' || r.code as key
        from regulations r join programmes p on p.id = r.programme_id and p.tenant_id = r.tenant_id
        where r.tenant_id = ${tenant.id}
      `)
    ).rows.map((r) => r.key);
    const absent = expected.filter((k) => !found.includes(k));
    if (absent.length) failures.push(`${tenant.slug}: missing ${absent.join(", ")}`);
    const counts = await report(db, tenant, mode, slotsPerYear, springOffset);
    if (mode === "single" && (counts.programme_set !== counts.students || counts.regulation_set !== counts.students)) {
      failures.push(`${tenant.slug}: ${counts.students - counts.regulation_set} students without programme/regulation`);
    }
  }
  const staff = (
    await db.execute(sql`
      select count(*)::int as n from memberships
      where role <> 'student' and intake_source in ('cohort_code', 'anchor')
    `)
  ).rows[0];
  if (staff?.n > 0) failures.push(`${staff.n} non-student memberships carry a backfilled intake`);
  if (failures.length) throw new Error(`${TAG} validation FAILED — ${failures.join("; ")}`);
  console.log(`${TAG} post-check passed`);
  return manifest;
}

// ── Down ─────────────────────────────────────────────────────────────────────

export function readManifests(backupDir) {
  if (!existsSync(backupDir)) return [];
  return readdirSync(backupDir)
    .filter((f) => f.endsWith(MANIFEST_SUFFIX))
    .sort()
    .map((f) => ({ file: resolve(backupDir, f), manifest: JSON.parse(readFileSync(resolve(backupDir, f), "utf8")) }));
}

// Union of every manifest, per tenant id. A pair changed by two runs keeps
// both runs' columns (each run only ever filled NULLs, so they never overlap).
export function combineManifests(manifests) {
  const byTenant = new Map();
  const bucket = (tid) => {
    if (!byTenant.has(tid)) byTenant.set(tid, { memberships: new Map(), programmes: [], regulations: [] });
    return byTenant.get(tid);
  };
  for (const { manifest } of manifests) {
    for (const p of manifest.programmes ?? []) bucket(p.tenant_id).programmes.push(p);
    for (const r of manifest.regulations ?? []) bucket(r.tenant_id).regulations.push(r);
    for (const m of manifest.memberships ?? []) {
      const b = bucket(m.tenant_id).memberships;
      const prev = b.get(m.user_id) ?? { user_id: m.user_id, set: {} };
      b.set(m.user_id, { user_id: m.user_id, set: { ...prev.set, ...m.set } });
    }
  }
  return new Map(
    [...byTenant]
      .map(([tid, b]) => [tid, { ...b, memberships: [...b.memberships.values()] }])
      .sort((a, b) => a[0] - b[0])
  );
}

function membershipRevertStatement(db, tenantId, entries) {
  const payload = entries.map((e) => ({
    user_id: e.user_id,
    set_programme: "programme_id" in e.set,
    programme_id: e.set.programme_id ?? null,
    set_regulation: "regulation_id" in e.set,
    regulation_id: e.set.regulation_id ?? null,
    set_intake: "intake_source" in e.set,
    intake_year: e.set.intake_year ?? null,
    intake_slot: e.set.intake_slot ?? null,
    intake_source: e.set.intake_source ?? null,
  }));
  // A column goes back to NULL only when it still holds what the up wrote.
  // programme_id only when regulation_id ends up NULL too (needs-programme
  // CHECK and the composite FK).
  return db.execute(sql`
    with x as (
      select * from jsonb_to_recordset(${JSON.stringify(payload)}::jsonb) as e(
        user_id uuid, set_programme boolean, programme_id integer, set_regulation boolean, regulation_id integer,
        set_intake boolean, intake_year smallint, intake_slot smallint, intake_source text)
    ), d as (
      select m.user_id,
             (x.set_regulation and m.regulation_id is not distinct from x.regulation_id) as null_regulation,
             (x.set_intake and m.intake_year is not distinct from x.intake_year
                and m.intake_slot is not distinct from x.intake_slot
                and m.intake_source is not distinct from x.intake_source) as null_intake,
             x.set_programme and m.programme_id is not distinct from x.programme_id as programme_same,
             m.regulation_id is null as regulation_already_null
      from memberships m join x on x.user_id = m.user_id
      where m.tenant_id = ${tenantId}
    )
    update memberships m
    set regulation_id = case when d.null_regulation then null else m.regulation_id end,
        programme_id = case when d.programme_same and (d.null_regulation or d.regulation_already_null)
                            then null else m.programme_id end,
        intake_year = case when d.null_intake then null else m.intake_year end,
        intake_slot = case when d.null_intake then null else m.intake_slot end,
        intake_source = case when d.null_intake then null else m.intake_source end
    from d
    where m.tenant_id = ${tenantId} and m.user_id = d.user_id
      and (d.null_regulation or d.null_intake or (d.programme_same and (d.null_regulation or d.regulation_already_null)))
    returning m.user_id
  `);
}

// Inserted rows are matched by id AND slug/code: ids restart when 0053 is
// re-run, so an id alone could name a different row than the one the up made.
function catalogueRevertStatements(db, tenantId, programmes, regulations, haveCohortColumns) {
  const regKeys = JSON.stringify(regulations.map((r) => ({ id: r.id, programme_id: r.programme_id, code: r.code })));
  const progKeys = JSON.stringify(programmes.map((p) => ({ id: p.id, slug: p.slug })));
  const regUnreferenced = haveCohortColumns
    ? sql`and not exists (select 1 from memberships m where m.tenant_id = ${tenantId} and m.regulation_id = r.id)`
    : sql``;
  const progUnreferenced = haveCohortColumns
    ? sql`and not exists (select 1 from memberships m where m.tenant_id = ${tenantId} and m.programme_id = p.id)`
    : sql``;
  return [
    db.execute(sql`
      delete from regulations r
      using jsonb_to_recordset(${regKeys}::jsonb) as k(id integer, programme_id integer, code text)
      where r.tenant_id = ${tenantId} and r.id = k.id and r.programme_id = k.programme_id and r.code = k.code
        ${regUnreferenced}
      returning r.id, r.code
    `),
    // regulations cascade from programmes: never delete a programme that still
    // has a regulation (one the up did not insert, or one kept as referenced).
    db.execute(sql`
      delete from programmes p
      using jsonb_to_recordset(${progKeys}::jsonb) as k(id integer, slug text)
      where p.tenant_id = ${tenantId} and p.id = k.id and p.slug = k.slug
        and not exists (select 1 from regulations r where r.tenant_id = ${tenantId} and r.programme_id = p.id)
        ${progUnreferenced}
      returning p.id, p.slug
    `),
  ];
}

export async function down(db = getDb(), { backupDir = BACKUP_DIR, force = false } = {}) {
  const database = await printDatabase(db, " down");
  const manifests = readManifests(backupDir);
  if (manifests.length === 0) {
    throw new Error(
      `${TAG} down REFUSED: no *${MANIFEST_SUFFIX} manifest in ${backupDir}. ` +
        "The down-step reverses exactly what the up recorded and never reconstructs it from assumption."
    );
  }
  // A manifest left by another database (a Neon branch, a local rehearsal)
  // must never drive this one's down.
  const foreign = manifests.filter((m) => m.manifest.database !== database);
  if (foreign.length) {
    throw new Error(
      `${TAG} down REFUSED: manifest(s) not written against ${database}: ` +
        `${foreign.map((m) => `${m.file} (${m.manifest.database ?? "no database recorded"})`).join(", ")}. Move them away first.`
    );
  }
  console.log(
    `${TAG} down: manifests:`,
    manifests.map((m) => m.file)
  );
  const pre = await preconditions(db);

  if (pre.cohortColumns) {
    const human = (
      await db.execute(sql`
        select t.slug as tenant, m.intake_source, count(*)::int as n
        from memberships m join tenants t on t.id = m.tenant_id
        where m.intake_source in ('student', 'admin', 'sso')
        group by 1, 2 order by 1, 2
      `)
    ).rows;
    if (human.length && !force) {
      throw new Error(
        `${TAG} down REFUSED: memberships already carry person-set start terms ${JSON.stringify(human)}. ` +
          "Re-run with --force to revert the backfill anyway (person-set values are never touched)."
      );
    }
  }
  if (pre.tables) {
    const refs = (
      await db.execute(sql`
        select conrelid::regclass::text as referencing_table, conname
        from pg_constraint
        where contype = 'f' and confrelid::regclass::text in ('programmes', 'regulations')
          and conrelid::regclass::text not in ('programmes', 'regulations', 'memberships')
        order by 1, 2
      `)
    ).rows;
    if (refs.length) {
      throw new Error(
        `${TAG} down REFUSED: other tables reference programmes/regulations ` +
          `(${refs.map((r) => `${r.referencing_table}.${r.conname}`).join(", ")}). Run the A2 downs first.`
      );
    }
  }

  const combined = combineManifests(manifests);
  const statements = [db.execute(sql`set local lock_timeout = '5s'`)];
  const labels = ["lock"];
  for (const [tenantId, b] of combined) {
    if (pre.cohortColumns && b.memberships.length) {
      statements.push(membershipRevertStatement(db, tenantId, b.memberships));
      labels.push(`memberships@${tenantId}`);
    }
    if (pre.tables && (b.regulations.length || b.programmes.length)) {
      const [regs, progs] = catalogueRevertStatements(db, tenantId, b.programmes, b.regulations, pre.cohortColumns);
      statements.push(regs, progs);
      labels.push(`regulations@${tenantId}`, `programmes@${tenantId}`);
    }
  }
  const results = await db.batch(statements);
  const summary = {};
  results.forEach((res, i) => {
    if (labels[i] !== "lock") summary[labels[i]] = res?.rows?.length ?? 0;
  });
  const offered = Object.fromEntries(
    [...combined].map(([tid, b]) => [
      tid,
      { memberships: b.memberships.length, regulations: b.regulations.length, programmes: b.programmes.length },
    ])
  );
  console.log(`${TAG} down: reverted rows per statement:`, JSON.stringify(summary));
  console.log(`${TAG} down: manifest entries per tenant (the difference was kept: edited since, or referenced):`);
  console.log(JSON.stringify(offered));

  for (const { file } of manifests) renameSync(file, file.replace(MANIFEST_SUFFIX, REVERTED_SUFFIX));

  if (pre.cohortColumns) {
    const left = (
      await db.execute(sql`
        select t.slug as tenant,
               count(*) filter (where m.programme_id is not null)::int as programme_set,
               count(*) filter (where m.regulation_id is not null)::int as regulation_set,
               count(*) filter (where m.intake_source in ('cohort_code', 'anchor'))::int as backfilled_intake
        from memberships m join tenants t on t.id = m.tenant_id
        group by 1 order by 1
      `)
    ).rows;
    console.log(`${TAG} down: post-down validation query result:`, JSON.stringify(left));
  }
  return summary;
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const argv = process.argv;
  const run = argv.includes("--down") ? down(getDb(), { force: argv.includes("--force") }) : up();
  run
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`${TAG} failed:`, err);
      process.exit(1);
    });
}
