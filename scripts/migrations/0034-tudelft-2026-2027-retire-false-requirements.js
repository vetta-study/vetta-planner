#!/usr/bin/env node
// 0034-tudelft-2026-2027-retire-false-requirements.js
//
// Aligns 36 tenant `tudelft` course rows with the TU Delft study guide for
// academic year **2026-2027** (education 29666, MSc Aerospace Engineering).
// Our catalogue was built from the 2025-2026 guide; TU Delft has since
// published 2026-2027 and no longer publishes 2025-2026 for M-AE at all.
//
// Source of truth, read 2026-09-12 via the study guide's own API:
//   POST https://curriculum.tudelft.nl/publisher/api/v0/opleidingen/items/search
//        ?size=100&offset=N&type_canonical_name=modules|program_part
//   body {"query":"","filters":{"opleiding_filter":["29666"]},"language":"en"}
//   A course is compulsory when its `keuzeblok` is "Year 1"/"Year 2" directly
//   under a Track (all profiles), or the name of a "Profile N: X" block (that
//   profile only). "Preferred Electives …", "Electives …" and "Choose at
//   least N courses" blocks are NOT compulsory.
//
// SCOPE — this migration is deliberately ONLY the half that REMOVES false
// requirements. Every change drops a compulsory flag, drops a fabricated
// prerequisite, or edits a name. No plan's EC total moves. Verified against
// prod before writing: 83 plans / 34 users on this tenant, 76 touched in the
// last 7 days — this is live student data, not demo data.
//
// One non-obvious coupling, found by the ec-math-verifier agent and very
// nearly shipped as a regression: demoting a course to "elective" is NOT
// automatically safe for the submission gate. isRemediable
// (src/lib/validation.js:281-286) forgives an unschedulable prerequisite pair
// only while BOTH sides are compulsory. Demoting AE4ASM003 alone would have
// removed that exemption for the AE4ASM106/109/506 edges and flipped 16 live
// ASM/DSS + ASM/SFS plans from an acknowledged advisory to a hard PDF-export
// block (measured against plan_courses, not estimated). Dropping those
// prerequisites — which the study guide says do not exist — is what makes the
// demotion safe, so the two halves must land together or not at all.
//
// The OTHER half (adding the 2026-2027 requirements: AE4ASM010 15 EC ASM
// core, AE4ASM521-26, AE4ASM526, AE4W32, AE4261-26, and AE4130-22 for FPP/PS)
// is NOT here and must not be folded in casually. Adding those marks ~50 of
// the 83 plans incomplete, and remapping the three retired ASM cores onto the
// single 15 EC AE4ASM010 adds +6 EC to 48 plans, pushing 37 of 80 over the
// tenant's maxTotalEC of 65 (6 are over today). That is a curriculum-year
// migration with a student-visible blast radius and needs a human decision.
//
// What changes, and why each one is safe:
//
//   Deleted by TU Delft for 2026-2027 — demoted to "elective" so they stop
//   being forced into plans, but the ROW IS KEPT so the saved plans holding
//   them still resolve to a real name and EC. Deleting the rows instead would
//   degrade those entries to a bare code worth 0 EC
//   (api/_lib/enrichPlanCourses.js:87-95) and drop students below minTotalEC.
//     AE4ASM001  core    -> elective   (48 plans hold it)
//     AE4ASM002  core    -> elective   (48 plans)
//     AE4ASM004  core    -> elective   (48 plans)
//     AE4ASM101TU-22 profile(MM) -> elective  (30 plans)
//     AE4ASM521  profile(MM) -> elective  (32 plans)
//     AE4870B    profile(SFS,SE,SF) -> elective  (14 plans)
//     AE4W13     profile(WE) -> elective  (2 plans)
//     AE4261     profile(PS) -> elective  (5 plans)
//
//   Still offered, but not where we said:
//     AE4ASM003  core(ASM) -> elective, tracks [ASM] -> [ASM,FPP,SP].
//                The guide offers it under FPP Preferred Electives and
//                Electives Space, not in ASM at all. ASM is kept in
//                tracks_codes on purpose: five ASM courses name it as a
//                prereq and 48 saved plans hold it, and for an "elective"
//                row tracks_codes only widens candidate-pool eligibility —
//                isCompulsory() never fires for type "elective"
//                (src/lib/validation.js:117-122).
//     AE4ASM005  core(ASM) -> profile(ASM; MM,DSS,SFS). The guide lists it
//                under all three ASM profile blocks, so it stays compulsory
//                for every ASM student who has picked a profile. Requirement-
//                neutral for them; the 4 ASM plans with no profile lose it.
//     AE4870A    profiles [SFS,SE,SF] -> [SFS,SF]. The guide has it under
//                SP "Profile II: Spaceflight Dynamics" and ASM "Profile III:
//                Structures for Space" only — never Space Engineering.
//
//   The SP/SE over-constraint — the biggest single error found. The guide
//   puts these four under "Profile I: Space Engineering > Choose at least 2
//   courses", i.e. pick 2 of 4. We marked all four compulsory, forcing 20 EC
//   on every SP/SE student and taking that pair's required total to 50 EC
//   against a guide figure of 24 EC. Our schema has no "choose N of M", so
//   they become electives — under-constrained rather than over-constrained,
//   which is the only safe direction against a 65 EC cap.
//     AE4900, AE4901, AE4902, AE4903  profile(SE) -> elective
//
//   Name corrections. Four had the code pointing at an entirely different
//   course (EC happened to match, so no EC check would ever have caught it):
//     ME46055  "Experimental Dynamics" -> "Engineering Dynamics"
//              (Experimental Dynamics is ME46041)
//     ME46007  "Microfluidics and Lab-on-Chip" -> "Measurement Technology"
//     ME45165  "Separation Processes, Design and Operation"
//              -> "Equipment for Heat and Mass Transfer"  (that course is CH3073)
//     AE4ASM511 "Stability & Analysis of Structures II" -> "Structural Dynamics"
//   The other 11 are the official 2026-2027 titles for courses we already had
//   right (AE4136-24, AE4301, AE4323, AE4350, AE4465, AE4ASM510, AE4316P,
//   AE4ASM505, AE4324, EE4685, TPM043A).
//
//   NOT renamed on purpose: WM0201TU, WM0203TU, WM0204TU, WM0318TN. The guide
//   publishes Dutch titles for these (they are Dutch-taught); overwriting our
//   English names with Dutch would make the UI worse, not more correct.
//
//   Fabricated prerequisites, same class as migration 0029. The 2026-2027
//   guide returns `cr_required_course: []` for every one of these; the real
//   entry requirement is BSc-level prose ("statics, strength of materials,
//   linear elastic constitutive models"), which belongs in expected_knowledge,
//   not in a machine-enforced prereqs array:
//     AE4ASM106  [AE4ASM003]            -> []
//     AE4ASM109  [AE4ASM001,AE4ASM003]  -> []
//     AE4ASM506  [AE4ASM003]            -> []
//     AE4117     [AE4ASM003]            -> []
//     AE4ASM110-22   [AE4ASM004]        -> []
//     AE4ASM101TU-22 [AE4ASM002]        -> []
//     AE4ASM524  [AE4ASM001]            -> []   (the guide's actual requirement
//                is AE4ASM526 Spacecraft Thermal Design, which this tenant does
//                not carry yet — it is part of the deferred half below)
//     AE4ASM510  [AE4ASM001,AE4ASM003]  -> [AE4ASM109]  (the guide's
//                toelatingseisen names AE4ASM109 explicitly — we had it wrong)
//   After this the catalogue contains NO prerequisite offered later than its
//   own dependent, pinned by a new test in borrowedElectives.test.js.
//
// src/data/courses.js was edited to exactly these values in the same change —
// the pattern migrations 0029/0031/0032/0033 used. The source edit alone
// changes nothing for a live student; api/courses.js reads this table.
//
// Usage (up):      node scripts/migrations/0034-tudelft-2026-2027-retire-false-requirements.js
// Usage (dry run): node scripts/migrations/0034-tudelft-2026-2027-retire-false-requirements.js --dry-run
// Usage (down):    node scripts/migrations/0034-tudelft-2026-2027-retire-false-requirements.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation and runs a post-migration validation query.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";

