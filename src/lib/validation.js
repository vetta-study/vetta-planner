/**
 * Plan validation utilities
 * Extracted from App.jsx to be reusable across components
 *
 * runValidation(plan, rulesConfig) accepts an optional rulesConfig:
 *   {
 *     minTotalEC            : number   — total EC floor (blocking if below)
 *     maxTotalEC            : number   — total EC soft ceiling (warning, non-blocking, if above)
 *     maxTotalECHard        : number   — total EC hard ceiling (blocking if above; defaults to maxTotalEC)
 *     ppdMin                : number   — PPD EC floor (blocking if below, null = disabled)
 *     ppdMax                : number   — PPD EC ceiling (blocking if above, null = disabled)
 *     quarterLabel          : string   — "Q" or "Sem" (cosmetic)
 *     y1Only                : boolean  — if true, total EC check uses Q1+Q2 only (TUM)
 *     expectedCompulsoryCodes: string[] — course codes that must be present (warn if missing)
 *     categoryMinimums      : { category: string, label: string, min?: number, max?: number }[]
 *                              — generic per-`course.category` EC floor/ceiling (blocking).
 *                              Generalizes the ppd-specific check above for tenants whose rules
 *                              require several independent credit buckets (e.g. TUM SPO-2024).
 *     quarterOverloadEC     : number   — per-quarter EC ceiling before a workload_overload warning (default 19)
 *     quarterUnderloadEC    : number   — per-quarter EC floor before a workload_underload warning (default 12)
 *     moduleColumns         : { key: string, n: number, track: string|null, label: string, min?: number, max?: number }[]
 *                              — SPO Appendix-1 elective master's-module columns (blocking per-column
 *                              EC floor; the ceiling is a WARNING — EC above it are planned but do not
 *                              count, so they are left out of the column total and the total-EC check).
 *                              Absent/empty = no column split enforced (generic tenants).
 *     moduleColumnMinTotal  : number   — combined EC floor across all columns, counted EC only (blocking if below)
 *   }
 */

// The rest of the former validation.js lives in the modules below and is
// re-exported here so existing importers keep working. removalPlan.js is the
// exception: it imports runValidation from here, so re-exporting it would be a
// cycle — import computeRemovalPlan from "./removalPlan.js" directly.

import { successorOf } from "./courseLifecycle.js";
import {
  categoryEcTotal,
  columnSurplusEc,
  courseModuleColumn,
  gateTotalEcOf,
  getConflicts,
  hardMaxOf,
  immovableEcInQuarter,
  moduleColumnEcTotal,
  ORDERING_ISSUE_RE,
  perPeriodEcOf,
  ppdEcTotal,
  totEcQ,
} from "./ecTotals.js";
import {
  allowedPeriods,
  effectiveSpan,
  isStretchedPlan,
  scaledDeadlinePeriod,
  scaledWorkloadBand,
  withSpanOverrides,
} from "./planStructure.js";

export { pickDeterministicFixCourses } from "./deterministicFix.js";
export {
  adviceMaxOf,
  categoryEcTotal,
  gateTotalEcOf,
  getConflicts,
  hardMaxOf,
  immovableEcInQuarter,
  isCompulsory,
  isCompulsoryEntry,
  isEligibleForStudent,
  moduleColumnEcTotal,
  orderingIsSchedulable,
  perPeriodEcOf,
  ppdEcTotal,
  restoredDisplayType,
  restoredEntryFlags,
  totEcQ,
} from "./ecTotals.js";
export { buildFixPrompt, buildRestructurePrompt, getFixTargetCategories } from "./fixPrompts.js";
export { tokenizeInterests } from "./lexicon.js";
export {
  computeCategoryTargets,
  computeEcTarget,
  computeLightQuarters,
  computePlanConstraints,
  computeSuggestionFloorDeficit,
  reconcileToBand,
  trimOverCapSuggestions,
} from "./planConstraints.js";
export { exportBlockingTypes, getSubmissionGate } from "./submissionGate.js";

// Strips float noise from EC sums (span courses split EC across periods), so a
// surplus of 5 never reads as 4.999999 at the 120 / 60 boundaries.
const roundEc = (x) => Math.round(x * 1e6) / 1e6;

// Per-column planned EC plus `counted`: the part a column's max lets count
// towards the degree. Equal to `ec` for a column with no max.
function columnTotalsOf(plan, moduleColumns, completedCredits, periodCount) {
  return moduleColumns.map((col) => {
    const ec = moduleColumnEcTotal(plan, col.key, moduleColumns, completedCredits, periodCount);
    return { ...col, ec, counted: col.max != null && ec > col.max ? col.max : ec };
  });
}

