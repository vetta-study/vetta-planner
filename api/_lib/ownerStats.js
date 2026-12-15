// Cross-tenant aggregations for the owner-only Command Center hub
// (api/owner/[action].js). This is the ONLY place in the codebase allowed to
// run un-tenant-scoped queries — see docs/archive/owner-command-center-plan.md D1.
// Mirrors api/_lib/adminStats.js's shape (pure functions taking a caller-
// resolved `db`), but every query here spans ALL tenants instead of one.

import { sql } from "drizzle-orm";
import { toRows } from "./admin/shared.js";
import { estimateCostUsd, resolveModelForCost } from "./aiPricing.js";
import { utcIso } from "./utcIso.js";

function monthStartUtc(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

function sameWindowLastMonthUtc(now = new Date()) {
  // "Same window" = the 1st of last month through the same day-of-month as
  // today, so a MoM comparison isn't biased by comparing a partial current
  // month against a full prior one.
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, now.getUTCDate() + 1));
  return { start, end };
}

/**
 * Platform-wide totals: tenants, distinct users (across memberships), plans.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getPlatformTotals(db) {
  const [tenantRow, userRow, planRow] = await Promise.all([
    db.execute(sql`select count(*)::int as c from tenants`),
    db.execute(sql`select count(distinct user_id)::int as c from memberships`),
    db.execute(sql`select count(*)::int as c from plans`),
  ]);
  return {
    totalTenants: toRows(tenantRow)[0]?.c ?? 0,
    totalUsers: toRows(userRow)[0]?.c ?? 0,
    totalPlans: toRows(planRow)[0]?.c ?? 0,
  };
}

/**
 * Month-to-date vs same-window-last-month counts for `table`'s `column`
 * (both timestamp columns), UTC. Used for the "new plans this month" /
 * "new users this month" MoM KPIs — returned as absolute counts; the
 * frontend renders an absolute delta, not a percentage (a lastMonth of 0 at
 * this platform's current tenant count makes % growth meaningless/±Infinity).
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {"plans"|"users"} table
 */
export async function getMonthOverMonth(db, table) {
  const now = new Date();
  const thisMonthStart = monthStartUtc(now);
  const { start: lastMonthStart, end: lastMonthEnd } = sameWindowLastMonthUtc(now);
  const tableSql = table === "plans" ? sql`plans` : sql`users`;

  const [thisMonthRow, lastMonthRow] = await Promise.all([
    db.execute(sql`select count(*)::int as c from ${tableSql} where created_at >= ${thisMonthStart}`),
    db.execute(
      sql`select count(*)::int as c from ${tableSql} where created_at >= ${lastMonthStart} and created_at < ${lastMonthEnd}`
    ),
  ]);
  return {
    thisMonth: toRows(thisMonthRow)[0]?.c ?? 0,
    lastMonth: toRows(lastMonthRow)[0]?.c ?? 0,
  };
}

/**
 * Platform-wide unique-identity counts (coalesce(user_id, anon_id)) over the
 * last 1/7/30 days. Labeled "unique identities" in the UI, not "users" — the
 * same human counts twice pre/post sign-in and per device; that's an
 * accepted, documented limitation, not a bug.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getActiveIdentityCounts(db) {
  const row = await db.execute(sql`
    select
      count(distinct coalesce(user_id::text, anon_id)) filter (where created_at >= now() - interval '1 day')::int as dau,
      count(distinct coalesce(user_id::text, anon_id)) filter (where created_at >= now() - interval '7 days')::int as wau,
      count(distinct coalesce(user_id::text, anon_id)) filter (where created_at >= now() - interval '30 days')::int as mau
    from events
    where created_at >= now() - interval '30 days'
  `);
  const r = toRows(row)[0] || {};
  return { dau: r.dau ?? 0, wau: r.wau ?? 0, mau: r.mau ?? 0 };
}

/** `select pg_database_size(current_database())`. */
export async function getDbSizeBytes(db) {
  const row = await db.execute(sql`select pg_database_size(current_database())::bigint as bytes`);
  return Number(toRows(row)[0]?.bytes ?? 0);
}

// Modes whose cache is actually poolable (api/_lib/aiResponseCache.js is
// only consulted from the suggest-mode paths) — scoping the cache-hit-rate
// denominator to these avoids diluting the rate with modes that never hit
// the cache in the first place (agent:coach, admin:*, cortex_os, ...).
const CACHEABLE_MODES = new Set(["interest", "agent:suggest"]);

/**
 * One grouped query over ai_call events since `since`, bucketed by
 * (tenant_id, model, mode) — the shared source for aiSpendMonthUsd,
 * aiTokensMonth, aiCallsMonth, byTenant, byMode, and unknownCostCalls, so
 * "total spend" and "spend by tenant" can never silently disagree.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {Date} since
 */