const SLUG = "tudelft";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-tudelft-2026-2027-retire-false-requirements.json";

// code -> the full target row state for the four fields this migration owns.
// Generated from src/data/courses.js after that file was edited, so the two
// cannot drift; kept as a literal here so the diff is auditable on its own.
const TARGET = {
  AE4ASM001: {
    name: "Design of Lightweight Structures I: Composites and Metals",
    type: "elective",
    tracksCodes: ["ASM"],
    profileCodes: [],
    prereqs: [],
  },
  AE4ASM002: {
    name: "Designing Materials with Aerospace Specific Properties",
    type: "elective",
    tracksCodes: ["ASM"],
    profileCodes: [],
    prereqs: [],
  },
  AE4ASM003: {
    name: "Linear Modelling (incl. F.E.M)",
    type: "elective",
    tracksCodes: ["ASM", "FPP", "SP"],
    profileCodes: [],
    prereqs: [],
  },
  AE4ASM004: {
    name: "Manufacturing of Aerospace Structures and Materials",
    type: "elective",
    tracksCodes: ["ASM"],
    profileCodes: [],
    prereqs: [],
  },
  AE4ASM005: {
    name: "Fatigue of Structures and Materials",
    type: "profile",
    tracksCodes: ["ASM"],
    profileCodes: ["MM", "DSS", "SFS"],
    prereqs: [],
  },
  "AE4ASM101TU-22": { name: "Polymer Science", type: "elective", tracksCodes: ["ASM"], profileCodes: [], prereqs: [] },
  "AE4ASM110-22": {
    name: "Polymer Composites Manufacturing",
    type: "profile",
    tracksCodes: ["ASM"],
    profileCodes: ["MM"],
    prereqs: [],
  },
  AE4ASM521: { name: "Additive Manufacturing", type: "elective", tracksCodes: ["ASM"], profileCodes: [], prereqs: [] },
  AE4ASM106: {
    name: "Stability and Analysis of Structures I",
    type: "profile",
    tracksCodes: ["ASM"],
    profileCodes: ["DSS", "SFS"],
    prereqs: [],
  },
  AE4ASM109: {
    name: "Mechanics and Structural Health Monitoring of Composite Structures",
    type: "profile",
    tracksCodes: ["ASM"],
    profileCodes: ["DSS"],
    prereqs: [],
  },
  AE4ASM506: {
    name: "Fundamentals of Aeroelasticity",
    type: "profile",
    tracksCodes: ["ASM", "AWE", "FPP"],
    profileCodes: ["DSS", "WE", "AD"],
    prereqs: [],
  },
  AE4ASM524: {
    name: "Spacecraft Structures Development",
    type: "profile",
    tracksCodes: ["ASM", "SP"],
    profileCodes: ["SFS"],
    prereqs: [],
  },
  AE4870A: {
    name: "Rocket Motion",
    type: "profile",
    tracksCodes: ["ASM", "SP"],
    profileCodes: ["SFS", "SF"],
    prereqs: [],
  },
  AE4870B: { name: "Re-Entry Systems", type: "elective", tracksCodes: ["ASM", "SP"], profileCodes: [], prereqs: [] },
  "AE4136-24": {
    name: "CFD 2: Discretisation Techniques",
    type: "profile",
    tracksCodes: ["AWE", "FPP"],
    profileCodes: ["AERO"],
    prereqs: ["AE4202"],
  },
  AE4W13: {
    name: "Site Conditions for Wind Turbine Design",
    type: "elective",
    tracksCodes: ["AWE"],
    profileCodes: [],
    prereqs: [],
  },
  AE4301: {
    name: "Automatic Flight Control System Design",
    type: "profile",
    tracksCodes: ["CO"],
    profileCodes: ["CS"],
    prereqs: [],
  },
  AE4261: { name: "Internal Flows", type: "elective", tracksCodes: ["FPP"], profileCodes: [], prereqs: ["AE4140"] },
  AE4901: {
    name: "Spacecraft Power & Data Handling",
    type: "elective",
    tracksCodes: ["SP"],
    profileCodes: [],
    prereqs: [],
  },
  AE4902: {
    name: "Attitude and Orbit Control",
    type: "elective",
    tracksCodes: ["SP"],
    profileCodes: [],
    prereqs: ["AE4874-I"],
  },
  AE4903: { name: "Space Propulsion", type: "elective", tracksCodes: ["SP"], profileCodes: [], prereqs: [] },
  AE4117: {
    name: "Fluid-Structure Interaction",
    type: "elective",
    tracksCodes: ["ASM", "AWE"],
    profileCodes: [],
    prereqs: [],
  },
  AE4323: {
    name: "Real-time Distributed Flight and Space Simulation",
    type: "elective",
    tracksCodes: ["CO"],
    profileCodes: [],
    prereqs: [],
  },
  AE4350: {
    name: "Bio-inspired Intelligence and learning for Aerospace Applications",
    type: "elective",
    tracksCodes: ["ASM", "CO", "FPP", "SP"],
    profileCodes: [],
    prereqs: [],
  },
  AE4465: {
    name: "Maintenance Modelling and Analysis",
    type: "elective",
    tracksCodes: [],
    profileCodes: [],
    prereqs: [],
  },
  AE4ASM510: {
    name: "Design and Analysis of Composite Structures",
    type: "elective",
    tracksCodes: ["ASM"],
    profileCodes: [],
    prereqs: ["AE4ASM109"],
  },
  AE4ASM511: {
    name: "Structural Dynamics",
    type: "elective",
    tracksCodes: ["ASM"],
    profileCodes: [],
    prereqs: ["AE4ASM106"],
  },
  AE4316P: {
    name: "Advanced Topics in Aerospace Human-Machine Systems",
    type: "elective",
    tracksCodes: ["CO"],
    profileCodes: [],
    prereqs: ["AE4316"],
  },
  AE4ASM505: {
    name: "Non-linear Modelling (using F.E.M.)",
    type: "elective",
    tracksCodes: ["ASM"],
    profileCodes: [],
    prereqs: [],
  },
  AE4324: {
    name: "Physical Interaction for Aerial and Space Robots",
    type: "elective",
    tracksCodes: [],
    profileCodes: [],
    prereqs: [],
  },
  AE4900: { name: "Spacecraft Communications", type: "elective", tracksCodes: ["SP"], profileCodes: [], prereqs: [] },
  TPM043A: {
    name: "Resilience of socio-technical-environmental systems",
    type: "elective",
    tracksCodes: [],
    profileCodes: [],
    prereqs: [],
  },
  ME46055: { name: "Engineering Dynamics", type: "elective", tracksCodes: [], profileCodes: [], prereqs: [] },
  ME46007: { name: "Measurement Technology", type: "elective", tracksCodes: [], profileCodes: [], prereqs: [] },
  ME45165: {
    name: "Equipment for Heat and Mass Transfer",
    type: "elective",
    tracksCodes: [],
    profileCodes: [],
    prereqs: [],
  },
  EE4685: { name: "Bayesian Machine Learning", type: "elective", tracksCodes: ["SP"], profileCodes: [], prereqs: [] },
};
const CODES = Object.keys(TARGET);