// `completedCredits`/`completedCodes` (imported-progress reader,
// docs/archive/imported-progress-reader-scope.md §3/§8): passed-but-not-in-plan
// catalogue courses, and the full completed-code Set (completedInPlanCodes ∪
// completedCredits' codes) respectively — both default to empty so every
// existing call site is byte-identical. See categoryEcTotal/gateTotalEcOf/
// getConflicts' doc comments for how each is used.
export function runValidation(
  plan,
  rulesConfig = {},
  completedCredits = [],
  completedCodes = new Set(),
  periodCount = 4,
  offset = 0
) {
  if (!plan || !Array.isArray(plan)) {
    return { findings: [], summary: "", hasErrors: false, hasBlockingErrors: false };
  }
  // Boundary normalization (planStructure.js's withSpanOverrides): honors an
  // already-set entry.spanOverride (thesis split) by mirroring it onto the
  // nested course.span, since every EC/workload formula below reads
  // course.span directly, not effectiveSpan(entry). No splitCourseCodes here
  // — callers that also need the splitCourseCodes-only gap covered wrap the
  // plan argument themselves before calling in (see src/App.jsx).
  plan = withSpanOverrides(plan);

  const {
    minTotalEC = 60,
    maxTotalEC = 65,
    maxTotalECHard = null,
    ppdMin = null,
    ppdMax = null,
    y1Only = false,
    expectedCompulsoryCodes = [],
    categoryMinimums = [],
    quarterLabel = "Q",
    moduleColumns = [],
    moduleColumnMinTotal = null,
    moduleColumnDeadlineQuarter = null,
  } = rulesConfig;

  const findings = [];

  // ── 1. Prerequisite conflicts (WARNING only — not blocking) ───────────
  const conflicts = getConflicts(plan, completedCodes, periodCount, offset);
  if (conflicts.length > 0) {
    findings.push({
      type: "prerequisite",
      severity: "warning",
      blocking: false,
      items: conflicts.map((c) => ({
        code: c.code,
        name: c.name,
        issues: c.missing,
        unmet: c.unmet,
      })),
    });
  }

  // ── 2. Missing compulsory courses (WARNING only) ───────────────────────
  if (expectedCompulsoryCodes.length > 0) {
    const planCodes = new Set(plan.map((p) => p.course.code));
    const removed = expectedCompulsoryCodes.filter((code) => !planCodes.has(code));
    if (removed.length > 0) {
      findings.push({
        type: "missing_compulsory",
        severity: "warning",
        blocking: false,
        items: removed,
      });
    }
  }

  // ── 2b. Superseded course still in the plan alongside its successor ────
  //
  // The 2026-2027 TU Delft reform merged AE4ASM002 + AE4ASM003 + AE4ASM004
  // into the 15 EC AE4ASM010. Migration 0035 collapsed the plans that existed
  // then; migration 0039 stopped the retired courses being offered again. The
  // window between the two let one ASM plan re-acquire all three ON TOP of the
  // core that absorbed them — measured on prod 2026-09-19, one plan, 9 EC
  // counted twice, showing 58 EC against 49 actually earnable.
  //
  // The card badge already says each of those courses is retired. What nothing
  // said is the CONSEQUENCE, which is the only part that changes what the
  // student does: their total is inflated and they will be short at
  // graduation. So the finding names the double-counted EC, not just the
  // overlap.
  //
  // Derived from the plan alone — `successorOf` searches the plan's own
  // courses, not the catalogue — which is what makes the successor's presence
  // a precondition rather than an extra check that could be forgotten. A
  // student who holds a retired course but NOT its successor (five ASM/SFS
  // plans today) gets nothing from here: they already get missing_compulsory
  // for the core they lack, and a second finding about a course they do not
  // hold would only confuse.
  //
  // WARNING, never blocking. The credits are real rows the student chose; this
  // tells them what it costs and leaves the fix to them. Making it blocking
  // would freeze a PDF export over data a migration put there.
  const planCourses = plan.map((p) => p.course).filter(Boolean);
  const supersededByCode = new Map();
  for (const course of planCourses) {
    // Keyed by code, not pushed: the same code twice inside one variant would
    // otherwise report the course twice AND double its EC. The add path
    // prevents duplicates, so this is theoretical — but this whole finding
    // exists because a migration window put impossible data in a real plan,
    // which is a poor moment to assume the data is well formed.
    if (supersededByCode.has(course.code)) continue;
    const successor = successorOf(course.code, planCourses);
    if (successor) {
      supersededByCode.set(course.code, {
        code: course.code,
        name: course.name,
        ec: course.ec || 0,
        supersededBy: successor.code,
      });
    }
  }
  const superseded = [...supersededByCode.values()];
  if (superseded.length > 0) {
    findings.push({
      type: "superseded_course",
      severity: "warning",
      blocking: false,
      items: superseded,
      data: { doubleCountedEC: Math.round(superseded.reduce((s, x) => s + x.ec, 0) * 10) / 10 },
    });
  }

  // ── 2c. Another programme's course (WARNING only; IDE spec S8.5) ───────
  //
  // Only for a track-scoped tenant: `trackCode` is stamped by
  // src/lib/scopeRules.js, and only when the tenant's categoryMinimums name
  // tracks (tudelft-ide), so every other tenant skips this block entirely. A
  // course listing tracks that exclude the student's own cannot count towards
  // their programme (TER Appendix 1 Art. 5.3). Exempt: custom courses, the
  // borrowed-electives flag, and a predecessor/successor of a course that is
  // open to the track (`trackEquivalentCodes`, computed from the catalogue by
  // the rules builders). Never blocking; it is not in AI_ADD_TOLERATED_FINDINGS,
  // so the AI cannot add such a course (client and server share that list).
  if (rulesConfig.trackCode && !rulesConfig.borrowedElectives) {
    const trackCode = rulesConfig.trackCode;
    const equivalent = new Set(rulesConfig.trackEquivalentCodes || []);
    const foreign = plan
      .filter((p) => {
        const c = p.course;
        if (!c || p.displayType === "custom" || c.category === "custom") return false;
        if (!Array.isArray(c.tracks) || c.tracks.length === 0 || c.tracks.includes(trackCode)) return false;
        return !equivalent.has(c.code);
      })
      .map((p) => ({ code: p.course.code, name: p.course.name }));
    if (foreign.length > 0) {
      findings.push({
        type: "not_open_to_track",
        severity: "warning",
        blocking: false,
        items: foreign,
        data: { trackCode },
      });
    }
  }

  // ── 3. Total EC check (blocking if out of range) ───────────────────────
  const ecPerQuarter = Array.from({ length: periodCount }, (_, i) => i + 1).map((q) => ({
    quarter: q,
    ec: totEcQ(plan, q),
  }));

  // Total-EC completion gate. Sums the FULL EC of every course whose placement
  // STARTS within the checked range — the same full basis as ec_summary.total
  // (allEC) for any plan with no course starting past the range, so the gate
  // and the summary can never disagree on whether overflow credits count.
  // (Previously summed quarter-by-quarter via totEcQ, which silently DROPPED
  // the portion of a span course spilling past Q4 / Q2 — an inconsistent
  // verdict vs. ec_summary.total, which already counted it.)
  //
  // EC above a module column's maximum are planned but do not count towards
  // the degree (TUM FPSO Anlage 1: "maximal 15/35 Credits"), so the gate total
  // leaves them out — both bounds. Otherwise 115 counted + 5 surplus Flex EC
  // would pass the 120 floor, and the founder's 2026-10-09 decision (an
  // over-max column only warns) could never let a plan through: any surplus
  // above 4 EC would land on the 124 hard cap instead. 0 for every tenant
  // without moduleColumns, so their total is unchanged. The subtraction lives
  // in gateTotalEcOf (columnSurplusEc), shared with every AI-side caller.
  const moduleColumnTotals = columnTotalsOf(plan, moduleColumns, completedCredits, periodCount);
  const totalEC = gateTotalEcOf(plan, rulesConfig, completedCredits, periodCount);
  const totalNotCountedEC = columnSurplusEc(plan, rulesConfig, completedCredits, periodCount);
  const notCounted = totalNotCountedEC > 0 ? { notCounted: totalNotCountedEC } : {};
  // The column total is not y1Only-scoped, so its surplus can differ.
  const columnNotCountedEC = roundEc(moduleColumnTotals.reduce((s, c) => s + (c.ec - c.counted), 0));
  const allEC =
    plan.reduce((s, p) => s + (p.course.ec || 0), 0) + completedCredits.reduce((s, c) => s + (c?.ec || 0), 0);

  const hardMax = hardMaxOf({ maxTotalECHard, maxTotalEC });
  if (totalEC < minTotalEC) {
    findings.push({
      type: "total_ec_low",
      severity: "error",
      blocking: true,
      data: { total: totalEC, required: minTotalEC, max: maxTotalEC, y1Only, ...notCounted },
    });
  } else if (totalEC > hardMax) {
    findings.push({
      type: "total_ec_high",
      severity: "error",
      blocking: true,
      data: { total: totalEC, required: minTotalEC, max: hardMax, y1Only, ...notCounted },
    });
  } else if (totalEC > maxTotalEC) {
    findings.push({
      type: "total_ec_over_soft",
      severity: "warning",
      blocking: false,
      data: { total: totalEC, required: minTotalEC, max: maxTotalEC, hardMax, y1Only, ...notCounted },
    });
  }

  // ── 3b. Out-of-range placement (WARNING only) ──────────────────────────
  // Overflow credits COUNT toward totalEC above (they are part of allEC), but a
  // course sitting outside the congruence rule (past periodCount, or on a
  // quarter its catalogue entry doesn't run in) must not do so silently —
  // surface the placement so the student can move it. Normal plans (every
  // course on a legal placement) emit nothing.
  const outOfRange = plan
    .filter((p) => {
      const span = effectiveSpan(p);
      const course = span === (p.course?.span || 1) ? p.course : { ...p.course, span };
      return !allowedPeriods(course, periodCount, undefined, offset).includes(p.assignedQ);
    })
    .map((p) => ({
      code: p.course.code,
      name: p.course.name,
      assignedQ: p.assignedQ,
      lastQ: p.assignedQ + (effectiveSpan(p) - 1),
      // IDE spec S6: a graduation project placed before its earliest period.
      // Omitted unless the course carries one (only tudelft-ide rows do), so
      // every other tenant's item keeps its shape; the checklist row and the
      // PDF remark render for these items only.
      ...(p.course.earliestPeriod ? { earliestPeriod: p.course.earliestPeriod } : {}),
    }));
  if (outOfRange.length > 0) {
    findings.push({
      type: "placement_out_of_range",
      severity: "warning",
      blocking: false,
      items: outOfRange,
      data: { maxQuarter: periodCount, quarterLabel },
    });
  }

  // ── 4. PPD EC range (blocking) ─────────────────────────────────────────
  const ppdEC = ppdEcTotal(plan, completedCredits, periodCount);
  if (ppdMin !== null || ppdMax !== null) {
    if (ppdMin !== null && ppdEC < ppdMin) {
      findings.push({
        type: "ppd_low",
        severity: "error",
        blocking: true,
        data: { ppd: ppdEC, min: ppdMin, max: ppdMax },
      });
    } else if (ppdMax !== null && ppdEC > ppdMax) {
      findings.push({
        type: "ppd_high",
        severity: "error",
        blocking: true,
        data: { ppd: ppdEC, min: ppdMin, max: ppdMax },
      });
    }
  }

  // ── 4b. Generic per-category EC ranges (blocking) ──────────────────────
  // Mirrors the PPD check above for tenants with several independent credit
  // buckets (e.g. TUM SPO-2024: Mastermodule / Ergänzungen / Hochschulpraktika
  // / Forschungspraxis / Schlüsselkompetenzen / Thesis).
  const categoryTotals = categoryMinimums.map((rule) => ({
    ...rule,
    ec: categoryEcTotal(plan, rule.category, completedCredits, periodCount),
  }));

  for (const c of categoryTotals) {
    if (c.min != null && c.ec < c.min) {
      findings.push({
        type: "category_low",
        severity: "error",
        blocking: true,
        data: { category: c.category, label: c.label || c.category, ec: c.ec, min: c.min, max: c.max ?? null },
      });
    } else if (c.max != null && c.ec > c.max) {
      findings.push({
        type: "category_high",
        severity: "error",
        blocking: true,
        data: { category: c.category, label: c.label || c.category, ec: c.ec, min: c.min ?? null, max: c.max },
      });
    }
  }

  // ── 4c. SPO Appendix-1 elective master's-module columns ────────────────
  // Per-column EC floor (blocking) and ceiling (WARNING), plus a combined
  // floor across all columns (blocking). No-op when moduleColumns is empty
  // (generic tenants / tenants that haven't configured this).
  //
  // Over the ceiling is advisory since 2026-10-09 (founder decision): the
  // FPSO caps what a column COUNTS ("maximal 15 Credits"), it does not forbid
  // taking more. So the surplus is reported, and left out of the column total
  // below and of the total-EC check above (`counted`), but it no longer stops
  // the export. Still not in AI_ADD_TOLERATED_FINDINGS: the AI must not plan
  // credits that do not count.
  for (const c of moduleColumnTotals) {
    if (c.min != null && c.ec < c.min) {
      findings.push({
        type: "column_low",
        severity: "error",
        blocking: true,
        data: { key: c.key, n: c.n, label: c.label, ec: c.ec, min: c.min, max: c.max ?? null },
      });
    } else if (c.max != null && c.ec > c.max) {
      findings.push({
        type: "column_high",
        severity: "warning",
        blocking: false,
        data: {
          key: c.key,
          n: c.n,
          label: c.label,
          ec: c.ec,
          min: c.min ?? null,
          max: c.max,
          notCounted: roundEc(c.ec - c.counted),
        },
      });
    }
  }

  if (moduleColumnMinTotal != null) {
    // Counted EC only: a column's surplus above its max cannot fill the 60.
    const columnTotalEC = moduleColumnTotals.reduce((s, c) => s + c.counted, 0);
    if (columnTotalEC < moduleColumnMinTotal) {
      findings.push({
        type: "column_total_low",
        severity: "error",
        blocking: true,
        data: {
          ec: columnTotalEC,
          min: moduleColumnMinTotal,
          ...(columnNotCountedEC > 0 ? { notCounted: columnNotCountedEC } : {}),
        },
      });
    }
  }

  // ── 4d. Early elective column exam deadline (blocking) ─────────────────
  // FPSO §38(2): at least one module examination from Appendix-1 columns
  // 1-6 (i.e. any pillar column — excludes column 7 "Engineering
  // Flexibilization", which has track: null) must be completed by the
  // configured semester. No-op when unconfigured (generic tenants).
  // The deadline is a FRACTION of the degree, not an absolute period index:
  // on a longer plan it scales with n (planStructure.js's
  // scaledDeadlinePeriod), so an 8-semester student gets until Sem 4 for what
  // a 4-semester student must do by Sem 2. Identity at n === baseCount, so
  // no flag-off tenant's gate moves.
  const deadlinePeriod = scaledDeadlinePeriod(rulesConfig, moduleColumnDeadlineQuarter, periodCount);
  if (deadlinePeriod != null && moduleColumns.length > 0) {
    const pillarColumns = moduleColumns.filter((c) => c.track != null);
    const hasEarlyPillarCourse = plan.some((p) => {
      const col = courseModuleColumn(p.course, moduleColumns);
      return col && col.track != null && p.assignedQ <= deadlinePeriod;
    });
    // §8 amendment 2 — a completed-but-unplaced pillar-column course has no
    // quarter to compare against the deadline (it was already examined,
    // presumably before this plan even existed), so its mere presence
    // satisfies FPSO §38(2) regardless of timing.
    const hasCompletedPillarCourse = completedCredits.some((c) => {
      const col = courseModuleColumn(c, moduleColumns);
      return col && col.track != null;
    });
    if (pillarColumns.length > 0 && !hasEarlyPillarCourse && !hasCompletedPillarCourse) {
      findings.push({
        type: "column_deadline_missed",
        severity: "error",
        blocking: true,
        data: { deadlineQuarter: deadlinePeriod, quarterLabel },
      });
    }
  }

  // ── 5. Per-quarter workload (warnings only) ───────────────────────────
  // A stretched plan has no per-semester EC target, so it produces no
  // per-semester workload warnings either (planStructure.js isStretchedPlan,
  // owner decision 2026-08-22). Both findings are advisory and gate nothing,
  // so suppressing them removes nagging, not a safety net. Unchanged at
  // n === baseCount, which is every flag-OFF tenant.
  const stretched = isStretchedPlan(rulesConfig, periodCount);
  const { overload: overloadThreshold, underload: underloadThreshold } = scaledWorkloadBand(rulesConfig, periodCount);
  const overloadedQuarters = stretched ? [] : ecPerQuarter.filter((q) => q.ec > overloadThreshold);
  const underloadedQuarters = stretched ? [] : ecPerQuarter.filter((q) => q.ec < underloadThreshold && q.ec > 0);

  if (overloadedQuarters.length > 0) {
    findings.push({
      type: "workload_overload",
      severity: "warning",
      blocking: false,
      // `remediable: false` = the compulsory, single-period courses alone already
      // breach the ceiling, so no drop or re-placement can clear it.
      //
      // The case this was written for is gone: TU Delft SP/SE used to pin
      // AE4900/4901/4902/4903 (5 EC each) plus AE4870B into Q2 — 23 EC against
      // a 19 EC ceiling before the student picked anything — but the 2026-2027
      // study guide lists those four under "Choose at least 2 courses" and has
      // dropped AE4870B, so migration 0034 made all five electives. Max pinned
      // EC for any TU Delft track/profile is now 16, i.e. this branch is
      // unreachable from real tudelft data. It still guards TUM and any future
      // catalogue.
      items: overloadedQuarters.map((q) => {
        const pinnedEC = immovableEcInQuarter(plan, q.quarter);
        return { ...q, pinnedEC, remediable: pinnedEC <= overloadThreshold };
      }),
      data: { threshold: overloadThreshold, quarterLabel },
    });
  }

  if (underloadedQuarters.length > 0) {
    findings.push({
      type: "workload_underload",
      severity: "warning",
      blocking: false,
      items: underloadedQuarters,
      data: { threshold: underloadThreshold, quarterLabel },
    });
  }

  // ── 7. EC summary (always present) ────────────────────────────────────
  findings.push({
    type: "ec_summary",
    severity: "info",
    blocking: false,
    data: {
      total: allEC,
      ppd: ppdEC,
      quarters: ecPerQuarter,
      categories: categoryTotals,
      columns: moduleColumnTotals,
      columnTotalMin: moduleColumnMinTotal,
      quarterLabel,
    },
  });

  // ── Result ────────────────────────────────────────────────────────────
  const hasBlockingErrors = findings.some((f) => f.blocking && f.severity === "error");
  const hasErrors = hasBlockingErrors;
  const hasWarnings = findings.some((f) => !f.blocking && f.severity === "warning");

  // Surface explicit prerequisite-ordering violations (both courses present in
  // the plan but mis-sequenced) so the submission gate can promote them to
  // blocking without re-parsing. "missing from plan" prereqs stay advisory.
  // `remediable` distinguishes "this student mis-sequenced two courses they
  // could have sequenced (or could swap out)" from "the catalogue offers the
  // prerequisite only AFTER its dependent AND both are compulsory, so no plan
  // can satisfy it". Real TU Delft case: AE4870A Rocket Motion runs Q3 and is
  // listed as a prerequisite of AE4870B Re-Entry Systems, which runs Q2 — both
  // periods confirmed correct against TU Delft, so the pair is a cross-YEAR
  // sequence that a single-year planner cannot express, and both courses are
  // `type:"profile"` so neither can be dropped. Same shape for AE4206-24
  // Turbomachinery (Q3) -> AE4263 (Q2). Blocking submission on those stranded
  // four of twelve track/profile combinations (ASM/SFS, SP/SE, SP/SF via
  // AE4870; FPP/PS via AE4206-24) with no action available to the student.
  //
  // A course is split into TWO violation rows when it carries a mix, so the
  // blocking row never tells a student to move a course the catalogue pins:
  // the remediable issues block, the rest are acknowledged.
  const prereqFinding = findings.find((f) => f.type === "prerequisite");
  const orderingViolations = [];
  for (const it of prereqFinding?.items || []) {
    const issues = (it.issues || []).filter((s) => ORDERING_ISSUE_RE.test(s));
    if (issues.length === 0) continue;
    const unmetByReq = new Map((it.unmet || []).filter((u) => u.reason === "ordering").map((u) => [u.req, u]));
    // Fail SAFE, matching orderingIsSchedulable: an issue string with no
    // matching `unmet` entry (a caller-supplied result, a future refactor)
    // stays blocking rather than being silently excused.
    const isStuck = (issue) => unmetByReq.get(issue.split(" ")[0])?.remediable === false;
    const remediableIssues = issues.filter((s) => !isStuck(s));
    const strandedIssues = issues.filter(isStuck);
    if (remediableIssues.length > 0) {
      orderingViolations.push({ code: it.code, name: it.name, issues: remediableIssues, remediable: true });
    }
    if (strandedIssues.length > 0) {
      orderingViolations.push({ code: it.code, name: it.name, issues: strandedIssues, remediable: false });
    }
  }

  let summary = "";
  if (hasBlockingErrors) {
    const reasons = [];
    if (findings.some((f) => f.type === "total_ec_low")) reasons.push(`total EC below the ${minTotalEC} EC minimum`);
    if (findings.some((f) => f.type === "total_ec_high")) reasons.push(`total EC exceeds the ${hardMax} EC maximum`);
    if (findings.some((f) => f.type === "ppd_low")) reasons.push(`PPD EC below the required ${ppdMin} EC`);
    if (findings.some((f) => f.type === "ppd_high")) reasons.push(`PPD EC exceeds the permitted ${ppdMax} EC`);
    for (const f of findings.filter((f) => f.type === "category_low")) {
      reasons.push(`${f.data.label} EC below the required ${f.data.min} EC`);
    }
    for (const f of findings.filter((f) => f.type === "category_high")) {
      reasons.push(`${f.data.label} EC exceeds the permitted ${f.data.max} EC`);
    }
    for (const f of findings.filter((f) => f.type === "column_low")) {
      reasons.push(`Column ${f.data.n} (${f.data.label}) EC below the required ${f.data.min} EC`);
    }
    if (findings.some((f) => f.type === "column_total_low")) {
      const f = findings.find((f) => f.type === "column_total_low");
      reasons.push(`master's-module EC below the required ${f.data.min} EC total across columns`);
    }
    if (findings.some((f) => f.type === "column_deadline_missed")) {
      const f = findings.find((f) => f.type === "column_deadline_missed");
      reasons.push(
        `no elective master's-module column exam scheduled by ${f.data.quarterLabel}${f.data.deadlineQuarter}`
      );
    }
    summary = `Submission not permitted: ${reasons.join("; ")}.`;
  } else if (hasWarnings) {
    const warns = [];
    if (conflicts.length > 0) warns.push("prerequisite sequence violations");
    if (findings.some((f) => f.type === "missing_compulsory")) warns.push("compulsory course omissions");
    if (findings.some((f) => f.type === "superseded_course")) warns.push("superseded courses counted twice");
    if (findings.some((f) => f.type === "workload_overload")) warns.push("quarterly workload exceedance");
    if (findings.some((f) => f.type === "workload_underload")) warns.push("quarterly workload below minimum");
    if (findings.some((f) => f.type === "placement_out_of_range")) warns.push("out-of-range course placement");
    if (findings.some((f) => f.type === "not_open_to_track")) warns.push("courses from another programme");
    if (findings.some((f) => f.type === "column_high")) warns.push("column EC above the maximum that do not count");
    summary = `Mandatory requirements satisfied. Advisory remarks: ${warns.join("; ")}.`;
  } else {
    summary = "The study plan satisfies all programme requirements and is ready for submission.";
  }

  return { findings, summary, hasErrors, hasBlockingErrors, hasWarnings, orderingViolations };
}

