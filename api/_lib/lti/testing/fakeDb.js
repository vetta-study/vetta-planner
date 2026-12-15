// An in-memory stand-in for exactly the SQL the LTI modules issue — not a SQL
// engine (same approach as api/_lib/sso/testing/fakeDb.js). Statements are
// rendered with drizzle's PgDialect and routed on their normalised text. It
// honours what the tests are about: migration 0072's unique constraints and
// composite tenant FKs, single-use consumption and expiry against a
// controllable clock. An unknown statement throws.

import { PgDialect } from "drizzle-orm/pg-core";

const dialect = new PgDialect();

function render(q) {
  const { sql, params } = dialect.sqlToQuery(q);
  return { text: sql.replace(/\s+/g, " ").trim().toLowerCase(), params };
}

export function platformFixture(over = {}) {
  return {
    id: 1,
    tenant_id: 3,
    slug: "tum-moodle",
    status: "live",
    is_test: false,
    display_name: { en: "TUM Moodle", de: "TUM-Moodle" },
    issuer: "https://moodle.fixture.example.test",
    client_id: "client-abc",
    deployment_ids: ["1"],
    auth_login_url: "https://moodle.fixture.example.test/mod/lti/auth.php",
    jwks_url: "https://moodle.fixture.example.test/mod/lti/certs.php",
    frame_origins: ["https://moodle.fixture.example.test"],
    allowed_email_domains: ["tum.de"],
    link_by_email: true,
    ...over,
  };
}

function platformRoutes(state) {
  const joined = (p) => {
    const t = state.tenants.find((x) => x.id === p.tenant_id);
    return { ...p, tenant_slug: t?.slug, tenant_flags: t?.feature_flags ?? {}, tenant_branding: t?.branding ?? {} };
  };
  return [
    [
      /^select p\.id, .* from lti_platforms p join tenants t on t\.id = p\.tenant_id where p\.issuer = \$1 and p\.client_id = \$2 order by p\.id limit 20$/,
      ([iss, cid]) => state.platforms.filter((p) => p.issuer === iss && p.client_id === cid).map(joined),
    ],
    [
      /^select p\.id, .* from lti_platforms p join tenants t on t\.id = p\.tenant_id where p\.issuer = \$1 order by p\.id limit 20$/,
      ([iss]) =>
        state.platforms
          .filter((p) => p.issuer === iss)
          .slice(0, 20)
          .map(joined),
    ],
    [
      /^select p\.id, .* from lti_platforms p join tenants t on t\.id = p\.tenant_id where p\.id = \$1 and p\.tenant_id = \$2 limit 1$/,
      ([id, tenantId]) => state.platforms.filter((p) => p.id === id && p.tenant_id === tenantId).map(joined),
    ],
  ];
}