// No row here may end up MORE constrained than it started: "elective" is
// looser than "profile", which is looser than "core". The only type that may
// tighten is AE4ASM005 (core -> profile), which stays compulsory for all
// three ASM profiles and so requires nothing new of any student who has
// picked one. Anything else tightening means the table was mis-edited.
const LOOSENESS = { core: 0, profile: 1, elective: 2 };
const ALLOWED_TIGHTENING = new Set(["AE4ASM005"]);

async function tenantId(db) {
  const [t] = await db.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  return t?.id ?? null;
}

function affectedRows(db, tid) {
  return db
    .select({
      id: schema.courses.id,
      code: schema.courses.code,
      name: schema.courses.name,
      type: schema.courses.type,
      tracksCodes: schema.courses.tracksCodes,
      profileCodes: schema.courses.profileCodes,
      prereqs: schema.courses.prereqs,
    })
    .from(schema.courses)
    .where(and(eq(schema.courses.tenantId, tid), inArray(schema.courses.code, CODES)));
}

const matches = (row) => {
  const want = TARGET[row.code];
  return (
    row.name === want.name &&
    row.type === want.type &&
    JSON.stringify(row.tracksCodes) === JSON.stringify(want.tracksCodes) &&
    JSON.stringify(row.profileCodes) === JSON.stringify(want.profileCodes) &&
    JSON.stringify(row.prereqs) === JSON.stringify(want.prereqs)
  );
};

