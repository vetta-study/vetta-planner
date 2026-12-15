/**
 * Pure plan-level helpers extracted from App.jsx for testability.
 * All functions are stateless and have no side effects.
 */

import {
  allowedPeriods,
  catalogueSlotOf,
  earliestPeriodForSlots,
  lastAllowedPeriod,
  periodForSlot,
} from "./planStructure.js";

/**
 * Return the plan array that is currently active.
 * When Plan B is selected and non-null, use planB; otherwise fall back to planA.
 * This is the ENG-001 invariant: share/validate always uses the active variant.
 *
 * @param {"A"|"B"} activePlan
 * @param {Array}   planA
 * @param {Array|null} planB
 * @returns {Array}
 */
export function selectActivePlan(activePlan, planA, planB) {
  return activePlan === "B" && planB ? planB : planA;
}

/**
 * Return true if the plan already contains at least one non-compulsory entry.
 * Used by the hydration effect to decide whether to overwrite local work on
 * sign-in (ENG-005 invariant: never replace electives the user has already added).
 *
 * @param {Array|null|undefined} plan
 * @returns {boolean}
 */
export function hasLocalElectives(plan) {
  return Array.isArray(plan) && plan.some((p) => !p.compulsory);
}

/**
 * Has this student finished the setup wizard? Two independent arrival paths
 * ask it — the landing "Resume Planning" CTA and the resumeAtPlanner effect,
 * both in App.jsx — and they used to disagree.
 *
 * `aboutDone` alone is not enough: it is only written by the two "About You"
 * exits, so walking BACK to that step without pressing Continue again leaves
 * it false. A real TUM session was observed with `aboutDone:false` and 20
 * saved electives. A saved elective is the durable proof, because mkPlan()
 * pre-fills every compulsory course, so plan length proves nothing.
 *
 * @param {Array} plan the locally-saved Plan A
 * @param {boolean} aboutDone persisted "About You was completed" flag
 */
export function isPastWizard(plan, aboutDone) {
  return aboutDone === true || hasLocalElectives(plan);
}

/**
 * Quarter numbers to render for a given year tab. TUM shows one semester pair
 * per year (Year 1 -> [1,2], Year 2 -> [3,4]); non-TUM tenants always show all
 * four quarters in one view. Shared by the Configure overlay's Plan B grid and
 * the Compare overlay so the year-tab -> quarter mapping never drifts between
 * the two.
 *
 * `periodsPerYear` (default 2, TUM's own cadence) and `periodCount` (default
 * 4, non-TUM's own single-year span) are optional multi-semester-plan
 * generalizations (planStructure.js) — omitting both reproduces today's
 * fixed-4-quarter behavior exactly.
 *
 * @param {boolean} isTUM
 * @param {number} yv
 * @param {number} [periodsPerYear=2]
 * @param {number} [periodCount=4]
 * @returns {number[]}
 */
export function quartersForYear(isTUM, yv, periodsPerYear, periodCount) {
  if (!isTUM) return Array.from({ length: periodCount || 4 }, (_, i) => i + 1);
  var p = periodsPerYear || 2;
  var start = (yv - 1) * p + 1;
  var qs = Array.from({ length: p }, (_, i) => start + i);
  // With an explicit periodCount, never emit a period past it — an odd n
  // (e.g. 5) otherwise renders a phantom last-year card (Sem 6) in both the
  // planner grid and the PDF. Callers that omit periodCount (Configure/
  // Compare overlays) keep the full periodsPerYear row, as before.
  return periodCount ? qs.filter((q) => q <= periodCount) : qs;
}

/**
 * Inverse of quartersForYear: which year tab shows a given quarter. Non-TUM
 * tenants only have one year tab worth of quarters, so always 1.
 *
 * @param {boolean} isTUM
 * @param {number} q
 * @param {number} [periodsPerYear=2]
 * @returns {number}
 */
export function yearForQuarter(isTUM, q, periodsPerYear) {
  if (!isTUM) return 1;
  var p = periodsPerYear || 2;
  return Math.floor((q - 1) / p) + 1;
}