async function getAiCallBuckets(db, since) {
  const row = await db.execute(sql`
    select
      tenant_id,
      payload->>'model' as model,
      payload->>'mode' as mode,
      count(*)::int as calls,
      coalesce(sum((payload->'tokens'->>'input_tokens')::bigint), 0)::bigint as input_tokens,
      coalesce(sum((payload->'tokens'->>'output_tokens')::bigint), 0)::bigint as output_tokens,
      coalesce(sum((payload->'tokens'->>'cache_read_input_tokens')::bigint), 0)::bigint as cache_read_tokens,
      coalesce(sum((payload->'tokens'->>'thinking_tokens')::bigint), 0)::bigint as thinking_tokens,
      coalesce(sum((payload->>'grounded_requests')::int), 0)::int as grounded_requests,
      count(*) filter (where payload->'tokens' is null)::int as unknown_cost_calls
    from events
    where type = 'ai_call' and created_at >= ${since}
    group by tenant_id, model, mode
  `);
  return toRows(row).map((r) => {
    const tokens = {
      input_tokens: Number(r.input_tokens) || 0,
      output_tokens: Number(r.output_tokens) || 0,
      cache_read_input_tokens: Number(r.cache_read_tokens) || 0,
      thinking_tokens: Number(r.thinking_tokens) || 0,
    };
    const groundedRequests = Number(r.grounded_requests) || 0;
    const model = resolveModelForCost(r.model, r.mode);
    const estimated = !r.model; // no stored model — priced via the mode fallback
    return {
      tenantId: r.tenant_id,
      model: r.model,
      mode: r.mode,
      calls: Number(r.calls) || 0,
      tokens,
      groundedRequests,
      unknownCostCalls: Number(r.unknown_cost_calls) || 0,
      costUsd: estimateCostUsd(model, tokens, { groundedRequests }),
      estimated,
    };
  });
}