const describe = (r) =>
  `${r.code.padEnd(15)} type=${String(r.type).padEnd(8)} tracks=${JSON.stringify(r.tracksCodes)} profiles=${JSON.stringify(r.profileCodes)} prereqs=${JSON.stringify(r.prereqs)} name="${r.name}"`;

async function up({ dryRun = false } = {}) {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0034] current_database():", dbNameRows.rows[0]);

  const tid = await tenantId(db);
  if (!tid) {
    console.warn(`[migration 0034] no tenant row for slug="${SLUG}" — nothing to do`);
    return;
  }

  const before = await affectedRows(db, tid);
  if (before.length === 0) {
    console.warn("[migration 0034] none of the target course codes exist for this tenant — nothing to do");
    return;
  }
  const absent = CODES.filter((c) => !before.some((r) => r.code === c));
  if (absent.length > 0)
    console.warn("[migration 0034] codes not present in this tenant (skipped):", absent.join(", "));

  console.log("[migration 0034] before:");
  for (const r of [...before].sort((a, b) => a.code.localeCompare(b.code))) console.log(`  ${describe(r)}`);

  // Guard: refuse to run if any row would become more constrained than it is
  // now. This migration's entire safety argument is that it only ever removes
  // requirements.
  const tightened = before.filter(
    (r) => !ALLOWED_TIGHTENING.has(r.code) && LOOSENESS[TARGET[r.code].type] < LOOSENESS[r.type]
  );
  if (tightened.length > 0)
    throw new Error(
      `[migration 0034] refusing to run — these rows would become MORE constrained: ${tightened
        .map((r) => `${r.code}(${r.type}->${TARGET[r.code].type})`)
        .join(", ")}`
    );

  const toChange = before.filter((r) => !matches(r));
  if (toChange.length === 0) {
    console.log("[migration 0034] every row already matches — already applied");
    return;
  }
  console.log(`[migration 0034] rows to update: ${toChange.length}`);

  if (dryRun) {
    console.log("[migration 0034] --dry-run: nothing written");
    return;
  }

  if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
  const backupPath = resolve(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(backupPath, JSON.stringify({ slug: SLUG, rows: before }, null, 2));
  console.log("[migration 0034] backup written:", backupPath);

  // Single statement covering every matched row: the neon-http driver has no
  // transaction support (`db.transaction()` throws). The `is distinct from`
  // arms make a re-run a no-op.
  await db.execute(sql`
    update courses c
    set name = v.name,
        type = v.type::course_type,
        tracks_codes = v.tracks,
        profile_codes = v.profiles,
        prereqs = v.prereqs
    from (values ${sql.join(
      toChange.map(
        (r) =>
          sql`(${r.id}::int, ${TARGET[r.code].name}::text, ${TARGET[r.code].type}::text, ${JSON.stringify(TARGET[r.code].tracksCodes)}::jsonb, ${JSON.stringify(TARGET[r.code].profileCodes)}::jsonb, ${JSON.stringify(TARGET[r.code].prereqs)}::jsonb)`
      ),
      sql`, `
    )}) as v(id, name, type, tracks, profiles, prereqs)
    where c.id = v.id
      and c.tenant_id = ${tid}
      and (c.name is distinct from v.name
        or c.type::text is distinct from v.type
        or c.tracks_codes is distinct from v.tracks
        or c.profile_codes is distinct from v.profiles
        or c.prereqs is distinct from v.prereqs)
  `);

  const after = await affectedRows(db, tid);
  console.log("[migration 0034] after:");
  for (const r of [...after].sort((a, b) => a.code.localeCompare(b.code))) console.log(`  ${describe(r)}`);

  const stillWrong = after.filter((r) => !matches(r));
  if (stillWrong.length > 0)
    throw new Error(`[migration 0034] validation FAILED — did not take: ${stillWrong.map((r) => r.code).join(", ")}`);

  // Post-migration validation query: nothing on this tenant may still be
  // compulsory under a code TU Delft deleted for 2026-2027.
  const retired = ["AE4ASM001", "AE4ASM002", "AE4ASM004", "AE4ASM101TU-22", "AE4ASM521", "AE4870B", "AE4W13", "AE4261"];
  const check = await db.execute(sql`
    select code, type from courses
    where tenant_id = ${tid} and code in (${sql.join(
      retired.map((c) => sql`${c}`),
      sql`, `
    )}) and type <> 'elective'
  `);
  console.log("[migration 0034] validation — retired codes still compulsory:", check.rows);
  if (check.rows.length > 0) throw new Error("[migration 0034] validation FAILED — a retired code is still compulsory");

  console.log(`[migration 0034] done — corrected ${toChange.length} courses against the 2026-2027 study guide`);
}