function findingScope(finding) {
  return finding.data?.category || finding.data?.key || finding.data?.quarter || "";
}

function findingItemKey(item) {
  if (typeof item === "string") return item;
  if (item?.code || item?.name) return item.code || item.name;
  if (item?.quarter != null) return `quarter:${item.quarter}`;
  if (item?.a?.code && item?.b?.code) return [item.a.code, item.b.code].sort().join("+");
  return JSON.stringify(item);
}

function findingPenalty(finding, item) {
  const data = finding.data || {};
  switch (finding.type) {
    case "total_ec_low":
      return Math.max(0, Number(data.required) - Number(data.total));
    case "total_ec_high":
      return Math.max(0, Number(data.total) - Number(data.max));
    case "ppd_low":
      return Math.max(0, Number(data.min) - Number(data.ppd));
    case "ppd_high":
      return Math.max(0, Number(data.ppd) - Number(data.max));
    case "category_low":
    case "column_low":
    case "column_total_low":
      return Math.max(0, Number(data.min) - Number(data.ec));
    case "category_high":
    case "column_high":
      return Math.max(0, Number(data.ec) - Number(data.max));
    case "workload_overload":
      return Number(item?.ec) || 1;
    case "workload_underload":
      return -(Number(item?.ec) || 0);
    case "placement_out_of_range":
      return Math.max(0, Number(item?.lastQ) - Number(data.maxQuarter));
    case "prerequisite":
      return Math.max(1, (item?.issues || item?.unmet || []).length);
    default:
      return 1;
  }
}

