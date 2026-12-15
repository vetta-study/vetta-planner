// A fake `db.execute` for the public API tests (api/oeapi.test.js,
// api/_lib/oeapi/openapi.test.js). Every query is turned into SQL text + params
// with drizzle's own PgDialect and dispatched by what it reads; every call is
// logged, so a test can assert that each tenant-scoped query carried the KEY's
// tenant id and never another tenant's.
//
// It proves handler logic and parameter scoping, not SQL semantics — the live
// proofs of docs/integrations/03-spec.md §I4.7 still apply.

import { PgDialect } from "drizzle-orm/pg-core";
import { sha256Hex } from "../../api/_lib/bearerToken.js";

const dialect = new PgDialect();

/** A full key for a prefix, deterministic so fixtures stay readable. */
export const fakeKey = (keyPrefix) => `${keyPrefix}_${"A".repeat(42)}${keyPrefix.at(-1)}`;

function keyRow(state, prefix) {
  const k = state.keys.find((x) => x.keyPrefix === prefix);
  const t = k && state.tenants.find((x) => x.id === k.tenantId);
  if (!k || !t) return [];
  return [
    {
      id: k.id,
      tenant_id: k.tenantId,
      key_hash: k.keyHash ?? sha256Hex(fakeKey(k.keyPrefix)),
      scopes: k.scopes,
      rate_per_min: k.ratePerMin ?? 60,
      daily_cap: k.dailyCap ?? 10000,
      last_used_at: k.lastUsedAt ?? null,
      expires_at: k.expiresAt ?? null,
      revoked_at: k.revokedAt ?? null,
      slug: t.slug,
      name: t.name,
      feature_flags: t.featureFlags,
      rules_config: t.rulesConfig || {},
      display_config: t.displayConfig || {},
    },
  ];
}

// The single CASE upsert of auth.countRequest: params are [keyId, tenantId, day, …, cap],
// the cap last. Admitted while served < cap, else `denied` takes the hit; the
// row answers requests, denied and whether this very call was admitted.
function countUsage(state, params) {
  const [keyId, tenantId, day] = params;
  const cap = params.at(-1);
  const id = `${keyId}:${day}`;
  const u = state.usage.get(id) || { keyId, tenantId, day, requests: 0, denied: 0 };
  if (u.requests < cap) u.requests += 1;
  else u.denied += 1;
  state.usage.set(id, u);
  return [{ requests: u.requests, denied: u.denied, admitted: u.requests + u.denied <= cap }];
}

function coursePage(state, text, params) {
  const [tenantId] = params;
  const [limit, offset] = params.slice(-2);
  let rows = state.courses.filter((c) => c.tenantId === tenantId);
  if (text.includes("NOT c.discontinued")) rows = rows.filter((c) => !c.discontinued);
  if (text.includes("AND c.code = $2")) rows = rows.filter((c) => c.code === params[1]);
  rows.sort((a, b) => a.code.localeCompare(b.code));
  return rows.slice(offset, offset + limit).map((r) => ({ ...r, total: rows.length }));
}

const ROUTES = [
  [/FROM api_keys k\s+JOIN tenants/, (s, _t, p) => keyRow(s, p[0])],
  [/INSERT INTO api_key_usage_daily/, (s, _t, p) => countUsage(s, p)],
  [/UPDATE api_keys SET last_used_at/, () => []],
  [/SELECT id, code FROM courses/, (s, _t, p) => s.courses.filter((c) => c.tenantId === p[0])],
  [/count\(\*\) OVER \(\)::int AS total/, (s, t, p) => coursePage(s, t, p)],
  [
    /SELECT count\(\*\)::int AS total FROM courses c/,
    (s, t, p) => [{ total: coursePage(s, t, [...p, 1e9, 0]).length }],
  ],
  [/AND c\.id = \$2/, (s, _t, p) => s.courses.filter((c) => c.tenantId === p[0] && c.id === p[1])],
  [/FROM campus_rooms/, (s, _t, p) => s.rooms.filter((r) => r.tenantId === p[0])],
  [/DISTINCT ON \(c\.meta->'orgUnit'/, (s, _t, p) => (s.orgs[p[0]] || []).map((org) => ({ org }))],
  [/per_course AS/, (s, _t, p) => s.demandRows[p[0]] || []],
];

/** state: { tenants, keys, courses, rooms, orgs: {tid: []}, demandRows: {tid: []}, hangOn?: RegExp } */
export function makeFakeDb(state) {
  const full = { usage: new Map(), courses: [], rooms: [], orgs: {}, demandRows: {}, ...state };
  const log = [];
  return {
    state: full,
    log,
    async execute(q) {
      const { sql: text, params } = dialect.sqlToQuery(q);
      log.push({ text, params });
      if (full.hangOn?.test(text)) return new Promise(() => {}); // a write that never answers
      const route = ROUTES.find(([re]) => re.test(text));
      if (!route) throw new Error(`fake db: unexpected query ${text.slice(0, 120)}`);
      return { rows: route[1](full, text, params) };
    },
  };
}