/**
 * Pick the least-loaded quarter a course is actually offered in.
 *
 * Exists for the SPO module-columns onboarding page, where the student picks
 * ~60 EC of master's modules in one sitting with no semester control at all.
 * Placement there used to fall through to `course.quarters[0]`, and because
 * every TUM mastermodule is offered in [1,3], [2,4] or [1,2,3,4], `quarters[0]`
 * is ALWAYS 1 or 2 — so the whole 60 EC landed in Year 1, leaving Sem 1 and 2
 * overloaded and Sem 3 empty. An empty semester emits no warning (underload
 * requires ec > 0), so nothing on screen ever told the student to fix it.
 *
 * Greedy least-loaded placement instead: each pick goes to whichever of its
 * offered quarters currently carries the least EC. Ties break to the earliest
 * quarter so the result is deterministic and reads naturally (front-load).
 *
 * `reservedQuarter` is dropped from the candidates unless it is the course's
 * only option — on TUM that is Sem 4, which belongs to the 30 EC Masterarbeit.
 *
 * Assumes span-1 courses (a course sits wholly in its assigned quarter), which
 * holds for every course in the TUM catalogue. A multi-quarter course still
 * places validly, it just counts its full EC against its assigned quarter here.
 *
 * @param {Object} course
 * @param {Array<{course:Object, assignedQ:number}>} plan
 * @param {{reservedQuarter?: number, periodCount?: number, offset?: number}} [opts]
 *   periodCount: plan length (default 4). offset: the student's intake offset
 *   (default 0 = autumn, today's behaviour).
 * @returns {number|undefined} the chosen quarter, or undefined if the course
 *   declares no quarters at all (caller falls back to its own default)
 */
export function pickBalancedQuarter(course, plan, opts) {
  // A course that declares no offering at all still gets no opinion here — the
  // caller falls back to its own default. Checked BEFORE allowedPeriods, which
  // treats a MISSING `quarters` as open and would otherwise start answering for
  // courses this function has always declined.
  if (!course?.quarters?.length) return undefined;
  var periodCount = Number.isInteger(opts?.periodCount) ? opts.periodCount : 4;
  var offset = Number.isInteger(opts?.offset) ? opts.offset : 0;
  // Legal COLUMNS for this student, not raw catalogue slots — at offset 0 this
  // is exactly the old `course.quarters`, which is what kept this function
  // correct before intakes existed.
  var quarters = allowedPeriods(course, periodCount, undefined, offset);
  if (!quarters.length) return undefined;
  var reserved = opts?.reservedQuarter;
  var candidates = reserved == null ? quarters : quarters.filter((q) => q !== reserved);
  // Course only runs in the reserved quarter — placing it there beats refusing.
  if (!candidates.length) candidates = quarters;

  var load = {};
  candidates.forEach((q) => {
    load[q] = 0;
  });
  (plan || []).forEach((entry) => {
    if (load[entry.assignedQ] != null) load[entry.assignedQ] += entry.course?.ec || 0;
  });

  return candidates.reduce((best, q) => {
    // Strictly-less keeps the earliest quarter on a tie (candidates are in
    // catalogue order, which is ascending).
    return load[q] < load[best] ? q : best;
  }, candidates[0]);
}

/**
 * Build a plan entry for a newly-added course. Single source of truth for
 * displayType classification and default-quarter placement, shared by both
 * addToPlan (Plan A) and addToPlanB (Plan B) so the two variants never drift.
 *
 * @param {Object} course
 * @param {{isTUM?: boolean, preferQ3?: boolean, targetQ?: number, balanceAcross?: Array}} [opts]
 *   preferQ3: TUM Year-2 view — default WS electives (quarters including 3) to
 *   Sem 3 (Q3) instead of their catalogue-listed first quarter, so they land in
 *   the visible Sem 3 column. SS electives keep their default (Sem 2 stays Q2)
 *   because Sem 4 is reserved for the Masterarbeit.
 *   balanceAcross: the current plan. When given, placement is spread by
 *   pickBalancedQuarter instead of using quarters[0]/preferQ3 — see that
 *   function for why the module-columns page needs it. Ignored when targetQ
 *   names a quarter the course actually runs in, since that is an explicit
 *   choice by the student or the AI.
 *   targetQ: an explicit placement hint (the Browse semester filter, or the AI's
 *   intended quarter for a suggestion). Wins over balanceAcross/preferQ3/default
 *   when the course is actually offered that quarter; otherwise ignored so a
 *   course not offered in the requested quarter still lands validly.
 * @returns {{course:Object, assignedQ:number, displayType:string, compulsory:boolean}}
 */

