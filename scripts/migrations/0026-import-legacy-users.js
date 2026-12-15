#!/usr/bin/env node
// Import the six students stranded in the PREVIOUS production database.
//
// Background. Production moved from Neon project `neon-byzantium-queen`
// (`ep-young-fog-as56l8db`, c-4.eu-central-1) to `example-branch`
// (`ep-prod-example`, c-5.eu-central-1) on 2026-08-17. The new database
// was seeded from a snapshot that predates most of the traffic, so six real
// people who signed up between 2026-06-28 and 2026-08-12 — plus their plans,
// two submitted plans and 120 events — exist only in the old database.
//
// Both databases share ONE Clerk instance: the accounts that appear in both
// carry byte-identical `clerk_id` values (e.g. `user_3Dz9XTd…`). That is what
// makes this import worth doing rather than cosmetic — the imported users can
// sign in and find their plan waiting, instead of being dead rows.
//
// Tenant ids line up across both databases (1 = tudelft, 2 = tum), verified
// 2026-08-29, so no remapping is needed. `users`, `plans` and `submissions`
// are keyed by random UUIDs, so nothing here can collide with or overwrite a
// row production already has.
//
// DELIBERATELY NOT IMPORTED: the founder's own 41 extra plans and 5 extra
// submissions that also exist only in the old database. They are testing
// artefacts and re-importing them would distort the pilot's baseline numbers.
// Founder decision, 2026-08-29.
//
// PERSONAL DATA: this file stores six Clerk user ids and nothing else. Names,
// emails, plans and events are read live from the old database at run time and
// never written to the repo. Do not "simplify" this by inlining a data dump.
//
// Usage (up):   node scripts/migrations/0026-import-legacy-users.js
// Usage (down): node scripts/migrations/0026-import-legacy-users.js --down
//
// Requires TWO connection strings:
//   DATABASE_URL        — the target (production)
//   LEGACY_DATABASE_URL — the old database to read from. `.env.local` carries
//                         it as OLD_DB_B; either name is accepted.
//
// Follows /db-run discipline: prints `select current_database()` for BOTH ends
// before any mutation, wraps each side in a single transaction, and prints a
// post-migration validation query. The Neon HTTP driver has no interactive
// transactions, so this uses the driver's own `sql.transaction([...])` batch —
// one round trip, all-or-nothing.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { neon } from "@neondatabase/serverless";

const TAG = "[migration 0026]";

// The six accounts present in the old database and absent from production.
// Full ids, not prefixes: `like 'user_3HD%'` matches TWO different people
// (`user_3HDXCae…` who is already in production, and `user_3HDbQK3…` who is
// not), so a prefix match here would silently import the wrong set.
const LEGACY_CLERK_IDS = [
  "user_3FofnTNuggmNMZVvFgQpPP8rwAw",
  "user_3G7WdopEaxjjpVZKWEGGmo4i2PX",
  "user_3HDbQK3QXRAVKFQCsqwFu1ejJug",
  "user_3HUkJqCo1d1ChSHPfVgj4tMyW2o",
  "user_3HaBtP3bF09OLGH8X6QeLNc6nvd",
  "user_3HrNpgv71eyfWTzz8h3IXLwpwkc",
];

