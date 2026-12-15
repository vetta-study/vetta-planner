// A small in-memory stand-in for the drizzle query builder, for end-to-end
// tests of the integrations core (fixture connector → runner → adapters →
// saveCourseTimetable → external_ids). It understands exactly the builder
// calls that code path makes; anything else throws, so a new query shape
// fails loudly instead of passing vacuously.
//
// Use together with `drizzleOps` (below) as the vi.mock factory of
// "drizzle-orm": the operators become plain descriptors this engine evaluates,
// everything else (getTableName, getTableColumns, pg-core) stays real.
//
// Limits, on purpose: no SQL text is parsed except the handful of `sql`
// fragments listed in evalSql; tables are keyed by their SQL name; rows hold
// drizzle property names. It proves logic, not SQL — the live proofs in
// docs/integrations/03-spec.md §I1.9 still apply.

export function drizzleOps(actual) {
  const sql = (strings, ...values) => ({ op: "sql", text: strings.join("?").replace(/\s+/g, " ").trim(), values });
  sql.raw = (s) => ({ op: "sql", text: s, values: [] });
  const bin = (op) => (col, val) => ({ op, col, val });
  return {
    ...actual,
    and: (...c) => ({ op: "and", c: c.filter(Boolean) }),
    or: (...c) => ({ op: "or", c: c.filter(Boolean) }),
    eq: bin("eq"),
    ne: bin("ne"),
    gt: bin("gt"),
    lt: bin("lt"),
    lte: bin("lte"),
    inArray: (col, vals) => ({ op: "in", col, vals }),
    isNull: (col) => ({ op: "isNull", col }),
    isNotNull: (col) => ({ op: "isNotNull", col }),
    desc: (col) => ({ dir: "desc", col }),
    asc: (col) => ({ dir: "asc", col }),
    sql,
  };
}

const UNIQUE = {
  external_ids: ["tenantId", "namespace", "entity", "externalId"],
  campus_rooms: ["tenantId", "code"],
  integration_connections: ["tenantId", "slug"],
  personal_calendar_sources: ["userId", "tenantId"],
  personal_calendar_events: ["sourceId", "uidHash"],
};
const OPEN = ["queued", "running", "paused"];

function defaultsFor(table, now) {
  const at = new Date(now);
  const common = { createdAt: at, updatedAt: at };
  return (
    {
      integration_runs: { status: "queued", entities: [], cursor: {}, counts: {}, errors: [], preview: null, importRunId: null, ticks: 0, startedAt: at, heartbeatAt: null, finishedAt: null },
      external_ids: { applied: {}, firstSeenAt: at, lastSeenAt: at, lastSeenRunId: null, retiredAt: null, localId: null, localCode: null, remoteHash: null },
      timetable_sessions: { revision: 0, note: null, groupLabel: null, weeks: null, room: null, ...common },
      timetable_exams: { revision: 0, room: null, label: null, ...common },
      campus_rooms: { fetchedAt: null, ...common },
      events: { createdAt: at },
      personal_calendar_sources: { status: "pending", lastError: null, etag: null, lastModified: null, eventCount: 0, lastFetchedAt: null, lastSuccessAt: null, lastUsedAt: at, createdAt: at },
      personal_calendar_events: { allDay: false, location: null, status: "confirmed", kind: null, courseCode: null, matchKind: null },
    }[table] || common
  );
}

const cmp = (a, b) => {
  const x = a instanceof Date ? a.getTime() : a;
  const y = b instanceof Date ? b.getTime() : b;
  return x < y ? -1 : x > y ? 1 : 0;
};
const same = (a, b) => cmp(a, b) === 0 && (a == null) === (b == null);

