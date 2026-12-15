// Tool schemas + implementations for the admin cohort-analyst agent
// (api/admin/[action].js's `assistant` action). Mirrors the shape and
// tenant-isolation discipline of api/_lib/agentTools.js (the student
// toolset): every impl receives `(input, ctx)`, `ctx.tenantId` is fixed
// server-side by requireAdmin() BEFORE the model is called, and `input`
// (the model-supplied tool arguments) only ever carries search/filter
// parameters — never tenant data. A prompt-injected "show me tenant 5's
// stats" has no input field that could reach another tenant: every tool
// below is DB-backed but always scoped to ctx.tenantId.
//
// Each tool wraps an existing deterministic function — nothing here is new
// aggregation logic, just the thin glue (same discipline as the student
// agent's tools).

import { getDb } from "../../db/client.js";
import {
  getAdvisingImpact,
  getCatalogueHealth,
  getDemandForecast,
  getElectiveUptakeByTrack,
  getModuleColumnBalance,
  getPpdAdherenceByTrackProfile,
  getRegulationCoverage,
} from "./admin/institution.js";
import { aggregateEvents, getDashboardStats, getRateLimitUsage } from "./adminStats.js";
import { getCourseAcceptanceRates, getTopCoursesForKeywords } from "./affinity.js";
import { getPeerElectives } from "./peerElectives.js";
import { getKnownPitfalls } from "./pitfalls.js";

const MAX_SIGNAL_ROWS = 10;
const MAX_DEMAND_TERMS = 4;
const MIN_MODEL_COHORT_SIZE = 5;

function boundedRows(block) {
  if (!block) return null;
  return { ...block, rows: (block.rows || []).slice(0, MAX_SIGNAL_ROWS) };
}

function privacySafeRate(count, total, rate) {
  if (count == null || !Number.isFinite(Number(total)) || Number(total) < MIN_MODEL_COHORT_SIZE) return null;
  const cell = Number(count);
  const complement = Number(total) - cell;
  const cellIsSafe = cell === 0 || cell >= MIN_MODEL_COHORT_SIZE;
  const complementIsSafe = complement === 0 || complement >= MIN_MODEL_COHORT_SIZE;
  return cellIsSafe && complementIsSafe ? rate : null;
}

function compactRegulationCoverage(coverage) {
  const progress = coverage?.cohortProgress;
  const planCount = Number(progress?.planCount) || 0;
  if (planCount < MIN_MODEL_COHORT_SIZE) {
    return { suppressed: true, minimumCohortSize: MIN_MODEL_COHORT_SIZE };
  }
  const categoryCoverage = coverage.categoryCoverage;
  const ppdCoverage = coverage.ppdCoverage;
  return {
    suppressed: false,
    cohortProgress: {
      planCount,
      target: progress.target,
      avgEc: progress.avgEc,
      medianEc: progress.medianEc,
      pctComplete: privacySafeRate(progress.completePlans, planCount, progress.pctComplete),
    },
    categoryCoverage: categoryCoverage
      ? {
          unmappedCategories: categoryCoverage.unmappedCategories || [],
          categories: (categoryCoverage.categories || []).map((category) => ({
            category: category.category,
            label: category.label,
            min: category.min,
            max: category.max,
            avgEc: category.avgEc,
            medianEc: category.medianEc,
            pctMeetingMin: privacySafeRate(category.meetingMin, planCount, category.pctMeetingMin),
          })),
        }
      : null,
    ppdCoverage: ppdCoverage
      ? {
          min: ppdCoverage.min,
          max: ppdCoverage.max,
          avgEc: ppdCoverage.avgEc,
          medianEc: ppdCoverage.medianEc,
          pctWithinBand: privacySafeRate(ppdCoverage.withinBand, planCount, ppdCoverage.pctWithinBand),
        }
      : null,
  };
}