async function down() {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0034] current_database():", dbNameRows.rows[0]);

  if (!existsSync(BACKUP_DIR)) throw new Error("[migration 0034] no backups directory — refusing to guess prior state");
  const dumps = readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith(BACKUP_SUFFIX))
    .sort();
  if (dumps.length === 0) throw new Error("[migration 0034] no backup dump found — refusing to guess prior state");

  const path = resolve(BACKUP_DIR, dumps[dumps.length - 1]);
  const { rows } = JSON.parse(readFileSync(path, "utf8"));
  console.log("[migration 0034] restoring from:", path);

  // Resolved before the restore, not after: the UPDATE below scopes on it.
  // courses.id is a global serial PK and the ids come from a tenant-scoped
  // dump, so this is defence in depth rather than a live exposure — but it
  // keeps down() symmetric with up(), which filters the same way.
  const tid = await tenantId(db);
  if (!tid) throw new Error(`[migration 0034] no tenant row for slug="${SLUG}" — refusing to restore`);

  await db.execute(sql`
    update courses c
    set name = v.name,
        type = v.type::course_type,
        tracks_codes = v.tracks,
        profile_codes = v.profiles,
        prereqs = v.prereqs
    from (values ${sql.join(
      rows.map(
        (r) =>
          sql`(${r.id}::int, ${r.name}::text, ${r.type}::text, ${JSON.stringify(r.tracksCodes)}::jsonb, ${JSON.stringify(r.profileCodes)}::jsonb, ${JSON.stringify(r.prereqs)}::jsonb)`
      ),
      sql`, `
    )}) as v(id, name, type, tracks, profiles, prereqs)
    where c.id = v.id
      and c.tenant_id = ${tid}
  `);

  const after = await affectedRows(db, tid);
  console.log("[migration 0034] after restore:");
  for (const r of [...after].sort((a, b) => a.code.localeCompare(b.code))) console.log(`  ${describe(r)}`);

  const want = new Map(
    rows.map((r) => [r.id, JSON.stringify([r.name, r.type, r.tracksCodes, r.profileCodes, r.prereqs])])
  );
  const mismatched = after.filter(
    (r) =>
      want.has(r.id) && JSON.stringify([r.name, r.type, r.tracksCodes, r.profileCodes, r.prereqs]) !== want.get(r.id)
  );
  if (mismatched.length > 0)
    throw new Error(
      `[migration 0034] restore FAILED — rows differ from the dump: ${mismatched.map((r) => r.code).join(", ")}`
    );
  console.log("[migration 0034] restore verified against the dump");
}

const isDown = process.argv.includes("--down");
const isDryRun = process.argv.includes("--dry-run");

(isDown ? down() : up({ dryRun: isDryRun })).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