// Seeds one COMPULSORY plan entry. `course.quarters` are CALENDAR slots;
// `assignedQ` is one of the STUDENT's own columns, and the two coincide only at
// offset 0 — so seeding straight from a slot puts every compulsory course of a
// spring student in an illegal column, where runValidation flags it
// `period_illegal` and no QPick exists to move it (compulsory entries have
// none). The thesis is the last thing a student does, so it pins to its LAST
// legal column; everything else takes its earliest.
//
// Both branches are guarded on `offset` so the autumn path is byte-identical:
// at offset 0 the slot/column mapping is the identity, and lastAllowedPeriod
// would additionally start honouring n > 4 and span, which would move the
// thesis of every existing multi-semester autumn plan. The guard is keyed on
// the `earliestPeriod` FIELD, never on n, for the same reason: only a course
// that carries it (tudelft-ide's graduation projects, IDE spec S6) takes the
// period-aware path at offset 0, so at n=8 it lands in period 7 (Y2 Q3-Q4).
// When no legal period exists (n too short for earliestPeriod + span) it
// falls back to the last period the span still fits in.
export function mkCompulsoryEntry(course, periodCount, offset) {
  var n = Number.isInteger(periodCount) ? periodCount : 4;
  var off = Number.isInteger(offset) ? offset : 0;
  var quarters = course.quarters || [];
  var q;
  if (course.category === "thesis") {
    if (course.earliestPeriod) {
      q = lastAllowedPeriod(course, n, undefined, off) ?? Math.max(1, n - (course.span || 1) + 1);
    } else {
      q = off
        ? (lastAllowedPeriod(course, n, undefined, off) ?? quarters[quarters.length - 1])
        : quarters[quarters.length - 1];
    }
  } else {
    q = off ? (earliestPeriodForSlots(quarters, n, off) ?? quarters[0]) : quarters[0];
  }
  return { course: course, assignedQ: q, displayType: course.type, compulsory: true };
}

// Year-layout placement (IDE spec S3.3). Only reached when the caller passes
// `yearAware` — under the year layout, where periods 5-8 are year 2 — so every
// other tenant keeps the slot-only logic in mkPlanEntry above.
//   - targetIsPeriod (an AI accept): the server already stamped a PERIOD, so a
//     legal one is taken as-is, year 2 included.
//   - otherwise a target <= periodsPerYear is a calendar SLOT (a Browse chip or
//     the quarter filter) and lands in the year tab the student is looking at.
//   - no usable target: the first legal period in the active year, else the
//     first legal period at all.
// Returns null when the course has no legal period, so the caller keeps its
// own default rather than placing it illegally.
function yearAwarePeriod(course, targetQ, periodCount, offset, opts) {
  var allowed = allowedPeriods(course, periodCount, undefined, offset);
  if (!allowed.length) return null;
  var ppy = Number.isInteger(opts.periodsPerYear) ? opts.periodsPerYear : 4;
  var activeYear = Number.isInteger(opts.activeYear) && opts.activeYear > 0 ? opts.activeYear : 1;
  var yearStart = (activeYear - 1) * ppy;
  if (opts.targetIsPeriod && targetQ && allowed.indexOf(targetQ) >= 0) return targetQ;
  if (targetQ && targetQ <= ppy && allowed.indexOf(yearStart + targetQ) >= 0) return yearStart + targetQ;
  var inYear = allowed.find((p) => p > yearStart && p <= yearStart + ppy);
  return inYear ?? allowed[0];
}

