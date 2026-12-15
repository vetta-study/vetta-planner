// At-risk flag logic for the coordinator cohort dashboard.
// Pure functions — no DB access, testable in isolation (getRulesForTenant
// takes the already-resolved tenant row, never fetches it itself).

import { hardMaxOf } from "../../src/lib/validation.js";
import { validateTenantConfig } from "./tenantConfigSchema.js";

const NO_SUBMISSION_DAYS = 28;
const DEFAULT_RULES = { minTotalEC: 60, maxTotalEC: 65 };

/**
 * docs/archive/multitenant-plan.md Phase 2: reads EC thresholds from the tenant row's
 * `rules_config` jsonb column instead of a hardcoded per-slug table. Callers
 * resolve the tenant once per request and pass the row in here — cheaper
 * than a per-row/per-call DB fetch, and this module stays DB-free.
 *
 * @param {{slug?: string, rulesConfig?: object}|null} tenant
 */
export function getRulesForTenant(tenant) {
  const rc = tenant?.rulesConfig;
  if (!rc || typeof rc !== "object" || Object.keys(rc).length === 0) {
    return { ...DEFAULT_RULES };
  }

  const { valid, errors } = validateTenantConfig(rc, "rulesConfig");
  if (!valid) {
    console.warn(
      `[atRiskFlags] invalid rules_config for tenant "${tenant?.slug}": ${errors.join("; ")} — falling back to defaults`
    );
    return { ...DEFAULT_RULES };
  }

  const minTotalEC = typeof rc.minTotalEC === "number" ? rc.minTotalEC : DEFAULT_RULES.minTotalEC;
  // maxTotalECHard — when present — is the true hard ceiling (e.g. TUM's
  // SPO-2024 124-EC cap); maxTotalEC alone is the softer nominal target used
  // elsewhere. The maxTotalECHard-over-maxTotalEC preference lives in ONE
  // place — validation.js's hardMaxOf — shared with runValidation,
  // computePlanConstraints and suggestionVerifier.deriveEcTarget, so no two
  // call paths can disagree about the same tenant's ceiling again.
  const hardMax = hardMaxOf(rc);
  const maxTotalEC = typeof hardMax === "number" && Number.isFinite(hardMax) ? hardMax : DEFAULT_RULES.maxTotalEC;

  return { minTotalEC, maxTotalEC };
}

/**
 * Returns true/false if EC is outside the valid range, null if EC is unknown.
 */
export function ecOutOfRange(totalEc, rules) {
  if (totalEc === null || totalEc === undefined) return null;
  return totalEc < rules.minTotalEC || totalEc > rules.maxTotalEC;
}

/**
 * Returns true if semester started >4 weeks ago and no submission exists.
 * Returns false if submitted, or semester started <4 weeks ago.
 * Returns null if semesterStartAt is null (flag not configured).
 */
export function noSubmissionFlag(semesterStartAt, submittedAt) {
  if (!semesterStartAt) return null;
  if (submittedAt) return false;
  const elapsed = Date.now() - new Date(semesterStartAt).getTime();
  return elapsed > NO_SUBMISSION_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * Returns true if plan has 0 profile-type courses matching the plan's profileCode.
 * Returns null if profileCode is not set (can't determine — student hasn't chosen a profile).
 */
export function noProfileCourseFlag(profileCode, profileCount) {
  if (!profileCode) return null;
  return profileCount === 0;
}