function compactInstitutionStats(stats = {}) {
  return {
    computedAt: stats.computedAt || null,
    privacy: { minimumCohortSize: MIN_MODEL_COHORT_SIZE, smallCellsSuppressed: true },
    demand: {
      terms: (stats.demand?.terms || []).slice(0, MAX_DEMAND_TERMS).map((term) => {
        const sourceCourses = term.courses || [];
        const courses = sourceCourses
          .filter((course) => Number(course.students) >= MIN_MODEL_COHORT_SIZE)
          .slice(0, MAX_SIGNAL_ROWS)
          // Explicit allowlist: a field added to the demand payload later must be
          // reviewed here before it reaches the model.
          .map(({ code, name, ec, category, students, electiveStudents, requiredStudents, studentEc }) => ({
            code,
            name,
            ec,
            category,
            students,
            electiveStudents,
            requiredStudents,
            studentEc,
          }));
        return {
          term: term.term,
          moduleCount: courses.length,
          seatCount: courses.reduce((sum, course) => sum + Number(course.students || 0), 0),
          studentEc: courses.reduce((sum, course) => sum + Number(course.studentEc || 0), 0),
          suppressedCourseCount: Math.max(0, sourceCourses.length - courses.length) + Number(term.truncated || 0),
          courses,
        };
      }),
    },
    regulation: compactRegulationCoverage(stats.regulation),
    columnBalance: stats.columnBalance
      ? {
          ...stats.columnBalance,
          columns: (stats.columnBalance.columns || []).filter(
            (column) => Number(column.students) === 0 || Number(column.students) >= MIN_MODEL_COHORT_SIZE
          ),
        }
      : null,
    ppdAdherenceByTrackProfile: boundedRows(stats.ppdAdherenceByTrackProfile),
    electiveUptakeByTrack: boundedRows(stats.electiveUptakeByTrack),
    catalogue: stats.catalogue
      ? { ...stats.catalogue, neverChosen: (stats.catalogue.neverChosen || []).slice(0, MAX_SIGNAL_ROWS) }
      : null,
    advising: stats.advising || null,
  };
}

// ── 1. get_cohort_stats ───────────────────────────────────────────────────────
const getCohortStatsSchema = {
  name: "get_cohort_stats",
  description:
    "Cohort-wide engagement stats: track distribution, average EC per plan, top electives, completion rate, weekly active users, new vs. returning students.",
  parameters: { type: "object", properties: {} },
};
async function getCohortStatsImpl(_input, ctx) {
  if (!ctx.tenantId) return null;
  // Lazy import: keeps coordinatorStats (an admin-only query surface) out of
  // the hot path for every other module that imports adminTools.js.
  const { computeCoordinatorStats } = await import("./coordinatorStats.js");
  return computeCoordinatorStats(getDb(), ctx.tenantId);
}

// ── 2. get_dashboard_stats ────────────────────────────────────────────────────
const getDashboardStatsSchema = {
  name: "get_dashboard_stats",
  description:
    "Admin dashboard overview: plan/user/share counts, 30-day AI adoption (aiUsersInRange, window given by rangeDays), top electives, track/profile distribution, prerequisite-conflict and workload analytics, recent activity.",
  parameters: { type: "object", properties: {} },
};
async function getDashboardStatsImpl(_input, ctx) {
  if (!ctx.tenantId) return null;
  const {
    recentEvents: _recentEvents,
    topAffinities: _topAffinities,
    ...aggregateStats
  } = await getDashboardStats(getDb(), ctx.tenantId, { includeAffinities: false, includeRecentEvents: false });
  return aggregateStats;
}