function transactionRoutes(state) {
  const live = (t) => !t.consumed_at && t.expires_at > state.now;
  const withSlug = (t) => ({ ...t, tenant_slug: state.tenants.find((x) => x.id === t.tenant_id)?.slug ?? null });
  return [
    [
      /^insert into lti_transactions/,
      (p) => {
        const [
          hash,
          kind,
          tenantId,
          platformId,
          nonceHash,
          userId,
          pHash,
          eHash,
          kVer,
          pHashes,
          returnTo,
          dlUrl,
          dlData,
          depId,
          ttl,
        ] = p;
        const subjectHashes = pHashes == null ? null : JSON.parse(pHashes);
        if (subjectHashes != null && !Array.isArray(subjectHashes)) {
          throw new Error('violates check constraint "lti_transactions_pending_subject_hashes_check"');
        }
        if (kVer != null && !(kVer >= 1)) {
          throw new Error('violates check constraint "lti_transactions_pending_key_version_check"');
        }
        if (eHash != null && !/^[0-9a-f]{64}$/.test(eHash)) {
          throw new Error('violates check constraint "lti_transactions_pending_email_hash_check"');
        }
        if (!state.platforms.some((x) => x.id === platformId && x.tenant_id === tenantId)) {
          throw new Error('violates foreign key constraint "lti_transactions_platform_fk"');
        }
        state.transactions.push({
          state_hash: hash,
          kind,
          tenant_id: tenantId,
          platform_id: platformId,
          nonce_hash: nonceHash,
          user_id: userId,
          pending_subject_hash: pHash,
          pending_email_hash: eHash,
          pending_key_version: kVer,
          pending_subject_hashes: subjectHashes,
          return_to: returnTo,
          deep_link_return_url: dlUrl,
          deep_link_data: dlData,
          deployment_id: depId,
          created_at: state.now,
          expires_at: state.now + ttl * 1000,
          consumed_at: null,
        });
        return [];
      },
    ],
    [
      /^update lti_transactions set consumed_at = now\(\) where state_hash = \$1 and kind = \$2 and consumed_at is null and expires_at > now\(\) returning/,
      ([hash, kind]) => {
        const t = state.transactions.find((x) => x.state_hash === hash && x.kind === kind && live(x));
        if (!t) return [];
        t.consumed_at = state.now;
        return [withSlug(t)];
      },
    ],
    [
      /^update lti_transactions set expires_at = now\(\) \+ make_interval\(secs => \$1\) where state_hash = \$2 and kind = \$3 and consumed_at is null and expires_at > now\(\) and expires_at < created_at \+ make_interval\(secs => \$4\) returning state_hash$/,
      ([ttl, hash, kind, ttl2]) => {
        const t = state.transactions.find(
          (x) => x.state_hash === hash && x.kind === kind && live(x) && x.expires_at < x.created_at + ttl2 * 1000
        );
        if (!t) return [];
        t.expires_at = state.now + ttl * 1000;
        return [{ state_hash: t.state_hash }];
      },
    ],
    [
      /^select tenant_id, platform_id, .* from lti_transactions where state_hash = \$1 and kind = \$2 and consumed_at is null and expires_at > now\(\) limit 1$/,
      ([hash, kind]) =>
        state.transactions.filter((x) => x.state_hash === hash && x.kind === kind && live(x)).map(withSlug),
    ],
    [
      /^select tenant_id, platform_id from lti_transactions where state_hash = \$1 and kind = \$2 limit 1$/,
      ([hash, kind]) =>
        state.transactions
          .filter((x) => x.state_hash === hash && x.kind === kind)
          .map((t) => ({ tenant_id: t.tenant_id, platform_id: t.platform_id })),
    ],
    [
      /^delete from lti_transactions where state_hash in/,
      () => {
        state.transactions = state.transactions.filter((t) => !(t.expires_at < state.now - 86_400_000));
        return [];
      },
    ],
  ];
}

function identityRoutes(state) {
  let nextId = 1;
  return [
    [
      /^select id, user_id, subject_key_version, linked_via, subject_hash from lti_identities where tenant_id = \$1 and platform_id = \$2 and subject_hash in/,
      ([tenantId, platformId, ...hashes]) =>
        state.identities
          .filter((i) => i.tenant_id === tenantId && i.platform_id === platformId && hashes.includes(i.subject_hash))
          .slice(0, 1),
    ],
    [
      /^update lti_identities set linked_via = 'signin' where tenant_id = \$1 and platform_id = \$2 and subject_hash = \$3 and user_id = \$4 and linked_via <> 'signin' returning id$/,
      ([tenantId, platformId, hash, userId]) => {
        const row = state.identities.find(
          (i) =>
            i.tenant_id === tenantId &&
            i.platform_id === platformId &&
            i.subject_hash === hash &&
            i.user_id === userId &&
            i.linked_via !== "signin"
        );
        if (!row) return [];
        row.linked_via = "signin";
        return [{ id: row.id }];
      },
    ],
    [
      /^update lti_identities set last_launch_at = now\(\)/,
      (p) => {
        const [id, tenantId] = p.slice(-2);
        const row = state.identities.find((i) => i.id === id && i.tenant_id === tenantId);
        if (row) row.last_launch_at = state.now;
        if (row && p.length === 4) [row.subject_hash, row.subject_key_version] = p;
        return [];
      },
    ],
    [
      /^insert into lti_identities .* on conflict do nothing returning id$/,
      ([tenantId, platformId, userId, hash, version, linkedVia]) => {
        if (!["email", "signin"].includes(linkedVia)) {
          throw new Error('violates check constraint "lti_identities_linked_via_check"');
        }
        if (!state.platforms.some((p) => p.id === platformId && p.tenant_id === tenantId)) {
          throw new Error('violates foreign key constraint "lti_identities_platform_fk"');
        }
        const clash = state.identities.some(
          (i) => i.platform_id === platformId && (i.subject_hash === hash || i.user_id === userId)
        );
        if (clash) return [];
        const row = { id: nextId++, tenant_id: tenantId, platform_id: platformId, user_id: userId, subject_hash: hash };
        state.identities.push({
          ...row,
          subject_key_version: version,
          linked_via: linkedVia,
          last_launch_at: state.now,
        });
        return [{ id: row.id }];
      },
    ],
    [
      /^select subject_hash, subject_key_version, linked_via from lti_identities where tenant_id = \$1 and platform_id = \$2 and user_id = \$3 limit 1$/,
      ([tenantId, platformId, userId]) =>
        state.identities
          .filter((i) => i.tenant_id === tenantId && i.platform_id === platformId && i.user_id === userId)
          .map((i) => ({
            subject_hash: i.subject_hash,
            subject_key_version: i.subject_key_version,
            linked_via: i.linked_via,
          })),
    ],
    [
      /^select user_id from lti_identities where tenant_id = \$1 and platform_id = \$2 and subject_hash = \$3 limit 1$/,
      ([tenantId, platformId, hash]) =>
        state.identities
          .filter((i) => i.tenant_id === tenantId && i.platform_id === platformId && i.subject_hash === hash)
          .map((i) => ({ user_id: i.user_id })),
    ],
  ];
}