function findingEntries(result) {
  const entries = new Map();
  for (const finding of result?.findings || []) {
    const scope = findingScope(finding);
    if (Array.isArray(finding.items) && finding.items.length > 0) {
      for (const item of finding.items) {
        entries.set(`${finding.type}:${scope}:${findingItemKey(item)}`, findingPenalty(finding, item));
      }
    } else {
      entries.set(`${finding.type}:${scope}`, findingPenalty(finding));
    }
  }
  return entries;
}

// Finding types an AI-accepted ADD is allowed to introduce — all three are
// soft, student-rebalanceable signals, not correctness failures. SINGLE SOURCE
// OF TRUTH for both sides of the suggestion pipeline: src/App.jsx's
// aiApplyBlocked (the client's accept-time guard) and
// api/_lib/suggestionVerifier.js's apply-guard parity check. They used to
// disagree — the server only rejected `blocking && error` findings, so it
// happily shipped a card whose add raised a non-blocking `workload_overload`
// warning, and the client then refused it with "couldn't be added at that
// quarter". Anything not listed here must be caught server-side BEFORE the
// card reaches the student. A lone removal and a swap tolerate the same list —
// see findRemovalBlockingFindings for what each type means on a removal.
//
// `superseded_course` is here because leaving it out inverted its own purpose,
// caught by the ec-math-verifier agent before this shipped. It is raised BY
// adding the successor to a plan that still holds a predecessor — which is
// exactly the repair the five ASM/SFS plans need, and exactly what
// buildFixPrompt tells the coach to do. Outside this list the guard refused
// that add with "AE4ASM010 couldn't be added at that quarter", a message no
// different quarter and no regenerate could ever clear: remove-then-add
// worked, add-then-remove was refused, and nothing told the student which
// order to click. A purely observational warning has no business in the apply
// guard.
export const AI_ADD_TOLERATED_FINDINGS = ["workload_underload", "total_ec_over_soft", "superseded_course"];