const getInstitutionSignalsSchema = {
  name: "get_institution_signals",
  description:
    "Privacy-safe institutional decision signals: forward module demand, regulation attainment, curriculum pressure, catalogue gaps, and advising impact. Works for both configured tenant models and returns only bounded aggregates.",
  parameters: { type: "object", properties: {} },
};
async function getInstitutionSignalsImpl(_input, ctx) {
  if (!ctx.tenantId) return null;
  const db = getDb();
  const rulesConfig = ctx.rulesConfig || {};
  const [demand, regulation, columnBalance, ppdAdherenceByTrackProfile, electiveUptakeByTrack, catalogue, advising] =
    await Promise.all([
      getDemandForecast(db, ctx.tenantId),
      getRegulationCoverage(db, ctx.tenantId, rulesConfig),
      getModuleColumnBalance(db, ctx.tenantId, rulesConfig),
      getPpdAdherenceByTrackProfile(db, ctx.tenantId, rulesConfig),
      getElectiveUptakeByTrack(db, ctx.tenantId, rulesConfig),
      getCatalogueHealth(db, ctx.tenantId),
      getAdvisingImpact(db, ctx.tenantId),
    ]);
  const stats = {
    demand,
    regulation,
    columnBalance,
    ppdAdherenceByTrackProfile,
    electiveUptakeByTrack,
    catalogue,
    advising,
    computedAt: new Date().toISOString(),
  };
  return compactInstitutionStats(stats);
}

// ── 3. get_cohort_pitfalls ────────────────────────────────────────────────────
const getCohortPitfallsSchema = {
  name: "get_cohort_pitfalls",
  description:
    "Common student mistakes at this programme: prerequisite conflicts, omitted compulsory courses, overloaded programme terms. A programme term is the position in a student's own degree (their first, second, third term of study), not a calendar term — students from different intakes are counted together by position. Optionally narrowed to one track/profile.",
  parameters: {
    type: "object",
    properties: {
      trackCode: { type: "string" },
      profileCode: { type: "string" },
    },
  },
};
async function getCohortPitfallsImpl({ trackCode, profileCode } = {}, ctx) {
  if (!ctx.tenantId) return { sampleSize: 0, prerequisiteConflicts: [], missingCompulsory: [], overloadedQuarters: [] };
  return getKnownPitfalls(ctx.tenantId, { trackCode: trackCode || null, profileCode: profileCode || null });
}

// ── 4. get_acceptance_rates ───────────────────────────────────────────────────
const getAcceptanceRatesSchema = {
  name: "get_acceptance_rates",
  description: "Community acceptance rate (AI-suggested vs. kept) for a set of course codes.",
  parameters: {
    type: "object",
    properties: { codes: { type: "array", items: { type: "string" } } },
    required: ["codes"],
  },
};
async function getAcceptanceRatesImpl({ codes } = {}, ctx) {
  if (!ctx.tenantId || !Array.isArray(codes) || codes.length === 0) return {};
  return getCourseAcceptanceRates(ctx.tenantId, codes);
}

// ── 5. get_rate_limit_usage ───────────────────────────────────────────────────
const getRateLimitUsageSchema = {
  name: "get_rate_limit_usage",
  description:
    "Aggregate AI usage pressure this calendar month vs. the student threshold: active, warning, and limited user counts. No student identities are sent to the model.",
  parameters: { type: "object", properties: {} },
};
async function getRateLimitUsageImpl(_input, ctx) {
  const empty = { threshold: null, activeUsers: 0, limitedUsers: 0, warningUsers: 0, okUsers: 0, maxCalls: 0 };
  if (!ctx.tenantId) return empty;
  const usage = await getRateLimitUsage(getDb(), ctx.tenantId);
  const users = usage.users || [];
  return {
    threshold: usage.threshold,
    activeUsers: usage.tenantCount || users.length,
    limitedUsers: users.filter((user) => user.status === "limited").length,
    warningUsers: users.filter((user) => user.status === "warning").length,
    okUsers: users.filter((user) => user.status === "ok").length,
    maxCalls: users.reduce((max, user) => Math.max(max, Number(user.aiCallsThisMonth) || 0), 0),
  };
}

// ── 6. get_peer_electives ─────────────────────────────────────────────────────
const getPeerElectivesSchema = {
  name: "get_peer_electives",
  description: "Most popular electives among students in a given track + profile (privacy floor: ≥3 students).",
  parameters: {
    type: "object",
    properties: {
      trackCode: { type: "string" },
      profileCode: { type: "string" },
    },
    required: ["trackCode"],
  },
};
async function getPeerElectivesImpl({ trackCode, profileCode } = {}, ctx) {
  if (!ctx.tenantId || !trackCode) return { courses: [] };
  const courses = await getPeerElectives(ctx.tenantId, trackCode, profileCode || null);
  return { courses };
}