// column -> SQL cast. Anything not listed is sent untyped and inferred.
// The enums (role, plan_variant, submission_status) and jsonb columns MUST be
// cast explicitly or Postgres rejects the parameterised insert.
const TABLES = {
  users: {
    cols: ["id", "clerk_id", "email", "name", "created_at"],
    casts: { id: "uuid", created_at: "timestamp" },
    conflict: "on conflict do nothing",
  },
  memberships: {
    cols: ["user_id", "tenant_id", "role", "created_at", "track_code"],
    casts: { user_id: "uuid", tenant_id: "int", role: "role", created_at: "timestamp" },
    conflict: "on conflict do nothing",
  },
  plans: {
    cols: [
      "id",
      "user_id",
      "tenant_id",
      "track_code",
      "profile_code",
      "name",
      "active_variant",
      "interests",
      "ambitions",
      "skills",
      "state",
      "created_at",
      "updated_at",
      "ambition_code",
      "ambition_detail",
      "ics_token",
    ],
    casts: {
      id: "uuid",
      user_id: "uuid",
      tenant_id: "int",
      active_variant: "plan_variant",
      state: "jsonb",
      created_at: "timestamp",
      updated_at: "timestamp",
    },
    conflict: "on conflict do nothing",
  },
  // `id` is omitted on purpose for plan_courses and events: both are serial
  // columns, so letting the target generate them keeps the sequences honest.
  plan_courses: {
    cols: ["plan_id", "course_code", "variant", "assigned_q", "display_type", "note"],
    casts: { plan_id: "uuid", variant: "plan_variant", assigned_q: "int" },
    conflict: "",
  },
  submissions: {
    cols: [
      "id",
      "plan_id",
      "user_id",
      "tenant_id",
      "track_code",
      "status",
      "reviewer_id",
      "decision_note",
      "comments",
      "submitted_at",
      "decided_at",
      "snapshot_courses",
    ],
    casts: {
      id: "uuid",
      plan_id: "uuid",
      user_id: "uuid",
      tenant_id: "int",
      status: "submission_status",
      reviewer_id: "uuid",
      comments: "jsonb",
      submitted_at: "timestamp",
      decided_at: "timestamp",
      snapshot_courses: "jsonb",
    },
    conflict: "on conflict do nothing",
  },
  events: {
    // `session_id` exists in production but not in the old database (migration
    // 0025), so it is left NULL — correct, these events predate session tracking.
    cols: ["tenant_id", "user_id", "type", "payload", "created_at", "anon_id", "first_session_at"],
    casts: {
      tenant_id: "int",
      user_id: "uuid",
      payload: "jsonb",
      created_at: "timestamp",
      first_session_at: "timestamp",
    },
    conflict: "",
  },
};

function serialise(value, cast) {
  if (value === null || value === undefined) return null;
  if (cast === "jsonb") return typeof value === "string" ? value : JSON.stringify(value);
  if (value instanceof Date) return value.toISOString();
  return value;
}

function buildInsert(table, rows) {
  const { cols, casts, conflict } = TABLES[table];
  const params = [];
  const tuples = rows.map((row) => {
    const placeholders = cols.map((col) => {
      params.push(serialise(row[col], casts[col]));
      return casts[col] ? `$${params.length}::${casts[col]}` : `$${params.length}`;
    });
    return `(${placeholders.join(", ")})`;
  });
  const text = `insert into ${table} (${cols.join(", ")}) values ${tuples.join(", ")} ${conflict}`.trim();
  return { text, params };
}

function requireEnv(name, fallback) {
  const value = process.env[name] || (fallback ? process.env[fallback] : null);
  if (!value) {
    throw new Error(
      `${name} is not set${fallback ? ` (nor ${fallback})` : ""}. ` +
        "This migration reads from the old database and writes to the new one; it needs both."
    );
  }
  return value;
}