export function mkPlanEntry(course, opts) {
  var isTUM = !!opts?.isTUM;
  var preferQ3 = !!opts?.preferQ3;
  var targetQ = opts?.targetQ;
  var balanceAcross = opts?.balanceAcross;
  var periodCount = Number.isInteger(opts?.periodCount) ? opts.periodCount : 4;
  var offset = Number.isInteger(opts?.offset) ? opts.offset : 0;
  var balanced;
  // `course.quarters` are CALENDAR slots; `assignedQ` is one of the STUDENT's
  // own columns. The two numbering systems coincide only at offset 0, which is
  // why this function could use a slot directly as a column until intakes
  // existed. `periodForSlot` maps one to the other; the `??` fallbacks keep
  // offset 0 byte-identical, since there the mapping is the identity and the
  // only way it returns null is a slot beyond `periodCount`, where the old
  // code used the raw slot anyway.
  // At a non-zero offset the FIRST-LISTED slot is not the earliest column:
  // catalogue quarters are ascending, but the offset rotates them, so a [1,3]
  // course maps to columns 3 and 1 and quarters[0] would default it to the
  // LATER one. Guarded on `offset` for the same reason as targetSlot below.
  var defaultQ = offset
    ? (earliestPeriodForSlots(course.quarters, periodCount, offset) ?? course.quarters[0])
    : (periodForSlot(course.quarters[0], periodCount, offset) ?? course.quarters[0]);
  if (isTUM && preferQ3 && course.quarters.indexOf(3) >= 0) {
    defaultQ = periodForSlot(3, periodCount, offset) ?? 3;
  }
  if (balanceAcross) {
    // Balanced placement supersedes preferQ3: preferQ3 keys off the Year tab
    // the student happens to be looking at, which is meaningless on the
    // columns page (it has no year tabs, and a persisted yv===2 from an
    // earlier session silently pushed every pick into Sem 3).
    balanced = pickBalancedQuarter(course, balanceAcross, {
      reservedQuarter: isTUM ? 4 : undefined,
      periodCount: opts?.periodCount,
      offset: opts?.offset,
    });
    if (balanced != null) defaultQ = balanced;
  }
  // `targetQ` already IS a column (the student clicked it), so it is the
  // course's offerings that must be read in the student's numbering. Guarded on
  // `offset` rather than mapped unconditionally: at offset 0 with
  // periodCount > 4 the mapping would start matching columns 5..8 that the old
  // raw comparison rejected, which is a behaviour change for autumn students.
  var targetSlot = offset ? catalogueSlotOf(targetQ, undefined, offset) : targetQ;
  if (targetQ && course.quarters.indexOf(targetSlot) >= 0) defaultQ = targetQ;
  var yearQ = opts?.yearAware ? yearAwarePeriod(course, targetQ, periodCount, offset, opts) : null;
  if (yearQ != null) defaultQ = yearQ;
  var displayType =
    course.category === "ppd"
      ? "ppd"
      : course.category === "custom"
        ? "custom"
        : course.category === "me"
          ? "me"
          : "elective";
  return { course: course, assignedQ: defaultQ, displayType: displayType, compulsory: false };
}

/**
 * Compute the delta between Plan A and Plan B for the Compare overlay.
 *
 * @param {Array|null|undefined} planA
 * @param {Array|null|undefined} planB
 * @returns {{onlyA:Array, onlyB:Array, shared:Array, movedQ:Array<{code:string,qA:number,qB:number}>}}
 */
/**
 * Format a min/max EC bound as a compact range string, e.g. "60+", "11"
 * (min===max), "≤12", "5–35". Shared by ComparePlans (A/B EC strip),
 * PlanChecklist (per-bucket requirement rows) and StudentGuide (the pill
 * legend) so the format never drifts.
 *
 * A minimum of 0 is treated as "no minimum" and formats as a pure cap:
 * SPO columns 6 and 7 carry min:0, and "0–15" reads as though zero were a
 * figure to hit, when the only real constraint there is the ceiling.
 *
 * @param {number|null|undefined} min
 * @param {number|null|undefined} max
 * @returns {string}
 */
export function ecRangeLabel(min, max) {
  var hasMin = min != null && min > 0;
  var hasMax = max != null;
  if (hasMin && hasMax) return min === max ? `${min}` : `${min}–${max}`;
  if (hasMin) return `${min}+`;
  if (hasMax) return `≤${max}`;
  return "–";
}