/**
 * Platform AI spend this calendar month (UTC): total + per-tenant + per-mode
 * breakdowns, plus the count of calls with no usable token/model data
 * (grounded search) and the cacheable-mode hit rate.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getAiUsageThisMonth(db) {
  const since = monthStartUtc();
  const buckets = await getAiCallBuckets(db, since);

  const totalTokens = (t) => t.input_tokens + t.output_tokens + t.cache_read_input_tokens + (t.thinking_tokens || 0);

  const aiSpendMonthUsd = buckets.reduce((s, b) => s + b.costUsd, 0);
  const aiTokensMonth = buckets.reduce((s, b) => s + totalTokens(b.tokens), 0);
  const aiCallsMonth = buckets.reduce((s, b) => s + b.calls, 0);
  const unknownCostCalls = buckets.reduce((s, b) => s + b.unknownCostCalls, 0);

  const byTenantMap = new Map(); // tenantId|null -> {tenantId, calls, costUsd}
  const byModeMap = new Map(); // mode|null -> {mode, calls, costUsd}
  let cacheableCalls = 0;
  for (const b of buckets) {
    const tKey = b.tenantId ?? "null";
    const tEntry = byTenantMap.get(tKey) || { tenantId: b.tenantId, calls: 0, costUsd: 0 };
    tEntry.calls += b.calls;
    tEntry.costUsd += b.costUsd;
    byTenantMap.set(tKey, tEntry);

    const mKey = b.mode ?? "null";
    const mEntry = byModeMap.get(mKey) || { mode: b.mode, calls: 0, costUsd: 0 };
    mEntry.calls += b.calls;
    mEntry.costUsd += b.costUsd;
    byModeMap.set(mKey, mEntry);

    if (CACHEABLE_MODES.has(b.mode)) cacheableCalls += b.calls;
  }

  // CACHEABLE_MODES is a fixed, code-defined 2-entry Set (never user input),
  // so inlining it as a literal IN-list is safe — matches this codebase's
  // existing convention of embedding fixed string literals directly in sql
  // (e.g. adminStats.js's `type='plan_validation'`).
  const cacheHitRow = await db.execute(sql`
    select count(*)::int as hits from events
    where type = 'ai_cache_hit' and created_at >= ${since}
      and payload->>'mode' in ('interest', 'agent:suggest')
  `);
  const hits = toRows(cacheHitRow)[0]?.hits ?? 0;
  const denom = hits + cacheableCalls;

  return {
    aiSpendMonthUsd,
    aiTokensMonth,
    aiCallsMonth,
    unknownCostCalls,
    byTenant: [...byTenantMap.values()],
    byMode: [...byModeMap.values()],
    cacheHitRate: denom > 0 ? { hits, misses: cacheableCalls, rate: hits / denom } : null,
  };
}

/**
 * Daily ai_call series (calls + tokens + estimated cost) over the last 60
 * days, platform-wide — the owner hub's AI-usage sparklines.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getDailyAiUsage(db) {
  const row = await db.execute(sql`
    select
      date_trunc('day', created_at) as day,
      payload->>'model' as model,
      payload->>'mode' as mode,
      count(*)::int as calls,
      coalesce(sum((payload->'tokens'->>'input_tokens')::bigint), 0)::bigint as input_tokens,
      coalesce(sum((payload->'tokens'->>'output_tokens')::bigint), 0)::bigint as output_tokens,
      coalesce(sum((payload->'tokens'->>'cache_read_input_tokens')::bigint), 0)::bigint as cache_read_tokens,
      coalesce(sum((payload->'tokens'->>'thinking_tokens')::bigint), 0)::bigint as thinking_tokens,
      coalesce(sum((payload->>'grounded_requests')::int), 0)::int as grounded_requests
    from events
    where type = 'ai_call' and created_at >= now() - interval '60 days'
    group by day, model, mode
    order by day
  `);

  const byDay = new Map(); // ISO day -> accumulator
  for (const r of toRows(row)) {
    const day = (utcIso(r.day) ?? "").slice(0, 10);
    const tokens = {
      input_tokens: Number(r.input_tokens) || 0,
      output_tokens: Number(r.output_tokens) || 0,
      cache_read_input_tokens: Number(r.cache_read_tokens) || 0,
      thinking_tokens: Number(r.thinking_tokens) || 0,
    };
    const groundedRequests = Number(r.grounded_requests) || 0;
    const model = resolveModelForCost(r.model, r.mode);
    const entry = byDay.get(day) || {
      day,
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      thinkingTokens: 0,
      costUsd: 0,
    };
    entry.calls += Number(r.calls) || 0;
    entry.inputTokens += tokens.input_tokens;
    entry.outputTokens += tokens.output_tokens;
    entry.cachedTokens += tokens.cache_read_input_tokens;
    entry.thinkingTokens += tokens.thinking_tokens;
    entry.costUsd += estimateCostUsd(model, tokens, { groundedRequests });
    byDay.set(day, entry);
  }
  return [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

/**
 * Per-tenant roster row: slug/name/created + user/plan/MAU counts + this-
 * month AI spend + last-activity timestamp. One tenant row per DB tenant —
 * built starting from the tenants table (left-join semantics), so a
 * zero-event, zero-plan tenant still appears instead of silently vanishing.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getTenantRoster(db) {
  const monthStart = monthStartUtc();
  const [tenantsRow, userCountRow, planCountRow, mauRow, lastActiveRow, aiBuckets] = await Promise.all([
    db.execute(sql`select id, slug, name, created_at from tenants order by name`),
    db.execute(sql`select tenant_id, count(distinct user_id)::int as c from memberships group by tenant_id`),
    db.execute(sql`select tenant_id, count(*)::int as c from plans group by tenant_id`),
    db.execute(sql`
      select tenant_id, count(distinct coalesce(user_id::text, anon_id))::int as c
      from events
      where tenant_id is not null and created_at >= now() - interval '30 days'
      group by tenant_id
    `),
    // "Last active" excludes server/monitor-triggered ai_call events
    // (payload.mode LIKE 'admin:%', fired by the diagnose pipeline, not a
    // human) — otherwise a dormant tenant with a flapping incident would
    // read as "active".
    db.execute(sql`
      select tenant_id, max(created_at) as last_active
      from events
      where tenant_id is not null and not (type = 'ai_call' and payload->>'mode' like 'admin:%')
      group by tenant_id
    `),
    getAiCallBuckets(db, monthStart),
  ]);

  const userCounts = new Map(toRows(userCountRow).map((r) => [r.tenant_id, r.c]));
  const planCounts = new Map(toRows(planCountRow).map((r) => [r.tenant_id, r.c]));
  const mauCounts = new Map(toRows(mauRow).map((r) => [r.tenant_id, r.c]));
  const lastActive = new Map(toRows(lastActiveRow).map((r) => [r.tenant_id, r.last_active]));
  const spendByTenant = new Map();
  for (const b of aiBuckets) {
    if (b.tenantId == null) continue;
    spendByTenant.set(b.tenantId, (spendByTenant.get(b.tenantId) || 0) + b.costUsd);
  }

  return toRows(tenantsRow).map((t) => ({
    id: t.id, // joins against ai-usage's byTenant[].tenantId — the only other owner endpoint exposing a raw tenant id
    slug: t.slug,
    name: t.name,
    createdAt: utcIso(t.created_at),
    userCount: userCounts.get(t.id) || 0,
    planCount: planCounts.get(t.id) || 0,
    mau: mauCounts.get(t.id) || 0,
    aiSpendMonthUsd: spendByTenant.get(t.id) || 0,
    lastActiveAt: utcIso(lastActive.get(t.id)),
  }));
}

/** `{slug, name, featureFlags}` for every tenant — the flag-adoption matrix's raw material. */
export async function getFeatureFlagsByTenant(db) {
  const row = await db.execute(sql`select slug, name, feature_flags from tenants order by name`);
  return toRows(row).map((r) => ({ slug: r.slug, name: r.name, featureFlags: r.feature_flags || {} }));
}