async function up() {
  const target = neon(requireEnv("DATABASE_URL"));
  const legacy = neon(requireEnv("LEGACY_DATABASE_URL", "OLD_DB_B"));

  console.log(`${TAG} target   current_database():`, (await target("select current_database()"))[0]);
  console.log(`${TAG} legacy   current_database():`, (await legacy("select current_database()"))[0]);

  // Idempotency gate. Import only the accounts production does not already
  // have; a second run of this migration is then a no-op rather than a
  // duplicate of every event and plan_course row (both have generated ids and
  // so cannot be deduplicated by `on conflict`).
  const already = await target("select clerk_id from users where clerk_id = any($1::text[])", [LEGACY_CLERK_IDS]);
  const have = new Set(already.map((r) => r.clerk_id));
  const wanted = LEGACY_CLERK_IDS.filter((id) => !have.has(id));

  console.log(`${TAG} ${have.size} of ${LEGACY_CLERK_IDS.length} already present; importing ${wanted.length}`);
  if (wanted.length === 0) {
    console.log(`${TAG} nothing to do`);
    return;
  }

  const users = await legacy("select * from users where clerk_id = any($1::text[])", [wanted]);
  if (users.length !== wanted.length) {
    throw new Error(`${TAG} expected ${wanted.length} users in the legacy database, found ${users.length}`);
  }
  const userIds = users.map((u) => u.id);

  const memberships = await legacy("select * from memberships where user_id = any($1::uuid[])", [userIds]);
  const plans = await legacy("select * from plans where user_id = any($1::uuid[])", [userIds]);
  const planIds = plans.map((p) => p.id);
  const planCourses = planIds.length
    ? await legacy("select * from plan_courses where plan_id = any($1::uuid[]) order by id", [planIds])
    : [];
  const submissions = await legacy("select * from submissions where user_id = any($1::uuid[])", [userIds]);
  const events = await legacy("select * from events where user_id = any($1::uuid[]) order by created_at", [userIds]);

  // Tenant scoping check. Every child row must belong to a tenant that exists
  // in the target, or the insert would create an orphan pointing at a tenant
  // id that means something different here.
  const tenantIds = [
    ...new Set([...memberships, ...plans, ...submissions, ...events].map((r) => r.tenant_id).filter((t) => t != null)),
  ];
  const known = await target("select id from tenants where id = any($1::int[])", [tenantIds]);
  const missing = tenantIds.filter((t) => !known.some((k) => k.id === t));
  if (missing.length > 0) {
    throw new Error(`${TAG} legacy rows reference tenant ids absent from the target: ${missing.join(", ")}`);
  }

  console.log(
    `${TAG} importing users=${users.length} memberships=${memberships.length} plans=${plans.length} ` +
      `plan_courses=${planCourses.length} submissions=${submissions.length} events=${events.length}`
  );

  // Parent-before-child order matters: every statement below has a foreign key
  // into the one above it.
  const batch = [];
  const push = (table, rows) => {
    if (rows.length === 0) return;
    const { text, params } = buildInsert(table, rows);
    batch.push(target(text, params));
  };
  push("users", users);
  push("memberships", memberships);
  push("plans", plans);
  push("plan_courses", planCourses);
  push("submissions", submissions);
  push("events", events);

  await target.transaction(batch);
  console.log(`${TAG} inserted`);

  await report(target, "post-migration validation");
}

async function down() {
  const target = neon(requireEnv("DATABASE_URL"));

  console.log(`${TAG} down target current_database():`, (await target("select current_database()"))[0]);

  // CAVEAT, read before running. This removes every row belonging to these six
  // accounts, including anything they create AFTER the import — if a student
  // signs in and edits their plan, rolling back destroys that edit too. It is
  // a true reversal of the import only while nobody has touched the accounts.
  await target.transaction([
    target(`delete from events where user_id in (select id from users where clerk_id = any($1::text[]))`, [
      LEGACY_CLERK_IDS,
    ]),
    target(`delete from submissions where user_id in (select id from users where clerk_id = any($1::text[]))`, [
      LEGACY_CLERK_IDS,
    ]),
    target(
      `delete from plan_courses where plan_id in (
         select p.id from plans p join users u on u.id = p.user_id where u.clerk_id = any($1::text[]))`,
      [LEGACY_CLERK_IDS]
    ),
    target(`delete from plans where user_id in (select id from users where clerk_id = any($1::text[]))`, [
      LEGACY_CLERK_IDS,
    ]),
    target(`delete from memberships where user_id in (select id from users where clerk_id = any($1::text[]))`, [
      LEGACY_CLERK_IDS,
    ]),
    target(`delete from users where clerk_id = any($1::text[])`, [LEGACY_CLERK_IDS]),
  ]);
  console.log(`${TAG} down: deleted the imported accounts and everything hanging off them`);

  await report(target, "down post-migration validation (all counts should be 0)");
}

async function report(target, label) {
  const rows = await target(
    `select
       (select count(*) from users u where u.clerk_id = any($1::text[])) as users,
       (select count(*) from memberships m join users u on u.id = m.user_id where u.clerk_id = any($1::text[])) as memberships,
       (select count(*) from plans p join users u on u.id = p.user_id where u.clerk_id = any($1::text[])) as plans,
       (select count(*) from plan_courses pc join plans p on p.id = pc.plan_id join users u on u.id = p.user_id
         where u.clerk_id = any($1::text[])) as plan_courses,
       (select count(*) from submissions s join users u on u.id = s.user_id where u.clerk_id = any($1::text[])) as submissions,
       (select count(*) from events e join users u on u.id = e.user_id where u.clerk_id = any($1::text[])) as events`,
    [LEGACY_CLERK_IDS]
  );
  console.log(`${TAG} ${label}:`);
  console.log(JSON.stringify(rows[0], null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`${TAG} failed:`, err);
    process.exit(1);
  });