// excludeTypes: finding types to skip entirely — needed for workload_underload,
// whose scope key only exists once a quarter has *some* EC (see the `q.ec > 0`
// guard in runValidation's underload check). A pure addition can never reduce a
// quarter's EC, so it can never make underload genuinely worse — but the first
// course landed in a previously-empty (0 EC) quarter always looks like a
// brand-new finding (`!beforeEntries.has(key)`) purely because that quarter was
// invisible to the check before. Callers that only add courses (never remove)
// should pass `["workload_underload"]` here so filling a light/empty quarter —
// which is exactly what AI suggestions targeting light quarters are for — isn't
// mistaken for a regression. Removal callers should NOT exclude it for that
// reason: dropping a course really can push a quarter's EC down into underload,
// so for a removal it is a real finding, not an artifact. Whether an AI removal
// may go ahead anyway is a separate policy call, made once for both client and
// server in findRemovalBlockingFindings (it may — see there).
export function findNewValidationFindings(
  before,
  after,
  rulesConfig,
  completedCredits = [],
  completedCodes = new Set(),
  excludeTypes = [],
  periodCount = 4,
  // The student's intake offset (0 = autumn). Until 2026-09-08 this function
  // and everything downstream of it validated at 0 unconditionally, so a
  // spring student's apply-guard judged their plan in a September student's
  // columns: an add or move landing in a period the catalogue genuinely does
  // offer them reads as a fresh `placement_out_of_range` and the change is
  // refused, with no way for the student to talk it out of the verdict.
  //
  // Client/server parity is preserved rather than repaired here -- BOTH sides
  // dropped it at the same call (api/_lib/suggestionVerifier.js passes offset
  // to its own runValidation at :494 and :514, but not into findAddBlocking-
  // Findings). They agreed on the wrong answer; they now agree on the right
  // one. Change one side without the other and you introduce the client/server
  // apply-guard parity trap AGENTS.md warns about.
  //
  // The before/after diff does NOT make the offset cancel out. A finding
  // present on both sides cancels; the whole point of this function is the
  // findings only `after` has, and a placement finding is exactly that.
  offset = 0
) {
  // See runValidation's identical boundary-normalization comment. Delegates
  // to runValidation for its own EC math (already normalized there too), but
  // normalized here as well so this function's contract holds independent of
  // that internal delegation.
  before = withSpanOverrides(before);
  after = withSpanOverrides(after);
  return diffNewFindings(
    runValidation(before, rulesConfig, completedCredits, completedCodes, periodCount, offset),
    runValidation(after, rulesConfig, completedCredits, completedCodes, periodCount, offset),
    excludeTypes
  );
}

