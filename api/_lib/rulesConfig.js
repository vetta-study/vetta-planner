// Server-side twin of src/App.jsx's getRulesConfig() (line ~489). The client
// builds rulesConfig from in-memory state (track/profile + the local C[]
// catalogue) when validating live in the browser; api/agent.js Mode B needs
// the same shape when coaching a *saved* plan with no client request body to
// read it from. Keep both in sync by hand — there's no shared module because
// one runs in the browser off local state and this one runs off DB rows.
//
// Returned shape must match whatever src/lib/validation.js's runValidation /
// computePlanConstraints accept.
//
// docs/archive/multitenant-plan.md Phase 2: reads the tenant row's `rules_config`
// jsonb column (via the cached getTenant) instead of branching on
// tenantSlug === "tum" | "tudelft". Unconfigured/unknown tenants (empty {} or
// no row) fall back to GENERIC_DEFAULTS.

import { GENERIC_RULES_DEFAULTS } from "../../src/lib/rulesDefaults.js";
import { scopeRulesToTrack, trackEquivalentCodes } from "../../src/lib/scopeRules.js";
import { isCompulsory } from "../../src/lib/validation.js";
import { getTenant } from "./tenant.js";
import { validateTenantConfig } from "./tenantConfigSchema.js";

const GENERIC_DEFAULTS = GENERIC_RULES_DEFAULTS;

/**
 * @param {object} params
 * @param {string|null} [params.tenantSlug]  looked up via getTenant (cached) if params.tenant isn't passed
 * @param {object|null} [params.tenant]  an already-resolved tenant row — pass this when the caller already
 *   has it, to skip a redundant cache/DB lookup (takes precedence over tenantSlug)
 * @param {string|null} [params.trackCode]
 * @param {string|null} [params.profileCode]
 * @param {Array<object>} [params.allCourses]  reshaped rows (tracks/profiles fields), as api/courses.js produces
 * @param {Array<{code: string, tracks?: string[], replaces?: string[]}>} [params.equivalenceCourses]
 *   rows carrying `replaces`, for the track-scoped successor exemption; defaults to allCourses
 * @returns {Promise<object>} rulesConfig — same shape src/App.jsx's getRulesConfig returns
 */
export async function getServerRulesConfig({
  tenantSlug = null,
  tenant: resolvedTenant = null,
  trackCode = null,
  profileCode = null,
  allCourses = [],
  equivalenceCourses = allCourses,
}) {
  const tenant = resolvedTenant || (tenantSlug ? await getTenant(tenantSlug) : null);
  const rc = tenant?.rulesConfig;

  if (!rc || typeof rc !== "object" || Object.keys(rc).length === 0) {
    return { ...GENERIC_DEFAULTS };
  }

  const { valid, errors } = validateTenantConfig(rc, "rulesConfig");
  if (!valid) {
    console.warn(
      `[rulesConfig] invalid rules_config for tenant "${tenant?.slug || tenantSlug}": ${errors.join("; ")} — falling back to generic defaults`
    );
    return { ...GENERIC_DEFAULTS };
  }

  // IDE spec S4.1: keep only this track's categoryMinimums (and stamp
  // trackCode). Returns rc itself for every tenant whose rules name no tracks.
  const { configVersion, ...rest } = scopeRulesToTrack(rc, trackCode);
  // Backward-compat: a tenant config saved before aiHeuristics existed
  // doesn't fail validation (see tenantConfigSchema.js) — default it to the
  // generic shape here so every consumer (client + agent) can always read
  // rulesConfig.aiHeuristics.* without an extra fallback of their own.
  rest.aiHeuristics = { ...GENERIC_DEFAULTS.aiHeuristics, ...(rc.aiHeuristics || {}) };
  // Real tenant flag when available (Mode B has the full tenant row, see
  // params.tenant above), falling back to the quarterLabel!=="Sem" TUM-detection
  // proxy for tenants/paths where featureFlags isn't populated — keeps this a
  // non-breaking addition for Mode A (see api/_lib/agentTools.js,
  // api/_lib/assembleContext.js).
  rest.prereqsEnforced = tenant?.featureFlags?.prereqsEnforced ?? rc.quarterLabel !== "Sem";
  // Borrowed electives — a course compulsory for one track is selectable by the
  // rest. Surfaced onto rulesConfig because that is what every server pool
  // builder is handed, and because rulesConfig is hashed whole into the AI
  // response cache key (api/_lib/aiResponseCache.js), so flipping the flag
  // invalidates cached suggestions automatically. No `??` fallback: this one
  // has no TUM-detection proxy, it is off unless a tenant opts in.
  // The CLIENT reads the same featureFlags key via src/lib/tenantFlags.js —
  // /api/tenants ships the raw rules_config column, so this line alone would
  // never reach the browser.
  rest.borrowedElectives = tenant?.featureFlags?.borrowedElectives === true;
  // Track-scoped tenants only (trackCode stamped above): the successor
  // exemptions for validation.js not_open_to_track (IDE spec S8.5). Mirrors
  // App.jsx getRulesConfig, which computes it from the client catalogue.
  if (rest.trackCode !== undefined) rest.trackEquivalentCodes = trackEquivalentCodes(equivalenceCourses, trackCode);

  // Tenants that define per-category minimums (e.g. TUM's SPO-2024 quotas)
  // already enforce fine-grained compulsory coverage via categoryMinimums,
  // so they don't need the coarser expectedCompulsoryCodes cross-check that
  // tenants without categoryMinimums rely on below — unless the tenant turns it
  // back on with checkCompulsoryCodes (IDE spec S4.2; mirrors App.jsx).
  if (Array.isArray(rc.categoryMinimums) && rc.categoryMinimums.length > 0 && !rc.checkCompulsoryCodes) {
    return rest;
  }

  const expectedCompulsoryCodes = (allCourses || [])
    .filter((c) => isCompulsory(c, trackCode, profileCode))
    .map((c) => c.code);
  return { ...rest, expectedCompulsoryCodes };
}