/**
 * Pull the `ec_summary` finding's data out of a validation result, or null
 * if absent. Shared accessor for ComparePlans/PlanChecklist.
 *
 * @param {{findings?: Array<{type:string,data?:Object}>}|null|undefined} validation
 * @returns {Object|null}
 */
export function ecSummaryData(validation) {
  var f = (validation?.findings || []).find((x) => x.type === "ec_summary");
  return f ? f.data : null;
}

/**
 * Normalize an ec_summary's `columns` or `categories` array into a uniform
 * bucket shape. Callers decide which bucket type to read (columns vs
 * categories is NOT inferred here — ComparePlans picks by data presence,
 * PlanChecklist picks by its `columnsOnly` prop, and those two selection
 * rules must not be unified).
 *
 * @param {Object|null|undefined} summaryData - ec_summary finding's `data`
 * @param {{columns?: boolean}} [opts] - true to read `.columns`, false/omitted for `.categories`
 * @returns {Array<{id:string, label:string, ec:number, min:?number, max:?number, n?:number}>}
 */
export function ecBuckets(summaryData, opts) {
  var useColumns = !!opts?.columns;
  var list = (useColumns ? summaryData?.columns : summaryData?.categories) || [];
  return list.map((b) => ({
    id: useColumns ? b.key : b.category,
    label: b.label || (useColumns ? b.key : b.category),
    ec: b.ec,
    min: b.min,
    max: b.max,
    n: b.n,
    // Columns only: EC that count towards the degree (capped at max).
    ...(useColumns ? { counted: b.counted ?? b.ec } : {}),
  }));
}

/**
 * Remap each plan entry's `entry.course` to the matching object in a fresh
 * catalogue lookup map, so stale course snapshots (e.g. captured before a
 * locale toggle re-localized the catalogue) pick up the current object.
 * Fail-soft: if a course's code isn't in the map (removed from the catalogue
 * since the plan was saved), the entry's original `course` is kept as-is.
 * Referentially stable: if nothing changed, the original `plan` array
 * reference is returned so callers doing `setState` get a no-op.
 *
 * @param {Array|null|undefined} plan
 * @param {Object.<string,Object>} courseByCode
 * @returns {Array|null|undefined}
 */
/**
 * Build a `{code: course}` lookup map from a catalogue array. Shared by every
 * call site that needs to resolve a stored course code back to its full
 * course object (remap effect, server-plan hydration).
 *
 * @param {Array} courses
 * @returns {Object}
 */
export function buildCourseByCode(courses) {
  var m = {};
  (courses || []).forEach((c) => {
    m[c.code] = c;
  });
  return m;
}

export function remapPlanCourses(plan, courseByCode) {
  if (!Array.isArray(plan)) return plan;
  var changed = false;
  var next = plan.map((entry) => {
    var code = entry?.course?.code;
    var course = code != null ? courseByCode[code] : undefined;
    if (course && course !== entry.course) {
      changed = true;
      return { ...entry, course: course };
    }
    return entry;
  });
  return changed ? next : plan;
}

export function diffPlans(planA, planB) {
  var a = Array.isArray(planA) ? planA : [];
  var b = Array.isArray(planB) ? planB : [];
  var mapA = {};
  a.forEach((p) => {
    mapA[p.course.code] = p;
  });
  var mapB = {};
  b.forEach((p) => {
    mapB[p.course.code] = p;
  });
  var onlyA = [];
  var shared = [];
  var movedQ = [];
  a.forEach((p) => {
    var bEntry = mapB[p.course.code];
    if (!bEntry) {
      onlyA.push(p);
    } else {
      shared.push(p);
      if (p.assignedQ !== bEntry.assignedQ) {
        movedQ.push({ code: p.course.code, qA: p.assignedQ, qB: bEntry.assignedQ });
      }
    }
  });
  var onlyB = b.filter((p) => !mapA[p.course.code]);
  return { onlyA: onlyA, onlyB: onlyB, shared: shared, movedQ: movedQ };
}