// The body of findNewValidationFindings, on two runValidation results rather
// than two plans, so whatIfAdd can validate the unchanged plan ONCE for every
// Browse candidate instead of once per candidate.
function diffNewFindings(beforeResult, afterResult, excludeTypes = []) {
  const beforeEntries = findingEntries(beforeResult);
  return (afterResult.findings || [])
    .filter((finding) => !excludeTypes.includes(finding.type))
    .filter((finding) => {
      const scope = findingScope(finding);
      if (!Array.isArray(finding.items) || finding.items.length === 0) {
        const key = `${finding.type}:${scope}`;
        return !beforeEntries.has(key) || findingPenalty(finding) > beforeEntries.get(key) + 0.001;
      }
      return finding.items.some((item) => {
        const key = `${finding.type}:${scope}:${findingItemKey(item)}`;
        return !beforeEntries.has(key) || findingPenalty(finding, item) > beforeEntries.get(key) + 0.001;
      });
    });
}

function ecSummaryOf(result) {
  return result.findings.find((finding) => finding.type === "ec_summary")?.data || {};
}

// Requirement rows from an ec_summary, keyed so before/after can be paired.
// Column first, then PPD, then category: the most specific requirement a
// course closes is the one Browse names first.
function requirementRows(result, rulesConfig) {
  const data = ecSummaryOf(result);
  const rows = [];
  for (const c of data.columns || []) {
    rows.push({ kind: "column", key: c.key, label: c.label, ec: c.ec, min: c.min ?? null, max: c.max ?? null });
  }
  if (rulesConfig.ppdMin != null || rulesConfig.ppdMax != null) {
    rows.push({
      kind: "ppd",
      key: "ppd",
      label: "PPD",
      ec: data.ppd,
      min: rulesConfig.ppdMin ?? null,
      max: rulesConfig.ppdMax ?? null,
    });
  }
  for (const c of data.categories || []) {
    rows.push({
      kind: "category",
      key: c.category,
      label: c.label || c.category,
      ec: c.ec,
      min: c.min ?? null,
      max: c.max ?? null,
    });
  }
  return rows;
}

/**
 * What adding ONE entry would change, for Browse's fit line (browse-relevance
 * spec §6.1). Every EC number here comes from runValidation, so a card can
 * never disagree with the sidebar after the real add.
 *
 *   reduces     requirements (module column, PPD, category) that were below
 *               their minimum and that this add moves toward it: `ecClosed`
 *               is the part of the gap it fills, `ecLeftAfter` what remains.
 *               `gapBefore` is the gap before the add. An add that overshoots
 *               a capped requirement is reported only as `full`.
 *               The whole-plan total is never a reduce: every course would
 *               "count" toward it, so it says nothing about fit. (Going over
 *               the hard total still arrives as a total_ec_high newFinding.)
 *   newFindings findNewValidationFindings' answer for this add, minus
 *               workload_underload (an add can only fill a quarter, see
 *               findNewValidationFindings' excludeTypes note).
 *   full        requirements this add pushes over their maximum
 *               (category_high / column_high / ppd_high it introduces).
 *
 * @param {Array} plan            the plan as validated (same wrap as liveValidation)
 * @param {object} entry          a mkPlanEntry() result for the candidate
 * @param {object} [beforeResult] runValidation(plan, ...) when the caller
 *   already has it — Browse asks this for every candidate of one plan.
 */
export function whatIfAdd(
  plan,
  entry,
  rulesConfig = {},
  completedCredits = [],
  completedCodes = new Set(),
  periodCount = 4,
  offset = 0,
  beforeResult = null
) {
  const before =
    beforeResult ||
    runValidation(withSpanOverrides(plan), rulesConfig, completedCredits, completedCodes, periodCount, offset);
  const after = runValidation(
    withSpanOverrides([...plan, entry]),
    rulesConfig,
    completedCredits,
    completedCodes,
    periodCount,
    offset
  );

  const beforeRows = new Map(requirementRows(before, rulesConfig).map((row) => [`${row.kind}:${row.key}`, row]));
  const reduces = [];
  for (const row of requirementRows(after, rulesConfig)) {
    const prev = beforeRows.get(`${row.kind}:${row.key}`);
    if (!prev || row.min == null || !(prev.ec < row.min) || !(row.ec > prev.ec)) continue;
    // An add that overshoots a capped requirement is reported as `full`, not
    // also as closing it ("Research practice is full" next to "Counts toward
    // Research practice" would contradict itself).
    if (row.max != null && row.ec > row.max) continue;
    reduces.push({
      kind: row.kind,
      key: row.key,
      label: row.label,
      gapBefore: Math.round((row.min - prev.ec) * 10) / 10,
      // Rounded to 1 dp like planConstraints.js, so a card never shows
      // 4.999999 next to a sidebar row reading 5.
      ecClosed: Math.round((Math.min(row.ec, row.min) - prev.ec) * 10) / 10,
      ecLeftAfter: Math.max(0, Math.round((row.min - row.ec) * 10) / 10),
    });
  }

  const newFindings = diffNewFindings(before, after, ["workload_underload"]);
  const full = [];
  for (const finding of newFindings) {
    if (finding.type === "category_high") {
      full.push({ kind: "category", key: finding.data.category, label: finding.data.label });
    } else if (finding.type === "column_high") {
      full.push({ kind: "column", key: finding.data.key, label: finding.data.label });
    } else if (finding.type === "ppd_high") {
      full.push({ kind: "ppd", key: "ppd", label: "PPD" });
    }
  }

  return { reduces, newFindings, full };
}

