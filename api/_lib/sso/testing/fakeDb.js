// An in-memory stand-in for exactly the SQL the SSO modules issue — not a SQL
// engine. Each statement is rendered with drizzle's real PgDialect and routed
// on its normalised text; parameters are read positionally. It honours what the
// tests are about: the unique constraints of migration 0051, the composite
// tenant FKs, single-use consumption, expiry against a controllable clock, and
// db.batch() atomicity (all or nothing). An unknown statement throws, so a
// query added without a matching route fails loudly instead of returning [].

import { PgDialect } from "drizzle-orm/pg-core";

const dialect = new PgDialect();

function render(q) {
  const { sql, params } = dialect.sqlToQuery(q);
  return { text: sql.replace(/\s+/g, " ").trim().toLowerCase(), params };
}

class UniqueViolation extends Error {
  constructor(constraint) {
    super(`duplicate key value violates unique constraint "${constraint}"`);
    this.code = "23505";
  }
}

export function makeFakeDb() {
  const state = {
    now: Date.now(),
    tenants: [],
    users: [],
    memberships: [],
    providers: [],
    identities: [],
    transactions: [],
    log: [],
    failNextBatch: null,
  };
  let nextIdentityId = 1;

  const providerRow = (p) => ({ ...p });
  const live = (t) => !t.consumed_at && t.expires_at > state.now;

  function insertIdentity([tenantId, providerId, userId, hash, version, linkedVia, affJson], { onConflictNothing }) {
    if (!state.providers.some((p) => p.id === providerId && p.tenant_id === tenantId)) {
      throw new Error('violates foreign key constraint "sso_identities_provider_fk"');
    }
    if (!["created", "email", "signin"].includes(linkedVia)) {
      throw new Error('violates check constraint "sso_identities_linked_via_check"');
    }
    const clash =
      state.identities.find((i) => i.provider_id === providerId && i.subject_hash === hash) ||
      state.identities.find((i) => i.user_id === userId && i.provider_id === providerId);
    if (clash) {
      if (onConflictNothing) return [];
      throw new UniqueViolation("sso_identities_provider_subject_unique");
    }
    const row = {
      id: nextIdentityId++,
      tenant_id: tenantId,
      provider_id: providerId,
      user_id: userId,
      subject_hash: hash,
      subject_key_version: version,
      linked_via: linkedVia,
      affiliations: JSON.parse(affJson),
      last_login_at: state.now,
    };
    state.identities.push(row);
    return [{ id: row.id }];
  }

  const routes = [
    [
      /^select id, tenant_id, slug, .* from sso_providers where tenant_id = \$1 and slug = \$2 and status = 'live' limit 1$/,
      ([tenantId, slug]) =>
        state.providers
          .filter((p) => p.tenant_id === tenantId && p.slug === slug && p.status === "live")
          .map(providerRow),
    ],
    [
      /^select id, tenant_id, slug, .* from sso_providers where id = \$1 and tenant_id = \$2 and status = 'live' limit 1$/,
      ([id, tenantId]) =>
        state.providers.filter((p) => p.id === id && p.tenant_id === tenantId && p.status === "live").map(providerRow),
    ],
    [
      /^select id, tenant_id, slug, .* from sso_providers where tenant_id = \$1 and status = 'live' order by slug$/,
      ([tenantId]) =>
        state.providers
          .filter((p) => p.tenant_id === tenantId && p.status === "live")
          .sort((a, b) => a.slug.localeCompare(b.slug))
          .map(providerRow),
    ],
    [
      /^insert into sso_transactions/,
      (p) => {
        const [
          hash,
          kind,
          tenantId,
          providerId,
          requestId,
          linkUserId,
          userId,
          pHash,
          pAff,
          pTaken,
          pEmail,
          pVer,
          pHashes,
          returnTo,
          ttl,
        ] = p;
        if (!state.providers.some((x) => x.id === providerId && x.tenant_id === tenantId)) {
          throw new Error('violates foreign key constraint "sso_transactions_provider_fk"');
        }
        if (state.transactions.some((t) => t.state_hash === hash)) throw new UniqueViolation("sso_transactions_pkey");
        state.transactions.push({
          state_hash: hash,
          kind,
          tenant_id: tenantId,
          provider_id: providerId,
          request_id: requestId,
          link_user_id: linkUserId,
          user_id: userId,
          pending_subject_hash: pHash,
          pending_affiliations: pAff == null ? null : JSON.parse(pAff),
          pending_email_taken: pTaken,
          pending_email_hash: pEmail,
          pending_key_version: pVer,
          pending_subject_hashes: pHashes == null ? null : JSON.parse(pHashes),
          return_to: returnTo,
          expires_at: state.now + ttl * 1000,
          consumed_at: null,
        });
        return [];
      },
    ],
    [
      /^update sso_transactions set consumed_at = now\(\) where state_hash = \$1 and kind = \$2 and consumed_at is null and expires_at > now\(\) returning/,
      ([hash, kind]) => {
        const t = state.transactions.find((x) => x.state_hash === hash && x.kind === kind && live(x));
        if (!t) return [];
        t.consumed_at = state.now;
        return [{ ...t, tenant_slug: state.tenants.find((x) => x.id === t.tenant_id)?.slug ?? null }];
      },
    ],
    [
      /^select tenant_id, provider_id, .* from sso_transactions where state_hash = \$1 and kind = \$2 and consumed_at is null and expires_at > now\(\) limit 1$/,
      ([hash, kind]) =>
        state.transactions
          .filter((x) => x.state_hash === hash && x.kind === kind && live(x))
          .map((t) => ({ ...t, tenant_slug: state.tenants.find((x) => x.id === t.tenant_id)?.slug ?? null })),
    ],
    [
      /^select t\.slug from sso_transactions s join tenants t/,
      ([hash, kind]) => {
        const t = state.transactions.find((x) => x.state_hash === hash && x.kind === kind);
        const tenant = t && state.tenants.find((x) => x.id === t.tenant_id);
        return tenant ? [{ slug: tenant.slug }] : [];
      },
    ],
    [
      /^delete from sso_transactions where state_hash in \( ?select state_hash from sso_transactions where expires_at < now\(\) - interval '1 day' limit 500 ?\)$/,
      () => {
        state.transactions = state.transactions.filter((t) => !(t.expires_at < state.now - 86_400_000));
        return [];
      },
    ],
    [
      /^select i\.id, i\.user_id, i\.subject_key_version, i\.linked_via, i\.subject_hash, u\.clerk_id from sso_identities i join users u/,
      ([tenantId, providerId, ...hashes]) =>
        state.identities
          .filter((i) => i.tenant_id === tenantId && i.provider_id === providerId && hashes.includes(i.subject_hash))
          .slice(0, 1)
          .map((i) => ({ ...i, clerk_id: state.users.find((u) => u.id === i.user_id)?.clerk_id })),
    ],
    [
      /^select 1 as ok from memberships where tenant_id = \$1 and user_id = \$2 limit 1$/,
      ([tenantId, userId]) =>
        state.memberships.filter((m) => m.tenant_id === tenantId && m.user_id === userId).map(() => ({ ok: 1 })),
    ],
    [
      /^select 1 as ok from sso_identities where tenant_id = \$1 and provider_id = \$2 and user_id = \$3 limit 1$/,
      ([tenantId, providerId, userId]) =>
        state.identities
          .filter((i) => i.tenant_id === tenantId && i.provider_id === providerId && i.user_id === userId)
          .map(() => ({ ok: 1 })),
    ],
    [
      /^update sso_identities set last_login_at = now\(\), affiliations = \$1::jsonb/,
      (p) => {
        const [aff, ...rest] = p;
        const [id, tenantId] = rest.slice(-2);
        const row = state.identities.find((i) => i.id === id && i.tenant_id === tenantId);
        if (row) {
          row.last_login_at = state.now;
          row.affiliations = JSON.parse(aff);
          if (rest.length === 4) [row.subject_hash, row.subject_key_version] = rest;
        }
        return [];
      },
    ],
    [
      /^update sso_identities set linked_via = 'signin' where tenant_id = \$1 and provider_id = \$2 and subject_hash = \$3 and user_id = \$4 and linked_via = 'email' returning id$/,
      ([tenantId, providerId, hash, userId]) =>
        state.identities
          .filter(
            (i) =>
              i.tenant_id === tenantId &&
              i.provider_id === providerId &&
              i.subject_hash === hash &&
              i.user_id === userId &&
              i.linked_via === "email"
          )
          .map((i) => {
            i.linked_via = "signin";
            return { id: i.id };
          }),
    ],
    [
      /^select subject_hash, subject_key_version, linked_via from sso_identities where tenant_id = \$1 and provider_id = \$2 and user_id = \$3 limit 1$/,
      ([tenantId, providerId, userId]) =>
        state.identities
          .filter((i) => i.tenant_id === tenantId && i.provider_id === providerId && i.user_id === userId)
          .map((i) => ({
            subject_hash: i.subject_hash,
            subject_key_version: i.subject_key_version,
            linked_via: i.linked_via,
          })),
    ],
    [
      /^select tenant_id, role from memberships where user_id = \$1$/,
      ([userId]) =>
        state.memberships.filter((m) => m.user_id === userId).map((m) => ({ tenant_id: m.tenant_id, role: m.role })),
    ],
    [
      /^select email, clerk_id from users where id = \$1 limit 1$/,
      ([userId]) => state.users.filter((u) => u.id === userId).map((u) => ({ email: u.email, clerk_id: u.clerk_id })),
    ],
    [
      /^insert into sso_identities .* on conflict do nothing returning id$/,
      (p) => insertIdentity(p, { onConflictNothing: true }),
    ],
    [/^insert into sso_identities .*\)$/, (p) => insertIdentity(p, { onConflictNothing: false })],
    [
      /^select id, clerk_id from users where lower\(email\) = \$1 and email <> '' limit 2$/,
      ([mail]) => state.users.filter((u) => u.email && u.email.toLowerCase() === mail).slice(0, 2),
    ],
    [
      /^insert into users \(id, clerk_id, email, name\) values \(\$1, \$2, \$3, null\)$/,
      ([id, clerkId, email]) => {
        if (state.users.some((u) => u.clerk_id === clerkId)) throw new UniqueViolation("users_clerk_id_unique");
        state.users.push({ id, clerk_id: clerkId, email, name: null });
        return [];
      },
    ],
    [
      /^insert into memberships \(user_id, tenant_id\) values \(\$1, \$2\)$/,
      ([userId, tenantId]) => {
        if (state.memberships.some((m) => m.user_id === userId && m.tenant_id === tenantId)) {
          throw new UniqueViolation("memberships_pkey");
        }
        state.memberships.push({ user_id: userId, tenant_id: tenantId, role: "student" });
        return [];
      },
    ],
    [
      /^select user_id from sso_identities where tenant_id = \$1 and provider_id = \$2 and subject_hash = \$3 limit 1$/,
      ([tenantId, providerId, hash]) =>
        state.identities
          .filter((i) => i.tenant_id === tenantId && i.provider_id === providerId && i.subject_hash === hash)
          .map((i) => ({ user_id: i.user_id })),
    ],
    [
      /^select u\.clerk_id from users u join memberships m on m\.user_id = u\.id where u\.id = \$1 and m\.tenant_id = \$2 limit 1$/,
      ([userId, tenantId]) =>
        state.users
          .filter(
            (u) => u.id === userId && state.memberships.some((m) => m.user_id === u.id && m.tenant_id === tenantId)
          )
          .map((u) => ({ clerk_id: u.clerk_id })),
    ],
  ];

  function run(q) {
    const { text, params } = render(q);
    state.log.push({ text, params });
    const route = routes.find(([re]) => re.test(text));
    if (!route) throw new Error(`fakeDb: no route for: ${text}`);
    return { rows: route[1](params) };
  }

  const snapshot = () =>
    JSON.stringify({
      u: state.users,
      m: state.memberships,
      i: state.identities,
      t: state.transactions,
      p: state.providers,
    });

  const db = {
    state,
    execute(q) {
      // Lazy, like drizzle's query objects: batch() collects, await runs.
      return {
        q,
        // biome-ignore lint/suspicious/noThenProperty: mimics drizzle's thenable query builders.
        then(resolve, reject) {
          try {
            resolve(run(q));
          } catch (err) {
            reject(err);
          }
        },
      };
    },
    async batch(items) {
      if (state.failNextBatch) {
        const err = state.failNextBatch;
        state.failNextBatch = null;
        throw err;
      }
      const before = snapshot();
      try {
        return items.map((item) => run(item.q));
      } catch (err) {
        const s = JSON.parse(before);
        state.users = s.u;
        state.memberships = s.m;
        state.identities = s.i;
        state.transactions = s.t;
        state.providers = s.p;
        throw err;
      }
    },
  };
  return db;
}

/** A provider row in the database's own (snake_case) shape. */
export function providerFixture(over = {}) {
  return {
    id: 11,
    tenant_id: 3,
    slug: "fixture",
    protocol: "saml",
    status: "live",
    is_test_idp: false,
    display_name: { en: "TUM ID", de: "TUM-Kennung" },
    idp_entity_id: "https://idp.fixture.example.test/idp/shibboleth",
    sp_key: "test",
    idp_metadata: {
      ssoUrl: "https://idp.fixture.example.test/idp/profile/SAML2/Redirect/SSO",
      signingCerts: ["MIIBfake"],
      scopes: ["tum.de", "mytum.de"],
      wantAuthnRequestsSigned: false,
    },
    metadata_valid_until: null,
    subject_source: "persistent-nameid",
    identity_mode: "email",
    allowed_email_domains: ["tum.de", "mytum.de"],
    link_by_email: true,
    signature_mode: "response",
    ...over,
  };
}