function userAndCourseRoutes(state) {
  const member = (userId, tenantId) => state.memberships.some((m) => m.user_id === userId && m.tenant_id === tenantId);
  return [
    [
      /^select id, clerk_id from users where lower\(email\) = \$1 and email <> '' limit 2$/,
      ([mail]) => state.users.filter((u) => u.email && u.email.toLowerCase() === mail).slice(0, 2),
    ],
    [
      /^select email, clerk_id from users where id = \$1 limit 1$/,
      ([userId]) => state.users.filter((u) => u.id === userId).map((u) => ({ email: u.email, clerk_id: u.clerk_id })),
    ],
    [
      /^select 1 as ok from memberships where tenant_id = \$1 and user_id = \$2 limit 1$/,
      ([tenantId, userId]) => (member(userId, tenantId) ? [{ ok: 1 }] : []),
    ],
    [
      /^select tenant_id, role from memberships where user_id = \$1$/,
      ([userId]) =>
        state.memberships
          .filter((m) => m.user_id === userId)
          .map((m) => ({ tenant_id: m.tenant_id, role: m.role ?? "student" })),
    ],
    [
      /^select u\.clerk_id from users u join memberships m on m\.user_id = u\.id where u\.id = \$1 and m\.tenant_id = \$2 limit 1$/,
      ([userId, tenantId]) =>
        state.users.filter((u) => u.id === userId && member(u.id, tenantId)).map((u) => ({ clerk_id: u.clerk_id })),
    ],
    [
      /^select code, name from courses where tenant_id = \$1 and code = \$2 limit 1$/,
      ([tenantId, code]) => state.courses.filter((c) => c.tenant_id === tenantId && c.code === code),
    ],
    [
      /^select code, name from courses where tenant_id = \$1 order by code limit \$2$/,
      ([tenantId, limit]) =>
        state.courses
          .filter((c) => c.tenant_id === tenantId)
          .sort((a, b) => a.code.localeCompare(b.code))
          .slice(0, limit),
    ],
  ];
}

export function makeFakeLtiDb() {
  const state = {
    now: Date.now(),
    tenants: [],
    users: [],
    memberships: [],
    courses: [],
    platforms: [],
    identities: [],
    transactions: [],
    log: [],
  };
  const routes = [
    ...platformRoutes(state),
    ...transactionRoutes(state),
    ...identityRoutes(state),
    ...userAndCourseRoutes(state),
  ];
  function run(q) {
    const { text, params } = render(q);
    state.log.push({ text, params });
    const route = routes.find(([re]) => re.test(text));
    if (!route) throw new Error(`fakeLtiDb: no route for: ${text}`);
    return { rows: route[1](params) };
  }
  return { state, execute: async (q) => run(q) };
}