/**
 * The apply-guard verdict for a set of ADDS: findNewValidationFindings plus the
 * one exception it cannot express on its own.
 *
 * `workload_overload` is refused when the AI put a course in a heavy period —
 * correctly, because a lighter period was available and the card should have
 * used it. But when the added course fits in NO period the catalogue offers it
 * in, the overload is a property of the plan's total load, not of the AI's
 * choice, and refusing it leaves the student with no route at all. Live case:
 * a TUM plan at 110 EC with the 11 EC forschungspraxis block still missing —
 * research practice is min 11 / max 11, so the plan CANNOT be completed without
 * that 11 EC landing in some semester, and with the four semesters at 28/27/25/30
 * against a 35 EC guideline every one of them tips over. The repair produced a
 * complete, in-band, zero-blocking-findings plan and the guard threw it away
 * with "The AI could not produce a fully verified repair".
 *
 * So: if the ONLY objection is period load, and NO period of the plan — not
 * merely none of the ones this course is offered in — has room for a course
 * this size, the finding is tolerated. The warning still shows in the checklist
 * and the student can rebalance by dragging their own courses, which is a MOVE:
 * something the add/remove suggestion protocol cannot express, so refusing the
 * card just strands them.
 *
 * Measuring against every period, not just the offered ones, is what keeps this
 * narrow. A Q2-only elective that overloads Q2 while Q3 sits empty stays blocked
 * — the plan has room, so either a different period or a different course was
 * available and the suggestion should have used it. Only a plan with no room
 * anywhere earns the exemption. Any other finding type present and the adds are
 * blocked exactly as before.
 *
 * @param {Array} before      plan before the change (removals already applied)
 * @param {Array} after       plan after the change (removals + adds)
 * @param {string[]} addedCodes  the codes `after` adds over `before`
 * @returns {object[]}  findings that block the apply; empty means go ahead
 */
export function findAddBlockingFindings(
  before,
  after,
  addedCodes,
  rulesConfig,
  completedCredits = [],
  completedCodes = new Set(),
  excludeTypes = AI_ADD_TOLERATED_FINDINGS,
  periodCount = 4,
  // Passed straight through to findNewValidationFindings -- see its comment.
  // The headroom math below is deliberately offset-free: totEcQ sums a student
  // period's own load, which is the same number whatever catalogue slot that
  // period maps to.
  offset = 0,
  // The plan the "no period has room" exemption is measured on. Defaults to
  // `before`. A swap passes the plan with its removals already applied: the
  // findings are still compared against the original plan, but room the
  // removal itself frees means the overload was avoidable.
  headroomBase = before
) {
  // See runValidation's identical boundary-normalization comment. Needed here
  // directly (not just via the findNewValidationFindings delegation below)
  // because the headroom/perPeriodEcOf math further down reads `before`/
  // `after` itself via totEcQ/perPeriodEcOf, not through runValidation.
  before = withSpanOverrides(before);
  after = withSpanOverrides(after);
  const findings = findNewValidationFindings(
    before,
    after,
    rulesConfig,
    completedCredits,
    completedCodes,
    excludeTypes,
    periodCount,
    offset
  );
  if (findings.length === 0) return findings;
  if (!findings.every((f) => f.type === "workload_overload")) return findings;
  const { overload: overloadEC } = scaledWorkloadBand(rulesConfig, periodCount);
  const headroom = Array.from({ length: periodCount }, (_, i) => i + 1).map(
    (q) => overloadEC - totEcQ(withSpanOverrides(headroomBase || []), q)
  );
  const codes = new Set(addedCodes || []);
  let measured = 0;
  for (const p of after || []) {
    if (!codes.has(p.course?.code)) continue;
    measured++;
    if (headroom.some((h) => h + 1e-9 >= perPeriodEcOf(p.course))) return findings;
  }
  // Nothing measurable (caller declared no adds, or none of them are in
  // `after`): fail SAFE and keep blocking rather than excuse an overload whose
  // cause we could not check.
  return measured > 0 ? [] : findings;
}

/**
 * The removals an AI-suggested ADD needs in order to be applicable.
 *
 * api/_lib/suggestionVerifier.js checks a suggestion as a PACKAGE: its
 * apply-guard baseline is the plan with the suggested removals already
 * applied, so "remove an 11 EC module, add the 11 EC Term Project" verifies
 * clean. The student, though, gets two independent buttons and can only press
 * one at a time — and src/App.jsx's aiApplyBlocked judged the add against the
 * plan as it still stands, removals unspent. So the verifier passed the card
 * and the client then refused it. Live case: TUM caps a plan at 120 EC
 * (124 hard) and forschungspraxis is min 11 / max 11, so a student near the cap
 * with no research practice MUST swap something out for LRG0002 Term Project —
 * and every ordering of the two clicks failed.
 *
 * Tightening the verifier instead would be the wrong repair: it would make a
 * mandatory swap unsuggestable and leave that student with no way to fix the
 * plan at all.
 *
 * Returns the smallest prefix (by EC, largest first) of `removalCandidates`
 * that makes the net change clean, or `null` when no subset does. `[]` means
 * the add stands on its own. The test is always net — original plan vs. plan
 * with the removals AND the add applied — so a removal that breaks something
 * on its own (dropping the last course in a category) is rejected too.
 *
 * @param {Array} plan                current plan entries
 * @param {Array} addEntries          entries being added
 * @param {Array} removalCandidates   plan entries the AI proposed removing
 * @returns {Array|null}
 */