// ── 7. get_affinity ───────────────────────────────────────────────────────────
const getAffinitySchema = {
  name: "get_affinity",
  description: "Courses historically chosen + AI-accepted by students with similar interests/keywords.",
  parameters: {
    type: "object",
    properties: { keywords: { type: "array", items: { type: "string" } } },
    required: ["keywords"],
  },
};
async function getAffinityImpl({ keywords } = {}, ctx) {
  if (!ctx.tenantId || !Array.isArray(keywords) || keywords.length === 0) return { courses: [] };
  const courses = await getTopCoursesForKeywords(ctx.tenantId, keywords, 8);
  return { courses };
}

// ── 8. explore_events ─────────────────────────────────────────────────────────
const exploreEventsSchema = {
  name: "explore_events",
  description:
    "Open-ended cohort metric discovery: count events grouped by type, by day, or by a whitelisted payload field — for questions not covered by the other stats tools (e.g. 'how often do plan_validation findings break down by type over the last 30 days'). NOT arbitrary SQL: groupBy and payloadKey are both fixed allow-lists.",
  parameters: {
    type: "object",
    properties: {
      eventType: { type: "string", description: "Restrict to one event type, e.g. 'plan_validation' or 'ai_call'." },
      groupBy: { type: "string", enum: ["type", "day", "payload"], description: "Dimension to count rows by." },
      payloadKey: {
        type: "string",
        enum: ["mode", "decision", "newRole", "resultedInShare", "findingTypes"],
        description: "Required when groupBy is 'payload' — which payload field to group by.",
      },
      since: { type: "string", description: "ISO date; defaults to last 30 days, capped at 365 days back." },
      limit: { type: "integer", description: "Max groups to return (default 20, capped at 50)." },
    },
  },
};
async function exploreEventsImpl({ eventType, groupBy, payloadKey, since, limit } = {}, ctx) {
  if (!ctx.tenantId) return { groupBy: groupBy || "type", payloadKey: null, eventType: null, since: null, rows: [] };
  return aggregateEvents(getDb(), ctx.tenantId, { eventType, groupBy, payloadKey, since, limit });
}

// ── Registry ───────────────────────────────────────────────────────────────────

export const ALL_ADMIN_TOOLS = [
  { schema: getCohortStatsSchema, impl: getCohortStatsImpl },
  { schema: getDashboardStatsSchema, impl: getDashboardStatsImpl },
  { schema: getInstitutionSignalsSchema, impl: getInstitutionSignalsImpl },
  { schema: getCohortPitfallsSchema, impl: getCohortPitfallsImpl },
  { schema: getAcceptanceRatesSchema, impl: getAcceptanceRatesImpl },
  { schema: getRateLimitUsageSchema, impl: getRateLimitUsageImpl },
  { schema: getPeerElectivesSchema, impl: getPeerElectivesImpl },
  { schema: getAffinitySchema, impl: getAffinityImpl },
  { schema: exploreEventsSchema, impl: exploreEventsImpl },
];

/**
 * Build the `{tools, toolImpls}` pair runAgent() expects, restricted to a
 * subset of tool names. Local twin of api/_lib/agentTools.js's pickTools
 * (kept separate rather than generalising that one, so the two registries
 * — student vs. admin — stay independently editable).
 *
 * @param {string[]} names
 * @param {object} [fixedCtx] server-resolved context merged after the runtime context
 */
export function pickAdminTools(names, fixedCtx = {}) {
  const allowed = new Set(names);
  const picked = ALL_ADMIN_TOOLS.filter((t) => allowed.has(t.schema.name));
  return {
    tools: picked.map((t) => t.schema),
    toolImpls: Object.fromEntries(
      picked.map((t) => [t.schema.name, (input, runtimeCtx) => t.impl(input, { ...runtimeCtx, ...fixedCtx })])
    ),
  };
}

export const ADMIN_TOOL_NAMES = ALL_ADMIN_TOOLS.map((t) => t.schema.name);