export function makeMemoryDb({ schema, getTableName, getTableColumns, is, PgTable, now = () => Date.now() }) {
  const tables = {};
  const seq = {};
  const colInfo = new Map();
  for (const t of Object.values(schema)) {
    if (!is(t, PgTable)) continue;
    const name = getTableName(t);
    tables[name] = [];
    seq[name] = 0;
    for (const [key, col] of Object.entries(getTableColumns(t))) colInfo.set(col, { table: name, key });
  }
  const log = [];

  const val = (v, ctx) => {
    if (colInfo.has(v)) {
      const { table, key } = colInfo.get(v);
      return ctx[table]?.[key] ?? null;
    }
    if (v && v.op === "sql") return evalSql(v, ctx);
    return v;
  };

  function evalSql(v, ctx) {
    const t = v.text;
    const n = now();
    if (t === "now()") return new Date(n);
    if (t === "now() + make_interval(secs => ?)") return new Date(n + v.values[0] * 1000);
    if (t === "date_trunc('milliseconds', now()) + make_interval(secs => ?)") return new Date(n + v.values[0] * 1000);
    if (t === "now() - interval '30 days'") return new Date(n - 30 * 86_400_000);
    if (t === "now() - interval '6 minutes'") return new Date(n - 6 * 60_000);
    if (t === "now() - interval '15 minutes'") return new Date(n - 15 * 60_000);
    if (t === "now() - interval '180 days'") return new Date(n - 180 * 86_400_000);
    if (t === "?->'de'->>'name'") return val(v.values[0], ctx)?.de?.name ?? null;
    if (t === "(SELECT count(*)::int FROM personal_calendar_events WHERE source_id = ?)")
      return tables.personal_calendar_events.filter((e) => e.sourceId === v.values[0]).length;
    if (t === "? + 1") return val(v.values[0], ctx) + 1;
    if (t === "case when ? + 1 >= 3 then 'error' else ? end")
      return val(v.values[0], ctx) + 1 >= 3 ? "error" : val(v.values[1], ctx);
    if (t === "?->>'integrations' = 'true'") return val(v.values[0], ctx)?.integrations === true;
    if (t === "?->>? = ?") return val(v.values[0], ctx)?.[v.values[1]] === v.values[2];
    throw new Error(`memoryDb: unsupported sql fragment: ${t}`);
  }

  function test(c, ctx) {
    if (!c) return true;
    switch (c.op) {
      case "and":
        return c.c.every((x) => test(x, ctx));
      case "or":
        return c.c.some((x) => test(x, ctx));
      case "eq":
        return same(val(c.col, ctx), val(c.val, ctx));
      case "ne":
        return !same(val(c.col, ctx), val(c.val, ctx));
      case "gt":
        return cmp(val(c.col, ctx), val(c.val, ctx)) > 0;
      case "lt":
        return val(c.col, ctx) != null && cmp(val(c.col, ctx), val(c.val, ctx)) < 0;
      case "lte":
        return val(c.col, ctx) != null && cmp(val(c.col, ctx), val(c.val, ctx)) <= 0;
      case "in":
        return c.vals.some((x) => same(val(c.col, ctx), x));
      case "isNull":
        return val(c.col, ctx) == null;
      case "isNotNull":
        return val(c.col, ctx) != null;
      case "sql":
        return !!evalSql(c, ctx);
      default:
        throw new Error(`memoryDb: unsupported condition ${JSON.stringify(c.op)}`);
    }
  }

  const project = (map, ctx) => {
    if (!map) throw new Error("memoryDb: bare select()/returning() — use an explicit column map");
    return Object.fromEntries(Object.entries(map).map(([k, col]) => [k, structuredClone(val(col, ctx))]));
  };

  // Every builder is a thenable that runs synchronously when awaited.
  const thenable = (run) => ({
    // biome-ignore lint/suspicious/noThenProperty: a query builder is a thenable
    then: (res, rej) => {
      try {
        return Promise.resolve(run()).then(res, rej);
      } catch (err) {
        return Promise.reject(err).then(res, rej);
      }
    },
  });

  function select(map) {
    const q = { joins: [], where: null, order: [], group: null, limit: Infinity };
    const b = {
      from: (t) => ((q.from = getTableName(t)), b),
      innerJoin: (t, on) => (q.joins.push({ table: getTableName(t), on }), b),
      where: (c) => ((q.where = c), b),
      orderBy: (...o) => ((q.order = o), b),
      groupBy: (...g) => ((q.group = g), b),
      limit: (n) => ((q.limit = n), b),
      ...thenable(() => {
        let ctxs = tables[q.from].map((r) => ({ [q.from]: r }));
        for (const j of q.joins)
          ctxs = ctxs.flatMap((ctx) => tables[j.table].map((r) => ({ ...ctx, [j.table]: r })).filter((x) => test(j.on, x)));
        ctxs = ctxs.filter((ctx) => test(q.where, ctx));
        // groupBy: one row per distinct key (enough for selecting only the grouped columns).
        if (q.group) {
          const seen = new Set();
          ctxs = ctxs.filter((ctx) => {
            const key = JSON.stringify(q.group.map((g) => val(g, ctx)));
            return seen.has(key) ? false : (seen.add(key), true);
          });
        }
        for (const o of [...q.order].reverse()) {
          const col = o.col || o;
          const dir = o.dir === "desc" ? -1 : 1;
          ctxs.sort((a, z) => dir * cmp(val(col, a), val(col, z)));
        }
        log.push({ op: "select", table: q.from });
        return ctxs.slice(0, q.limit).map((ctx) => project(map, ctx));
      }),
    };
    return b;
  }

  function violatesOpenRun(row, except) {
    return (
      OPEN.includes(row.status) &&
      tables.integration_runs.some((r) => r !== except && r !== row && r.connectionId === row.connectionId && OPEN.includes(r.status))
    );
  }

  function conflictRow(table, row) {
    const key = UNIQUE[table];
    return key ? tables[table].find((r) => key.every((k) => same(r[k], row[k]))) : null;
  }

  function insert(t) {
    const table = getTableName(t);
    const q = { conflict: null, returning: null };
    const b = {
      values: (v) => ((q.values = Array.isArray(v) ? v : [v]), b),
      onConflictDoUpdate: (o) => ((q.conflict = { set: o.set }), b),
      onConflictDoNothing: () => ((q.conflict = { nothing: true }), b),
      returning: (map) => ((q.returning = map), b),
      ...thenable(() => {
        const out = [];
        for (const v of q.values) {
          const row = { ...defaultsFor(table, now()), ...structuredClone(v) };
          const existing = conflictRow(table, row);
          if (existing && q.conflict?.nothing) continue;
          if (existing && q.conflict?.set) {
            Object.assign(existing, evalSet(q.conflict.set, { [table]: existing }));
            out.push(existing);
            continue;
          }
          if (existing) throw Object.assign(new Error(`duplicate key ${table}`), { code: "23505" });
          if (table === "integration_runs" && violatesOpenRun(row))
            throw Object.assign(new Error("integration_runs_one_open_idx"), { code: "23505" });
          row.id = ++seq[table];
          tables[table].push(row);
          out.push(row);
        }
        log.push({ op: "insert", table, n: out.length });
        return q.returning ? out.map((r) => project(q.returning, { [table]: r })) : out;
      }),
    };
    return b;
  }

  const evalSet = (set, ctx) => Object.fromEntries(Object.entries(set).map(([k, v]) => [k, structuredClone(val(v, ctx))]));

  function update(t) {
    const table = getTableName(t);
    const q = {};
    const b = {
      set: (s) => ((q.set = s), b),
      where: (c) => ((q.where = c), b),
      returning: (map) => ((q.returning = map), b),
      ...thenable(() => {
        const hit = tables[table].filter((r) => test(q.where, { [table]: r }));
        for (const r of hit) Object.assign(r, evalSet(q.set, { [table]: r }));
        log.push({ op: "update", table, n: hit.length });
        return q.returning ? hit.map((r) => project(q.returning, { [table]: r })) : hit;
      }),
    };
    return b;
  }

  // ON DELETE CASCADE the tests rely on: personal_calendar_events'
  // (source_id, tenant_id, user_id) FK onto personal_calendar_sources.
  function cascade(table, gone) {
    if (table !== "personal_calendar_sources" || !gone.length) return;
    const owns = (e) => gone.some((s) => s.id === e.sourceId && s.tenantId === e.tenantId && s.userId === e.userId);
    tables.personal_calendar_events = tables.personal_calendar_events.filter((e) => !owns(e));
  }

  function del(t) {
    const table = getTableName(t);
    const q = {};
    const b = {
      where: (c) => ((q.where = c), b),
      returning: (map) => ((q.returning = map), b),
      ...thenable(() => {
        const gone = tables[table].filter((r) => test(q.where, { [table]: r }));
        tables[table] = tables[table].filter((r) => !gone.includes(r));
        cascade(table, gone);
        log.push({ op: "delete", table, n: gone.length });
        return q.returning ? gone.map((r) => project(q.returning, { [table]: r })) : [];
      }),
    };
    return b;
  }

  // The raw statements: the lease renewal (store.js) and the two that
  // saveCourseTimetable batches — the term row lock and the term-date re-check
  // (each raises division by zero when its condition no longer holds).
  function execute(q) {
    return thenable(() => {
      // renewLeaseStatement (store.js): renew only while the lease is still `token`.
      if (q.text.startsWith("WITH renewed AS (UPDATE integration_connections")) {
        const [expiry, id, tenantId, token] = q.values;
        const row = tables.integration_connections.find(
          (c) => c.id === id && c.tenantId === tenantId && c.leaseUntil?.getTime() === token
        );
        if (!row) throw Object.assign(new Error("division by zero"), { code: "22012" });
        row.leaseUntil = evalSql(expiry, {});
        return { rows: [{ lease_held: 1, lease_ms: String(row.leaseUntil.getTime()) }] };
      }
      if (q.text.startsWith("SELECT id FROM timetable_terms")) return { rows: [] };
      if (q.text.startsWith("SELECT 1 / count(*)::int AS term_unchanged")) {
        const [id, tenantId, start, end] = q.values;
        const ok = tables.timetable_terms.some(
          (t) => t.id === id && t.tenantId === tenantId && t.lectureStart === start && t.lectureEnd === end
        );
        if (!ok) throw Object.assign(new Error("division by zero"), { code: "22012" });
        return { rows: [{ term_unchanged: 1 }] };
      }
      if (q.text.startsWith("SELECT 1 / count(*)::int AS link_unchanged")) {
        const [id, tenantId, userId, fingerprint] = q.values;
        const ok = tables.personal_calendar_sources.some(
          (r) => r.id === id && r.tenantId === tenantId && r.userId === userId && r.urlFingerprint === fingerprint
        );
        if (!ok) throw Object.assign(new Error("division by zero"), { code: "22012" });
        return { rows: [{ link_unchanged: 1 }] };
      }
      throw new Error(`memoryDb: unsupported execute: ${q.text}`);
    });
  }

  async function batch(statements) {
    const snapshot = structuredClone(tables);
    const results = [];
    try {
      for (const s of statements) results.push(await s);
    } catch (err) {
      for (const k of Object.keys(tables)) tables[k] = snapshot[k];
      throw err;
    }
    return results;
  }

  const seed = (table, rows) => {
    for (const r of rows) {
      const row = { ...defaultsFor(table, now()), ...structuredClone(r) };
      row.id = r.id ?? ++seq[table];
      seq[table] = Math.max(seq[table], row.id);
      tables[table].push(row);
    }
  };

  return { select, insert, update, delete: del, execute, batch, tables, seed, log };
}