/**
 * Count of currently-open incidents, platform-wide — the top-KPI-strip
 * figure. A dedicated count query rather than deriving it from
 * getIncidentsCrossTenant's capped 50-row feed, which would undercount past
 * that cap.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getOpenIncidentCount(db) {
  const row = await db.execute(sql`select count(*)::int as c from incidents where status = 'open'`);
  return toRows(row)[0]?.c ?? 0;
}

/**
 * Latest cross-tenant incidents, joined to tenant slug, WITHOUT `samples`
 * (can embed request payloads/user identifiers — excluded per the owner
 * hub's aggregates-only privacy constraint; the per-tenant admin health page
 * still shows samples to that tenant's own admins).
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} [limit]
 */
export async function getIncidentsCrossTenant(db, limit = 50) {
  const row = await db.execute(sql`
    select i.id, i.tenant_id, t.slug as tenant_slug, i.scope, i.classification, i.severity, i.status,
           i.error_signature, i.first_seen, i.last_seen, i.count, i.resolved_at, i.deploy_sha, i.fix_deploy_sha, i.pr_url
    from incidents i
    left join tenants t on t.id = i.tenant_id
    order by i.last_seen desc
    limit ${limit}
  `);
  return toRows(row).map((r) => ({
    id: r.id,
    tenantId: r.tenant_id,
    tenantSlug: r.tenant_slug || null,
    scope: r.scope,
    classification: r.classification,
    severity: r.severity,
    status: r.status,
    errorSignature: r.error_signature,
    firstSeen: utcIso(r.first_seen),
    lastSeen: utcIso(r.last_seen),
    count: r.count,
    resolvedAt: utcIso(r.resolved_at),
    deploySha: r.deploy_sha,
    fixDeploySha: r.fix_deploy_sha,
    prUrl: r.pr_url,
  }));
}

/**
 * Platform-wide weekly funnel snapshot for the growth agent (docs/growth-
 * engine-plan.md Phase B): signups (auth_sign_in) and plan_submitted counts
 * for the last 7 days vs. the prior 7, plus current MAU. Same "same window"
 * discipline as getMonthOverMonth, just on a 7-day cadence.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getWeeklyFunnelSnapshot(db) {
  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
  const twoWeeksAgo = new Date(now.getTime() - 14 * 86_400_000);

  async function countSince(type, since, until) {
    const row = until
      ? await db.execute(
          sql`select count(*)::int as c from events where type = ${type} and created_at >= ${since} and created_at < ${until}`
        )
      : await db.execute(sql`select count(*)::int as c from events where type = ${type} and created_at >= ${since}`);
    return toRows(row)[0]?.c ?? 0;
  }

  const [signupsThisWeek, signupsLastWeek, submissionsThisWeek, submissionsLastWeek, activeUsers] = await Promise.all([
    countSince("auth_sign_in", weekAgo),
    countSince("auth_sign_in", twoWeeksAgo, weekAgo),
    countSince("plan_submitted", weekAgo),
    countSince("plan_submitted", twoWeeksAgo, weekAgo),
    getActiveIdentityCounts(db),
  ]);

  return {
    signups: { thisWeek: signupsThisWeek, lastWeek: signupsLastWeek },
    planSubmissions: { thisWeek: submissionsThisWeek, lastWeek: submissionsLastWeek },
    mau: activeUsers.mau,
  };
}

/**
 * Per-tenant rate_limited event counts over the last 30 days, left-joined
 * against the full tenant list so tenants with zero hits still appear as 0.
 * Empty/all-zero until Phase B's rate_limited instrumentation has data.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getRateLimitHitsByTenant(db) {
  const [tenantsRow, hitsRow] = await Promise.all([
    db.execute(sql`select id, slug, name from tenants order by name`),
    db.execute(sql`
      select tenant_id, count(*)::int as c
      from events
      where type = 'rate_limited' and created_at >= now() - interval '30 days'
      group by tenant_id
    `),
  ]);
  const hits = new Map(toRows(hitsRow).map((r) => [r.tenant_id, r.c]));
  return toRows(tenantsRow).map((t) => ({ slug: t.slug, name: t.name, count: hits.get(t.id) || 0 }));
}