export function pairedRemovalsForAdd(
  plan,
  addEntries,
  removalCandidates,
  rulesConfig,
  completedCredits = [],
  completedCodes = new Set(),
  excludeTypes = AI_ADD_TOLERATED_FINDINGS,
  periodCount = 4,
  // Threaded on to findAddBlockingFindings. Without it this search judges every
  // candidate swap in a September student's columns, so for a spring student it
  // can report "no removal makes this add legal" when one does.
  offset = 0
) {
  const clean = (removals) =>
    findSwapBlockingFindings(
      plan,
      removals,
      addEntries,
      rulesConfig,
      completedCredits,
      completedCodes,
      excludeTypes,
      periodCount,
      offset
    ).length === 0;
  if (clean([])) return [];
  // Order matters, and semester comes before size. An add is typically blocked
  // on TWO budgets at once — the plan-wide EC cap AND the period ceiling of the
  // period it lands in — and only a removal from that same period relieves
  // both. Ranking purely by EC picks a big course from some other period,
  // clears the total, leaves `workload_overload` standing, and the swap is
  // refused for a reason the removal never addressed.
  const addPeriods = new Set(addEntries.map((e) => e.assignedQ));
  const ranked = (removalCandidates || [])
    .slice()
    .sort(
      (a, b) =>
        Number(addPeriods.has(b.assignedQ)) - Number(addPeriods.has(a.assignedQ)) ||
        (b.course?.ec || 0) - (a.course?.ec || 0)
    );
  for (let n = 1; n <= ranked.length; n++) {
    const take = ranked.slice(0, n);
    if (clean(take)) return take;
  }
  return null;
}

/**
 * The apply-guard verdict for a SWAP: `removeEntries` leave the plan and
 * `addEntries` join it in ONE step. Always judged net — the original plan
 * against the plan with both applied — with the same tolerated finding types
 * as an add, so a removal that would strand the plan below the minimum total
 * on its own is fine exactly when the add restores it.
 *
 * Shared by api/_lib/suggestionVerifier.js (which accepts a below-minimum
 * removal only when its paired add makes this empty) and src/hooks/
 * usePlanEdits.js's Swap button (which applies the pair only when this is
 * empty). Same helper, same excludeTypes, same baseline plan on both sides —
 * that is the client/server apply-guard parity.
 *
 * The "no period has room" overload exemption is measured on the plan with the
 * removals applied (findAddBlockingFindings' headroomBase): a removal that
 * frees room makes the overload avoidable, so the swap is refused.
 *
 * workload_underload is tolerated here even though a removal can genuinely
 * cause it (findNewValidationFindings' doc says removal callers should NOT
 * exclude it). Deliberate: pairedRemovalsForAdd, the older add-with-removal
 * path, has always judged the combined change with AI_ADD_TOLERATED_FINDINGS,
 * and a swap is the same combined change, so the two must agree. The
 * underload stays visible in the plan checklist either way.
 *
 * @returns {object[]}  findings that block the swap; empty means go ahead
 */
export function findSwapBlockingFindings(
  plan,
  removeEntries,
  addEntries,
  rulesConfig,
  completedCredits = [],
  completedCodes = new Set(),
  excludeTypes = AI_ADD_TOLERATED_FINDINGS,
  periodCount = 4,
  offset = 0
) {
  const dropped = new Set((removeEntries || []).map((e) => e.course?.code));
  const next = (plan || []).filter((p) => !dropped.has(p.course?.code)).concat(addEntries || []);
  return findAddBlockingFindings(
    plan,
    next,
    (addEntries || []).map((e) => e.course?.code),
    rulesConfig,
    completedCredits,
    completedCodes,
    excludeTypes,
    periodCount,
    offset,
    (plan || []).filter((p) => !dropped.has(p.course?.code))
  );
}

/**
 * The apply-guard verdict for a LONE removal: `removeEntries` leave the plan
 * and nothing joins it. SINGLE SOURCE for both ends — src/hooks/usePlanEdits.js
 * aiApplyBlocked (the student's Remove on an AI removal card) and
 * api/_lib/suggestionVerifier.js (via removalNeedsSwap: an unpaired removal is
 * approved only when this is empty; otherwise it must travel as a swap).
 *
 * Rule: a removal is blocked only when it creates or worsens a finding
 * (findNewValidationFindings against the plan as it is), ignoring the same
 * AI_ADD_TOLERATED_FINDINGS a swap and an add ignore. What that means for a
 * removal, type by type:
 *   - total_ec_over_soft — a severity ladder, not a new problem. A removal only
 *     ever lowers the total, so this type can only appear "new" when a plan
 *     over the hard cap (total_ec_high) steps down into the soft band: TUM
 *     126 -> 122 or 124, exactly where computeRemovalPlan's "Plan total is
 *     over the maximum" picks land. That is an improvement on the same
 *     dimension. Stepping below the minimum is total_ec_low and still blocks.
 *   - workload_underload — tolerated (decided 2026-09-25). It is a non-blocking
 *     warning the student fixes by moving their own courses, the server has
 *     always approved it on a lone removal, and a swap already tolerates it
 *     (see findSwapBlockingFindings). TUM's floor is 25 EC per semester, so
 *     refusing it would refuse most over-max removals from a 27-30 EC
 *     semester. It stays visible in the plan checklist.
 *   - superseded_course — a removal can only clear it, never raise it.
 * Everything else a removal can cause — total_ec_low, a category or module
 * column minimum, a planned course losing its prerequisite, a missed column
 * deadline — blocks on both sides.
 *
 * Before this existed the two sides disagreed: the server asked only about
 * total_ec_low, the client refused any finding type the plan did not already
 * have. The server approved TUM's over-max removals and the student's click
 * then refused them ("It would create: total_ec_over_soft"), while a removal
 * that broke a category minimum passed the server and was refused the same way.
 *
 * @returns {object[]}  findings that block the removal; empty means go ahead
 */
export function findRemovalBlockingFindings(
  plan,
  removeEntries,
  rulesConfig,
  completedCredits = [],
  completedCodes = new Set(),
  periodCount = 4,
  offset = 0
) {
  const dropped = new Set((removeEntries || []).map((e) => e.course?.code));
  const next = (plan || []).filter((p) => !dropped.has(p.course?.code));
  return findNewValidationFindings(
    plan,
    next,
    rulesConfig,
    completedCredits,
    completedCodes,
    AI_ADD_TOLERATED_FINDINGS,
    periodCount,
    offset
  );
}

/**
 * Whether removing `removeEntries` on their own is refused — i.e. the removal
 * is acceptable only as a swap (see findSwapBlockingFindings). Exactly
 * "findRemovalBlockingFindings is non-empty", so "needs a swap" on the server
 * means "the Remove button alone would refuse this" on the client.
 */
export function removalNeedsSwap(
  plan,
  removeEntries,
  rulesConfig,
  completedCredits = [],
  completedCodes = new Set(),
  periodCount = 4,
  offset = 0
) {
  return (
    findRemovalBlockingFindings(plan, removeEntries, rulesConfig, completedCredits, completedCodes, periodCount, offset)
      .length > 0
  );
}
