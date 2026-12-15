// Plain-JS validator for the three per-tenant jsonb config blocks
// (rules_config, feature_flags, display_config) added in
// docs/archive/multitenant-plan.md Phase 1. Used by scripts/seed-tenant.js today;
// Phase 2 server reads will reuse the same validator against DB rows.
//
// Each block MUST carry a numeric `configVersion` (currently 1). Only the
// fields required for existing consumers to behave identically are enforced
// here — additional fields are passed through untouched.

// Mirrors the keys of src/data/professionSets.js. Not imported: the seed and
// migration scripts load this module and must not pull in the src/ data files.
const PROFESSION_SETS = ["aerospace", "ide"];

// displayConfig.studyguide.legacyTrackRedirects (studyguide-next spec §5.2,
// §6.2): an old track code → the guide path it now lives at. One definition:
// the guide's `track` action (api/_lib/studyguide/programmeData.js) redirects
// only to a path this matches, whatever the stored config says.
const LEGACY_TRACK_CODE_RE = /^[A-Za-z0-9_-]{1,32}$/;
// A regulation segment of "." or ".." would resolve as a path step, so it is refused.
export const LEGACY_REDIRECT_PATH_RE = /^programme\/[a-z0-9-]{1,64}(?:\/regulation\/(?!\.\.?$)[A-Za-z0-9._-]{1,64})?$/;

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function typeOf(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

// rulesConfig.personalCalendar (integrations spec §I3.2): the hosts a student's
// pasted TUMonline calendar link may point at — the SSRF allowlist of
// api/personal-calendar.js — and the event cap. Strict on purpose: a typo here
// either opens an outbound fetch to the wrong host or silently disables I3.
// A lowercase DNS name with at least two labels whose last label starts with a
// letter, so no IP literal, port, scheme or single-label name ("localhost").
export const ALLOWLIST_HOST_RE =
  /^(?=.{1,128}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
function personalCalendarErrors(pc) {
  if (!isPlainObject(pc)) return [`rulesConfig.personalCalendar must be an object, got ${typeOf(pc)}`];
  const errors = [];
  const hosts = pc.hosts;
  const okHost = (h) => typeof h === "string" && ALLOWLIST_HOST_RE.test(h);
  if (!Array.isArray(hosts) || hosts.length > 10 || !hosts.every(okHost))
    errors.push("rulesConfig.personalCalendar.hosts must be an array of at most 10 lowercase hostnames");
  const max = pc.maxEvents;
  if (max !== undefined && (!Number.isInteger(max) || max < 1 || max > 10000))
    errors.push("rulesConfig.personalCalendar.maxEvents must be an integer between 1 and 10000");
  return errors;
}

/**
 * @param {*} block
 * @param {"rulesConfig"|"featureFlags"|"displayConfig"} blockName
 * @returns {{valid: boolean, errors: string[]}}
 */
export function validateTenantConfig(block, blockName) {
  const errors = [];

  if (!isPlainObject(block)) {
    return { valid: false, errors: [`${blockName} must be a plain object, got ${typeOf(block)}`] };
  }

  // Empty object ({}) is always valid — it's the "no override yet" default
  // and every consumer must fall back to generic defaults for it.
  if (Object.keys(block).length === 0) {
    return { valid: true, errors: [] };
  }

  if (block.configVersion !== undefined && typeof block.configVersion !== "number") {
    errors.push(`${blockName}.configVersion must be a number if present, got ${typeOf(block.configVersion)}`);
  }

  if (blockName === "rulesConfig") {
    for (const key of ["minTotalEC", "maxTotalEC"]) {
      if (block[key] !== undefined && typeof block[key] !== "number") {
        errors.push(`rulesConfig.${key} must be a number, got ${typeOf(block[key])}`);
      }
    }
    if (block.categoryMinimums !== undefined) {
      if (!Array.isArray(block.categoryMinimums)) {
        errors.push(`rulesConfig.categoryMinimums must be an array, got ${typeOf(block.categoryMinimums)}`);
      } else {
        block.categoryMinimums.forEach((entry, i) => {
          if (!isPlainObject(entry)) {
            errors.push(`rulesConfig.categoryMinimums[${i}] must be an object`);
            return;
          }
          if (typeof entry.category !== "string")
            errors.push(`rulesConfig.categoryMinimums[${i}].category must be a string`);
          if (typeof entry.min !== "number") errors.push(`rulesConfig.categoryMinimums[${i}].min must be a number`);
          // Optional track scope (IDE spec S4.1): the rule applies only to
          // students on one of these tracks (src/lib/scopeRules.js). Absent or
          // empty = every track, which is every tenant but tudelft-ide.
          if (
            entry.tracks !== undefined &&
            (!Array.isArray(entry.tracks) || !entry.tracks.every((t) => typeof t === "string" && t.length > 0))
          ) {
            errors.push(`rulesConfig.categoryMinimums[${i}].tracks must be an array of non-empty strings`);
          }
        });
      }
    }
    // Turns the expectedCompulsoryCodes cross-check back on for a tenant that
    // also sets categoryMinimums (IDE spec S4.2: src/App.jsx getRulesConfig and
    // api/_lib/rulesConfig.js getServerRulesConfig).
    if (block.checkCompulsoryCodes !== undefined && typeof block.checkCompulsoryCodes !== "boolean") {
      errors.push(`rulesConfig.checkCompulsoryCodes must be a boolean, got ${typeOf(block.checkCompulsoryCodes)}`);
    }
    if (block.moduleColumnMinTotal !== undefined && typeof block.moduleColumnMinTotal !== "number") {
      errors.push(`rulesConfig.moduleColumnMinTotal must be a number, got ${typeOf(block.moduleColumnMinTotal)}`);
    }
    if (
      block.moduleColumnDeadlineQuarter !== undefined &&
      block.moduleColumnDeadlineQuarter !== null &&
      typeof block.moduleColumnDeadlineQuarter !== "number"
    ) {
      errors.push(
        `rulesConfig.moduleColumnDeadlineQuarter must be a number or null, got ${typeOf(block.moduleColumnDeadlineQuarter)}`
      );
    }
    if (block.moduleColumns !== undefined) {
      if (!Array.isArray(block.moduleColumns)) {
        errors.push(`rulesConfig.moduleColumns must be an array, got ${typeOf(block.moduleColumns)}`);
      } else {
        block.moduleColumns.forEach((entry, i) => {
          if (!isPlainObject(entry)) {
            errors.push(`rulesConfig.moduleColumns[${i}] must be an object`);
            return;
          }
          if (typeof entry.key !== "string") errors.push(`rulesConfig.moduleColumns[${i}].key must be a string`);
          if (typeof entry.n !== "number") errors.push(`rulesConfig.moduleColumns[${i}].n must be a number`);
          if (entry.track !== null && typeof entry.track !== "string")
            errors.push(`rulesConfig.moduleColumns[${i}].track must be a string or null`);
          if (typeof entry.min !== "number") errors.push(`rulesConfig.moduleColumns[${i}].min must be a number`);
          if (entry.max !== null && entry.max !== undefined && typeof entry.max !== "number")
            errors.push(`rulesConfig.moduleColumns[${i}].max must be a number or null`);
        });
      }
    }
    // aiHeuristics: TUM-specific AI-suggestion numeric heuristics (period
    // targeting, per-period EC default, EC-band buffer), relocated here from
    // hardcoded _isTUM branches in src/hooks/usePlanAI.js so they're
    // multi-tenant-configurable. Optional — a tenant config without this
    // block is still valid (backward-compatible); consumers (getServerRulesConfig,
    // src/lib/rulesDefaults.js) fill in GENERIC_DEFAULTS.aiHeuristics.
    if (block.aiHeuristics !== undefined) {
      const ah = block.aiHeuristics;
      if (!isPlainObject(ah)) {
        errors.push(`rulesConfig.aiHeuristics must be an object, got ${typeOf(ah)}`);
      } else {
        if (ah.targetPeriod !== undefined && ah.targetPeriod !== null && typeof ah.targetPeriod !== "number") {
          errors.push(`rulesConfig.aiHeuristics.targetPeriod must be a number or null, got ${typeOf(ah.targetPeriod)}`);
        }
        if (
          ah.targetPeriodFloorEc !== undefined &&
          ah.targetPeriodFloorEc !== null &&
          typeof ah.targetPeriodFloorEc !== "number"
        ) {
          errors.push(
            `rulesConfig.aiHeuristics.targetPeriodFloorEc must be a number or null, got ${typeOf(ah.targetPeriodFloorEc)}`
          );
        }
        if (ah.defaultPeriodEc !== undefined && typeof ah.defaultPeriodEc !== "number") {
          errors.push(`rulesConfig.aiHeuristics.defaultPeriodEc must be a number, got ${typeOf(ah.defaultPeriodEc)}`);
        }
        if (ah.ecBandBufferEc !== undefined && typeof ah.ecBandBufferEc !== "number") {
          errors.push(`rulesConfig.aiHeuristics.ecBandBufferEc must be a number, got ${typeOf(ah.ecBandBufferEc)}`);
        }
        // Course-code prefix the AI prompt names as real codes (IDE spec S10).
        // Absent = "AE"; TUM always says "MW" whatever this is.
        if (
          ah.codePrefix !== undefined &&
          (typeof ah.codePrefix !== "string" || !/^[A-Z0-9]{1,8}$/.test(ah.codePrefix))
        ) {
          errors.push("rulesConfig.aiHeuristics.codePrefix must be 1-8 uppercase letters or digits");
        }
      }
    }
    // planStructure (docs/archive/multi-semester-structure-plan.md §1) — tenant
    // bounds for the multi-semester feature (gated by featureFlags.multiSemester
    // below, validated generically since every featureFlags key must already be
    // boolean). Optional block: a tenant that never configures it is still
    // valid (backward-compatible) and every consumer (sanitizePeriodCount in
    // src/lib/planStructure.js) falls back to its own DEFAULT_BASE_COUNT/
    // DEFAULT_CUSTOM_MAX when a bound is missing.
    if (block.planStructure !== undefined) {
      const ps = block.planStructure;
      if (!isPlainObject(ps)) {
        errors.push(`rulesConfig.planStructure must be an object, got ${typeOf(ps)}`);
      } else {
        const intFields = ["baseCount", "partTimeCount", "customMin", "customMax", "periodsPerYear"];
        for (const key of intFields) {
          if (ps[key] !== undefined && !Number.isInteger(ps[key])) {
            errors.push(`rulesConfig.planStructure.${key} must be an integer, got ${typeOf(ps[key])}`);
          }
        }
        if (Number.isInteger(ps.customMin) && ps.customMin < 4) {
          errors.push("rulesConfig.planStructure.customMin must be >= 4");
        }
        if (Number.isInteger(ps.customMax) && ps.customMax > 12) {
          errors.push("rulesConfig.planStructure.customMax must be <= 12");
        }
        // Periods per academic year: turns a non-TUM multi-semester tenant onto
        // the two-year layout (src/lib/tenantFlags.js isYearLayout).
        if (Number.isInteger(ps.periodsPerYear) && (ps.periodsPerYear < 2 || ps.periodsPerYear > 6)) {
          errors.push("rulesConfig.planStructure.periodsPerYear must be between 2 and 6");
        }
        if (Number.isInteger(ps.customMin) && Number.isInteger(ps.customMax) && ps.customMin > ps.customMax) {
          errors.push("rulesConfig.planStructure.customMin must be <= customMax");
        }
        if (Number.isInteger(ps.baseCount) && Number.isInteger(ps.partTimeCount) && ps.baseCount > ps.partTimeCount) {
          errors.push("rulesConfig.planStructure.baseCount must be <= partTimeCount");
        }
        if (ps.modes !== undefined) {
          const ALLOWED_MODES = new Set(["fullTime", "partTime", "custom"]);
          if (!Array.isArray(ps.modes)) {
            errors.push(`rulesConfig.planStructure.modes must be an array, got ${typeOf(ps.modes)}`);
          } else if (!ps.modes.every((m) => ALLOWED_MODES.has(m))) {
            errors.push('rulesConfig.planStructure.modes entries must be a subset of ["fullTime","partTime","custom"]');
          }
        }
        if (ps.splittableCourseCodes !== undefined) {
          if (!Array.isArray(ps.splittableCourseCodes)) {
            errors.push(
              `rulesConfig.planStructure.splittableCourseCodes must be an array, got ${typeOf(ps.splittableCourseCodes)}`
            );
          } else if (!ps.splittableCourseCodes.every((c) => typeof c === "string")) {
            errors.push("rulesConfig.planStructure.splittableCourseCodes entries must be strings");
          }
        }
      }
    }
    if (block.personalCalendar !== undefined) errors.push(...personalCalendarErrors(block.personalCalendar));
  } else if (blockName === "featureFlags") {
    // multiSemester (docs/archive/multi-semester-structure-plan.md §1) is a
    // plain boolean like every other feature flag, so it's already covered by
    // the generic "every value must be boolean" loop below — no special case
    // needed. Named here only so a reader searching for it finds this comment.
    for (const [key, value] of Object.entries(block)) {
      if (key === "configVersion") continue;
      if (typeof value !== "boolean") errors.push(`featureFlags.${key} must be a boolean, got ${typeOf(value)}`);
    }
  } else if (blockName === "displayConfig") {
    // Per-tenant override for the shared VITE_FEEDBACK_URL env var (e.g.
    // tudelft's own Google Form) — optional, falls back to the global link
    // for any tenant that hasn't configured one.
    if (block.feedbackUrl !== undefined && typeof block.feedbackUrl !== "string") {
      errors.push(`displayConfig.feedbackUrl must be a string, got ${typeOf(block.feedbackUrl)}`);
    }
    // IDE spec S8/S9 keys. All optional; absent = today's behaviour.
    if (block.pageTitle !== undefined && (typeof block.pageTitle !== "string" || block.pageTitle.length === 0)) {
      errors.push(`displayConfig.pageTitle must be a non-empty string, got ${typeOf(block.pageTitle)}`);
    }
    if (
      block.copy !== undefined &&
      (!isPlainObject(block.copy) || !Object.values(block.copy).every((v) => typeof v === "string"))
    ) {
      errors.push("displayConfig.copy must be an object mapping English source strings to replacement strings");
    }
    if (
      block.rulesNotes !== undefined &&
      (!Array.isArray(block.rulesNotes) || !block.rulesNotes.every((v) => typeof v === "string" && v.length > 0))
    ) {
      errors.push("displayConfig.rulesNotes must be an array of non-empty strings");
    }
    if (block.professionSet !== undefined && !PROFESSION_SETS.includes(block.professionSet)) {
      errors.push(`displayConfig.professionSet must be one of ${JSON.stringify(PROFESSION_SETS)}`);
    }
    if (block.termScheme !== undefined) {
      const ts = block.termScheme;
      if (!isPlainObject(ts)) {
        errors.push("displayConfig.termScheme must be an object");
      } else {
        if (ts.count !== undefined && typeof ts.count !== "number")
          errors.push("displayConfig.termScheme.count must be a number");
        if (ts.label !== undefined && typeof ts.label !== "string")
          errors.push("displayConfig.termScheme.label must be a string");
        if (ts.labels !== undefined && !Array.isArray(ts.labels))
          errors.push("displayConfig.termScheme.labels must be an array");
      }
    }
    // Study guide (06-spec §2.5, §4.6): the official course-page template and
    // the academic year the guide shows.
    if (block.officialCourseUrl !== undefined) {
      const u = block.officialCourseUrl;
      if (typeof u !== "string" || !u.startsWith("https://") || !u.includes("{externalId}")) {
        errors.push('displayConfig.officialCourseUrl must be an https:// string containing "{externalId}"');
      }
    }
    if (block.studyguide !== undefined) {
      const sg = block.studyguide;
      if (!isPlainObject(sg)) {
        errors.push("displayConfig.studyguide must be an object");
      } else {
        if (sg.academicYear !== undefined && !/^\d{4}-\d{2}$/.test(String(sg.academicYear))) {
          errors.push('displayConfig.studyguide.academicYear must look like "2026-27"');
        }
        const redirects = sg.legacyTrackRedirects;
        if (redirects !== undefined) {
          const ok =
            isPlainObject(redirects) &&
            Object.entries(redirects).every(
              ([code, path]) =>
                LEGACY_TRACK_CODE_RE.test(code) && typeof path === "string" && LEGACY_REDIRECT_PATH_RE.test(path)
            );
          if (!ok) {
            errors.push(
              'displayConfig.studyguide.legacyTrackRedirects must map track codes to "programme/<slug>[/regulation/<code>]"'
            );
          }
        }
      }
    }
  } else {
    errors.push(`unknown blockName "${blockName}" — expected rulesConfig, featureFlags, or displayConfig`);
  }

  return { valid: errors.length === 0, errors };
}
