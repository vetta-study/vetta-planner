// Server-side guardrail for AI-generated suggestions.
//
// A suggestion is a package of three operations: ADD a course, REMOVE one the
// plan already has, and MOVE one to a different period. The model can
// hallucinate course codes, propose removing a compulsory course, move a course
// into a period it isn't taught in, or return an EC total outside the required
// band. This module re-derives the truth from the real rules engine
// (src/lib/validation.js) instead of trusting the model's own arithmetic:
//
//   verifySuggestions  — pure check: is this specific {adds, removes, moves}
//                         package safe to show the student as-is?
//   repairSuggestions  — deterministic backstop: sanitises the model's answer,
//                         then hands it to the plan solver
//                         (src/lib/planSolver.js), which returns a package that
//                         leaves the plan valid whenever the catalogue allows
//                         it. Safe to call unconditionally.
//
// Course shape assumed (matches src/lib/validation.js / api/_lib/agentTools.js):
//   { code, name, ec, quarters, span, type, category, prereqs, tracks, profiles }
// Plan entry shape: { course, assignedQ, displayType? }
// `displayType` (or, failing that, `course.type`) of "core"/"profile" marks a
// compulsory entry — mirrors isCompulsoryEntry in validation.js (not exported)
// and resolveLiveRemoval in src/hooks/usePlanAI.js, so removal semantics stay
// identical between the client's live-plan fallback and this server-side gate.
// When `track`/`profile` are supplied, the shared isCompulsory(course, track,
// profile) export backs up entries whose displayType is missing/stale.

import { isSelectableByStudent, poolOptionsFrom } from "../../src/lib/coursePool.js";
import { buildCourseByCode } from "../../src/lib/planHelpers.js";
import { solvePlan } from "../../src/lib/planSolver.js";
import { allowedPeriods, earliestPeriodForSlots, isThesisEntry } from "../../src/lib/planStructure.js";
import {
  AI_ADD_TOLERATED_FINDINGS,
  adviceMaxOf,
  computePlanConstraints,
  findAddBlockingFindings,
  findRemovalBlockingFindings,
  findSwapBlockingFindings,
  gateTotalEcOf,
  isCompulsory,
  isCompulsoryEntry,
  orderingIsSchedulable,
  perPeriodEcOf,
  runValidation,
} from "../../src/lib/validation.js";

function round1(n) {
  return Math.round(n * 10) / 10;
}

export function normalizeItem(item) {
  if (typeof item === "string") return { code: item };
  const { code, reason, assignedQ, q, quarter, period, provenance, swapFor } = item || {};
  const out = { code, reason, assignedQ: assignedQ ?? q ?? quarter ?? period ?? undefined, provenance };
  // swapFor only means something on a removal (the add it is paired with —
  // removals become swaps); omitted when absent so an item's shape is unchanged.
  if (typeof swapFor === "string" && swapFor.trim()) out.swapFor = swapFor.trim();
  return out;
}

function dedupeItems(items) {
  const seen = new Set();
  const duplicates = [];
  const unique = [];
  for (const item of items) {
    if (seen.has(item.code)) {
      duplicates.push(item.code);
      continue;
    }
    seen.add(item.code);
    unique.push(item);
  }
  return { unique, duplicates: [...new Set(duplicates)] };
}

function buildCodeIndex(allCourses) {
  return new Map(Object.entries(buildCourseByCode(allCourses || [])));
}

// {min, max} EC band verifySuggestions/repairSuggestions expect as `ecTarget`
// (the absolute total-EC band, not computeEcTarget()'s deficit-to-go band).
// Shared by api/agent.js and api/chat.js so both derive it identically.
//
// Ceiling comes from adviceMaxOf, not maxTotalEC: some tenants (e.g. TUM:
// minTotalEC/maxTotalEC both 120, maxTotalECHard 124, maxTotalECAdvice 122)
// configure a soft target equal to the min alongside a separate hard ceiling
// that legitimately allows a few EC of slack above it. With zero soft-band
// slack, a repaired plan built from discrete-EC modules that also has to
// satisfy per-category and per-column minimums (categoryMinimums /
// moduleColumns) can land a few EC above the soft max while still being fully
// valid — the greedy top-up can't always hit an exact integer target once it's
// balancing multiple deficient buckets at once. Using a real ceiling here means
// such a result is correctly accepted instead of endlessly flagged as
// unverified. adviceMaxOf stops one notch below the HARD cap when the tenant
// asks it to, so the AI never plans a student right up against the wall — the
// student may still build and submit up to the hard cap by hand.
export function deriveEcTarget(rulesConfig) {
  const min = Number(rulesConfig?.minTotalEC);
  const max = Number(adviceMaxOf(rulesConfig));
  return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : undefined;
}

// Scales the AI response token budget to the plan's actual EC deficit, instead
// of a fixed per-mode ceiling: a plan missing 3 EC only needs ~1 course item
// (cheap, stays at `floor`); a plan missing 34 EC needs ~7-8 (needs more room
// than `floor` gives); a near-empty plan missing 100+ EC needs ~20+ (would
// otherwise truncate mid-JSON and lean entirely on the deterministic repair
// backfill). `marginEc` biases the estimate slightly over the deficit (rather
// than under) so the model has room to land the last course or two without
// getting cut off — the repair step still tops up any shortfall either way,
// this only controls how much of that work the model itself gets to do.
export function deriveMaxTokens(plan, rulesConfig, opts = {}, completedCredits = [], periodCount = 4) {
  const {
    floor = 1024,
    hardCeil = 4096,
    marginEc = 2,
    typicalCourseEc = 5,
    baseTokens = 256,
    perCourseTokens = 48,
  } = opts;
  const ecTarget = deriveEcTarget(rulesConfig);
  if (!ecTarget) return floor;
  const deficit = Math.max(0, ecTarget.min - gateTotalEcOf(plan, rulesConfig, completedCredits, periodCount));
  if (deficit === 0) return floor;
  const estCourses = Math.ceil((deficit + marginEc) / typicalCourseEc);
  const dynamic = baseTokens + estCourses * perCourseTokens;
  return Math.min(hardCeil, Math.max(floor, dynamic));
}

// Picks the best quarter for a specific course among the quarters it's
// actually offered (course.quarters) — restricts pickPlacementQuarter's
// headroom heuristic (most headroom, preferring an under-min "light" quarter
// first, mirroring usePlanAI.js's _reconcileEcBand/computeRemovalPlan callers)
// to that course's own offering. Falls back to the course's first offered
// quarter when there's no headroom data or none of its quarters appear in it.
function pickCoursePlacementQuarter(course, simPlanSoFar, rulesConfig, allCourses, periodCount = 4, offset = 0) {
  // `offered` must be LEGAL PERIODS (planStructure.js's congruence rule), not
  // raw catalogue slots — course.quarters is always 1-4, so comparing it
  // directly against quarterHeadroom's 1..periodCount period numbers would
  // never match anything past period 4 on a plan with periodCount > 4.
  const offered = new Set(allowedPeriods(course, periodCount, undefined, offset));
  if (offered.size === 0) {
    // No legal column AT ALL. Unreachable at offset 0 with today's catalogues,
    // but real for a spring student: five TU Delft courses run across two
    // quarters and are only offered starting in what becomes that student's
    // LAST column, so their tail falls off the end of the plan.
    //
    // We still let the model suggest them (product decision 2026-09-10 — a
    // February student may deliberately plan one and finish late), so this
    // must not return a placeholder. Period 1 was exactly that: an arbitrary
    // column the course has no relationship to, which made the card name a
    // quarter the student could not recognise. Fall back to the column the
    // course genuinely STARTS in, so the card is honest and the plan's own
    // placement_out_of_range warning explains the overrun.
    // The tail of the chain is clamped because `course.quarters[0]` is a
    // calendar SLOT, not a column, and it is only reached when no column in
    // 1..periodCount lands on any of the course's slots — which needs
    // periodCount < 4. On such a tenant an un-clamped slot 4 would name column
    // 4 of a 3-column plan: a column that does not exist, where the old code
    // returned a valid 1. No tenant is configured that way today, so this is
    // latent rather than live, but the old branch could not produce an
    // out-of-range column and neither should this one.
    const start = earliestPeriodForSlots(course.quarters, periodCount, offset) ?? course.quarters?.[0] ?? 1;
    return Math.min(Math.max(1, start), Math.max(1, periodCount));
  }
  const hc = computePlanConstraints(simPlanSoFar, rulesConfig, allCourses, undefined, undefined, periodCount);
  const headroom = (hc.quarterHeadroom || []).filter((q) => offered.has(q.quarter));
  if (headroom.length === 0) return [...offered][0] ?? course.quarters?.[0] ?? 1;
  // Prefer a period the course actually FITS in, before preferring an
  // under-min one: a light period with 2 EC of room is still the wrong home
  // for a 5 EC course when a sibling period has 8 EC free, and landing it
  // there raises a workload_overload the client's AI-apply guard then refuses
  // (src/App.jsx aiApplyBlocked). Falls back to the full headroom list when
  // nothing fits, so a single-period course still gets a valid placement.
  const perPeriodEc = perPeriodEcOf(course);
  const fits = headroom.filter((q) => q.headroomTo19 + 1e-9 >= perPeriodEc);
  const base = fits.length > 0 ? fits : headroom;
  const belowMin = base.filter((q) => q.belowMin);
  const pool = belowMin.length > 0 ? belowMin : base;
  const sorted = [...pool].sort((a, b) => b.headroomTo19 - a.headroomTo19 || a.quarter - b.quarter);
  return sorted[0].quarter;
}

// Verifier-level prerequisite check (C3 — improvement plan), scoped ONLY to
// suggested ADDS. validation.js's own prerequisite check (getConflicts, via
// runValidation) is deliberately a WARNING, not blocking — it covers
// plan-wide drift the student may have caused themselves (e.g. manually
// removing a prereq after adding its dependent), which shouldn't hard-block
// an unrelated edit. But a model-suggested ADD with an unmet/mis-ordered
// prereq is a different, avoidable failure mode: the model chose to suggest
// it, so it should be held to a higher bar — same treatment as an unknown
// course code (dropped by repairSuggestions, listed in droppedCodes) rather
// than reaching the student unrepaired. Does not touch validation.js's
// severity semantics; this is purely an additional verifier-side gate.
//
// `simPlan` (plan minus removes plus adds, already built by the caller) is
// the source of truth for placement — covers both an existing-plan prereq
// AND the compound case where the prereq is itself another suggested add in
// the same batch, as long as its placement is strictly earlier.
function findPrereqViolatingAdds(
  validAdds,
  simPlan,
  codeIndex,
  completedCodes = new Set(),
  periodCount = 4,
  offset = 0,
  track = null,
  profile = null
) {
  const placement = new Map(simPlan.map((p) => [p.course.code, p.assignedQ]));
  const entryByCode = new Map(simPlan.map((p) => [p.course.code, p]));
  const violating = [];
  for (const a of validAdds) {
    const course = codeIndex.get(a.code);
    const prereqs = course?.prereqs || [];
    if (prereqs.length === 0) continue;
    const addQ = placement.get(a.code);
    const unmet = prereqs.some((req) => {
      if (completedCodes.has(req)) return false;
      const reqQ = placement.get(req);
      if (reqQ === undefined) return true;
      // Scheduled at/after the add's own quarter — mirrors src/lib/validation.js's
      // getConflicts comparison exactly (`placement[req] >= p.assignedQ` =>
      // "must be scheduled earlier").
      if (reqQ < addQ) return false;
      // ...but not when the catalogue itself makes the sequence impossible and
      // both courses are compulsory. runValidation downgrades that pair to
      // advisory (orderingViolations' `remediable`); dropping the add here
      // would leave the student unable to add a course they are REQUIRED to
      // take. Same predicate as validation.js, imported rather than mirrored.
      const reqEntry = entryByCode.get(req);
      // track/profile passed through so an entry with a missing/stale
      // displayType resolves via isCompulsoryEntry's isCompulsory fallback
      // rather than the catalogue's absolute `type` — a borrowed course is not
      // compulsory for THIS student, and reading it as compulsory here silently
      // drops a legitimate add.
      const bothCompulsory =
        !!reqEntry &&
        isCompulsoryEntry(reqEntry, track, profile) &&
        isCompulsoryEntry(entryByCode.get(a.code) || { course }, track, profile);
      return (
        orderingIsSchedulable(reqEntry?.course || codeIndex.get(req), course, periodCount, offset) || !bothCompulsory
      );
    });
    if (unmet) violating.push(a.code);
  }
  return violating;
}

// Verifier-level track/profile eligibility check (P0 — improvement plan),
// scoped ONLY to suggested ADDS. Mirrors findPrereqViolatingAdds: a
// model-suggested add for an elective tagged to a track/profile the student
// isn't on is an avoidable, model-chosen mistake (real user complaint,
// docs/ideas_from_feedbacks.txt:3), so it's held to the same higher bar as an
// unknown code — dropped by repairSuggestions, listed in droppedCodes — rather
// than reaching the student. Existing plan courses are NOT checked here (adds
// only), matching the prereq gate: the student may already have a course that
// no longer matches their track, and we never retroactively flag that.
//
// `enforceTracks` is false for TUM-like tenants (rulesConfig.quarterLabel ===
// "Sem"), which have no student-chosen track and reuse tracks[] for SPO
// column mapping — the profile axis still applies. See isSelectableByStudent.
//
// This is the gate that decides whether an add ever reaches the student: its
// result feeds the suggestionOk verdict, the response, droppedCodes, AND
// strips the add before the solver is seeded. Leaving it on the raw
// eligibility check is what would make the borrowed-electives feature a
// server-side no-op.
function findIneligibleAdds(validAdds, codeIndex, { track, profile, rulesConfig }) {
  const opts = poolOptionsFrom(rulesConfig, track, profile, rulesConfig?.borrowedElectives);
  const ineligible = [];
  for (const a of validAdds) {
    const course = codeIndex.get(a.code);
    if (course && !isSelectableByStudent(course, opts)) ineligible.push(a.code);
  }
  return ineligible;
}

// Order in which a batch's adds should have their period DECIDED: most
// constrained first — fewest offered periods, then largest EC, then code for
// determinism. Placement is greedy with no backtracking, so deciding in model
// order lets a flexible course (offered in 3 periods) squat the only period a
// single-period course could ever use, and the single-period one then lands
// over the ceiling. A course with one option has no alternative; give it its
// slot before anything with a choice. Returns the indices to visit, so callers
// still emit results in the caller's original order.
function placementOrder(items, codeIndex) {
  return items
    .map((item, index) => ({ index, course: codeIndex.get(item.code) }))
    .sort((a, b) => {
      const aq = (a.course?.quarters || []).length || Number.MAX_SAFE_INTEGER;
      const bq = (b.course?.quarters || []).length || Number.MAX_SAFE_INTEGER;
      if (aq !== bq) return aq - bq;
      const ae = a.course?.ec || 0;
      const be = b.course?.ec || 0;
      if (ae !== be) return be - ae;
      return String(a.course?.code ?? "").localeCompare(String(b.course?.code ?? ""));
    })
    .map((x) => x.index);
}

// Per-student role for a SIMULATED entry.
//
// This is what decides whether the repair simulation may remove the course
// again (planSolver.js's isRemovable reads displayType via isCompulsoryEntry).
// Stamping the catalogue's absolute type makes a course that is core for some
// OTHER track non-removable here, so repairSuggestions cannot close an EC
// overshoot it just created and the whole call fails closed with a 422.
//
// track/profile null (legacy callers, and tenants with no student-chosen track
// such as TUM) falls back to the absolute type — today's behaviour exactly.
function simDisplayType(course, track, profile) {
  if (track === null || track === undefined) {
    return course.type === "core" || course.type === "profile" ? course.type : "elective";
  }
  return isCompulsory(course, track, profile) ? course.type : "elective";
}

// Builds plan' = plan minus removes plus adds, with any re-placements applied.
// Only ever called with codes already known to resolve (unknown adds / invalid
// removes are filtered out by the caller before simulation, per spec step 3).
// `moves` re-places an entry the plan already has — a suggestion that only
// works once a course shifts period (the AI-apply guard's `workload_overload`
// case) must be simulated with the shift, or the verifier judges the adds
// against a layout nobody is proposing.
function simulatePlan(
  plan,
  adds,
  removes,
  codeIndex,
  rulesConfig,
  allCourses,
  moves = [],
  periodCount = 4,
  offset = 0,
  track = null,
  profile = null
) {
  const removeSet = new Set(removes.map((r) => r.code));
  const moveTo = new Map((moves || []).map((m) => [m.code, m.to ?? m.assignedQ]));
  let sim = (plan || [])
    .filter((p) => !removeSet.has(p.course.code))
    .map((p) => (moveTo.has(p.course.code) ? { ...p, assignedQ: moveTo.get(p.course.code) } : p));
  for (const i of placementOrder(adds, codeIndex)) {
    const a = adds[i];
    const course = codeIndex.get(a.code);
    if (!course) continue;
    // F1 — never double-count an add whose code is already in the simulated
    // plan (callers filter these out too; this is the belt-and-braces guard
    // so a duplicate can never inflate the EC total even via a new caller).
    if (sim.some((p) => p.course.code === a.code)) continue;
    const assignedQ =
      a.assignedQ ?? pickCoursePlacementQuarter(course, sim, rulesConfig, allCourses, periodCount, offset);
    const displayType = simDisplayType(course, track, profile);
    sim = [...sim, { course, assignedQ, displayType }];
  }
  return sim;
}

// Removals become swaps. A plan normally sits at or just above the minimum
// total, so a removal on its own usually takes it below; it is acceptable only
// paired (`swapFor`) with an add from the same suggestion that, applied in the
// same step, keeps the total up and passes the add guards. The verdict on the
// pair is findSwapBlockingFindings — the helper src/hooks/usePlanEdits.js's
// Swap button runs on the same inputs (client/server apply-guard parity).
//
// Rules, per removal, in order:
//   - no swapFor: fine unless it creates or worsens a finding, on its own OR
//     together with the earlier unpaired removals (unpairedRemovalBlocking)
//     — findRemovalBlockingFindings,
//     the same verdict the client's Remove button runs on a lone removal
//     (below-minimum total, a category/column shortfall, an orphaned
//     prerequisite; NOT an over-max total stepping into the soft band, NOT a
//     period left light).
//   - swapFor: the add must be a usable add of this suggestion (resolves, not
//     already paired, not ineligible/prereq-violating), and the pair must be
//     clean. A swap that names a bad partner is rejected even when the removal
//     would have been fine alone: the client would apply it as that pair.
//
// `addEntryByCode` holds the SIMULATED add entries (their placement is the
// quarter the card shows); `usableAddCodes` the adds that passed every guard.
// Returns {code, reason}[] in the invalidRemovals shape.
function swapRemovalDefects(plan, removes, addEntryByCode, usableAddCodes, ctx) {
  const planIndex = new Map((plan || []).map((p) => [p.course.code, p]));
  const defects = [];
  const claimed = new Set();
  const unpaired = [];
  for (const r of removes) {
    const removeEntry = planIndex.get(r.code);
    if (!removeEntry) continue;
    if (!r.swapFor) {
      const blocking = unpairedRemovalBlocking(plan, unpaired, removeEntry, ctx);
      if (blocking.length > 0) {
        defects.push({ code: r.code, reason: loneRemovalReason(blocking) });
      } else {
        unpaired.push(removeEntry);
      }
      continue;
    }
    if (r.swapFor === r.code) {
      defects.push({ code: r.code, reason: "a course cannot be swapped for itself" });
      continue;
    }
    const addEntry = addEntryByCode.get(r.swapFor);
    if (!addEntry || !usableAddCodes.has(r.swapFor)) {
      defects.push({ code: r.code, reason: `swap partner ${r.swapFor} is not a usable add in this suggestion` });
      continue;
    }
    if (claimed.has(r.swapFor)) {
      defects.push({ code: r.code, reason: `swap partner ${r.swapFor} is already paired with another removal` });
      continue;
    }
    claimed.add(r.swapFor);
    const blocking = swapBlocking(plan, removeEntry, addEntry, ctx);
    if (blocking.length > 0) {
      defects.push({
        code: r.code,
        reason: `swapping it for ${r.swapFor} still breaks: ${[...new Set(blocking.map((f) => f.type))].join(", ")}`,
      });
    }
  }
  return defects;
}

function removalBlocking(plan, removeEntries, ctx) {
  return findRemovalBlockingFindings(
    plan,
    removeEntries,
    ctx.rulesConfig,
    ctx.completedCredits,
    ctx.completedCodes,
    ctx.periodCount,
    ctx.offset
  );
}

// Findings that stop `removeEntry` leaving as an UNPAIRED removal, given the
// unpaired removals already approved in this suggestion. Two checks, both
// against the original plan:
//   - on its own: the student may click this card first, and the Remove button
//     judges each click alone (usePlanEdits.js aiApplyBlocked). Without it the
//     verdict depended on the order the model listed removals in — TUM 128 EC,
//     DEP needs PRQ: [DEP, PRQ] passed as a group (DEP gone, nothing is missing
//     PRQ), yet clicking PRQ first strands DEP's prerequisite and is refused.
//   - with the earlier approved ones: removals that are each fine alone can
//     still add up to a problem, e.g. two that together drop below the minimum.
function unpairedRemovalBlocking(plan, approved, removeEntry, ctx) {
  const alone = removalBlocking(plan, [removeEntry], ctx);
  if (alone.length > 0 || approved.length === 0) return alone;
  return removalBlocking(plan, [...approved, removeEntry], ctx);
}

// The model reads this on its retry (agentRepair.js "Invalid removals"). The
// below-minimum wording predates findRemovalBlockingFindings and is kept word
// for word; any other finding is named by type, the same way a swap defect is.
function loneRemovalReason(blocking) {
  if (blocking.some((f) => f.type === "total_ec_low")) {
    return "drops the plan total below the minimum; pair it with an add that restores it (swapFor)";
  }
  const types = [...new Set(blocking.map((f) => f.type))].join(", ");
  return `on its own it breaks: ${types}; pair it with an add that fixes that (swapFor) or leave it in the plan`;
}

function swapBlocking(plan, removeEntry, addEntry, ctx) {
  return findSwapBlockingFindings(
    plan,
    [removeEntry],
    [addEntry],
    ctx.rulesConfig,
    ctx.completedCredits,
    ctx.completedCodes,
    AI_ADD_TOLERATED_FINDINGS,
    ctx.periodCount,
    ctx.offset
  );
}

// Stamps `swapFor` onto the repair's removals. The solver trades courses as a
// package; the student applies them card by card, so every removal the total
// cannot afford alone must name ONE add it is applied with.
//
// An assignment, not first-fit: with removals of 5 and 6 EC and adds of 6 and
// 5, first-fit hands the 6 EC add to the 5 EC removal and strands the other.
// Backtracking over removals (options per removal: the model-named partner,
// then "unpaired" when the total can afford it, then every clean unclaimed add
// largest-EC first) finds a full assignment whenever one exists. Removal and
// add counts are single digits, and the node budget caps the worst case.
//
// Returns the removals that could be placed (paired or legitimately unpaired)
// and `unpairable`: codes no single add can pay for. The caller must not
// simply drop those — see repairSuggestions' pin-and-re-solve loop.
const PAIRING_NODE_BUDGET = 5000;
// Upper bound on extra solvePlan runs when repair pins unpairable removals.
const MAX_REPAIR_RESOLVES = 3;
function pairRepairRemovals(plan, outRemoves, outAdds, codeIndex, modelSwapFor, ctx) {
  const planIndex = new Map((plan || []).map((p) => [p.course.code, p]));
  const addEntries = outAdds
    .map((a) => {
      const course = codeIndex.get(a.code);
      return course
        ? { course, assignedQ: a.assignedQ, displayType: simDisplayType(course, ctx.track, ctx.profile) }
        : null;
    })
    .filter(Boolean);
  const addsByEc = [...addEntries].sort((a, b) => (b.course.ec || 0) - (a.course.ec || 0));
  // A removal whose code is not in the plan cannot be paired or judged; it is
  // passed through untouched and the verifier reports it.
  const removals = outRemoves.filter((r) => planIndex.has(r.code));
  const passThrough = outRemoves.filter((r) => !planIndex.has(r.code));
  const cleanMemo = new Map();
  const clean = (removal, addEntry) => {
    const key = `${removal.code}|${addEntry.course.code}`;
    if (!cleanMemo.has(key)) {
      cleanMemo.set(key, swapBlocking(plan, planIndex.get(removal.code), addEntry, ctx).length === 0);
    }
    return cleanMemo.get(key);
  };

  const UNPAIRED = null;
  const DROP = undefined;
  const n = removals.length;
  const choice = new Array(n);
  let best = null;
  let nodes = 0;
  const claimed = new Set();
  const search = (i, unpaired, handled) => {
    nodes++;
    if (nodes > PAIRING_NODE_BUDGET) return;
    if (best && (best.handled === n || handled + (n - i) <= best.handled)) return;
    if (i === n) {
      best = { handled, choice: choice.slice() };
      return;
    }
    const r = removals[i];
    const wanted = modelSwapFor.get(r.code);
    const preferred = wanted && wanted !== r.code ? addEntries.find((e) => e.course.code === wanted) : null;
    const options = [...(preferred ? [preferred] : []), UNPAIRED, ...addsByEc.filter((a) => a !== preferred)];
    for (const option of options) {
      if (option === UNPAIRED) {
        const removeEntry = planIndex.get(r.code);
        if (unpairedRemovalBlocking(plan, unpaired, removeEntry, ctx).length > 0) continue;
        choice[i] = UNPAIRED;
        search(i + 1, [...unpaired, removeEntry], handled + 1);
      } else {
        const code = option.course.code;
        if (code === r.code || claimed.has(code) || !clean(r, option)) continue;
        claimed.add(code);
        choice[i] = option;
        search(i + 1, unpaired, handled + 1);
        claimed.delete(code);
      }
      if (best?.handled === n) return;
    }
    choice[i] = DROP;
    search(i + 1, unpaired, handled);
  };
  search(0, [], 0);

  const removes = [...passThrough];
  const unpairable = [];
  removals.forEach((r, i) => {
    const picked = best ? best.choice[i] : DROP;
    if (picked === DROP) unpairable.push(r.code);
    else if (picked === UNPAIRED) removes.push(r);
    else removes.push({ ...r, swapFor: picked.course.code });
  });
  return { removes, unpairable };
}

/**
 * Stamps a rules-recommended placement quarter `q` onto each add item, so the
 * client can pre-select the AI suggestion card's quarter chip instead of
 * defaulting to the course's first offered quarter. Runs the same incremental
 * simulation `simulatePlan` uses (each add sees the quarters already filled by
 * prior adds in this same batch), honoring a caller-supplied `assignedQ` when
 * present.
 *
 * @param {object} params
 * @param {Array} params.plan  current plan (before this batch's adds/removes)
 * @param {Array<string|{code:string,reason?:string,assignedQ?:number}>} params.adds
 * @param {Array<string|{code:string,reason?:string}>} params.removes
 * @param {Array<{code:string,to?:number,assignedQ?:number}>} [params.moves]  re-placements
 *   applied to the base plan before placement is decided, so an add is positioned
 *   against the layout the student will actually end up with.
 * @param {object} params.rulesConfig
 * @param {Array<object>} params.allCourses
 * @param {number} [params.periodCount=4]  plan-level semester count (planStructure.js)
 * @returns {{code:string, reason:string, q:number|null}[]}  q is null for
 *   codes that don't resolve against allCourses (caller/verifier already
 *   drops those; kept here so the shape never throws on a stray code).
 */
export function assignPlacementQuarters({
  plan = [],
  adds = [],
  removes = [],
  moves = [],
  // Student's track/profile, for the per-student role of each simulated add
  // (see simDisplayType). Optional: null falls back to the catalogue's absolute
  // type, which is what every caller got before borrowed electives existed.
  track = null,
  profile = null,
  rulesConfig = {},
  allCourses = [],
  periodCount = 4,
  offset = 0,
} = {}) {
  const codeIndex = buildCodeIndex(allCourses);
  const removeSet = new Set((removes || []).map((r) => (typeof r === "string" ? r : r?.code)));
  const moveTo = new Map((moves || []).map((m) => [m.code, m.to ?? m.assignedQ]));
  let sim = (plan || [])
    .filter((p) => !removeSet.has(p.course.code))
    .map((p) => (moveTo.has(p.course.code) ? { ...p, assignedQ: moveTo.get(p.course.code) } : p));
  const items = (adds || []).map(normalizeItem);
  const out = new Array(items.length);
  // Decide periods most-constrained-first (see placementOrder), emit in the
  // caller's order — simulatePlan does the same, so the quarter the student
  // sees on the card is the quarter the verifier validated against.
  for (const i of placementOrder(items, codeIndex)) {
    const { code, reason, assignedQ, provenance } = items[i];
    const course = codeIndex.get(code);
    if (!course) {
      out[i] = { code, reason: reason || "", q: null, provenance };
      continue;
    }
    const q = assignedQ ?? pickCoursePlacementQuarter(course, sim, rulesConfig, allCourses, periodCount, offset);
    const displayType = simDisplayType(course, track, profile);
    sim = [...sim, { course, assignedQ: q, displayType }];
    out[i] = { code, reason: reason || "", q, provenance };
  }
  return out;
}

/**
 * Verify a candidate {adds, removes} suggestion against the real rules
 * engine. Never mutates anything — pure check.
 *
 * @param {object} params
 * @param {Array<string|{code:string,reason?:string,assignedQ?:number}>} params.adds
 * @param {Array<string|{code:string,reason?:string}>} params.removes
 * @param {Array<{course:object,assignedQ:number,displayType?:string}>} params.plan
 * @param {object} params.rulesConfig   same shape runValidation accepts
 * @param {Array<object>} params.allCourses  the pool the model was allowed to
 *   choose an add from when it produced this suggestion — NOT necessarily the
 *   full tenant catalogue. api/chat.js passes the narrowed, ranked
 *   `electivesPool` it actually rendered into the prompt (see
 *   assembleContext.js's buildSuggestionPrompt); api/agent.js passes the full
 *   catalogue because its tool-calling loop can surface any elective via
 *   search_courses. Pass whichever pool matches what the model in question
 *   could see, or a legitimate suggestion gets rejected as an "unknown code",
 *   or conversely a code the model never actually had access to gets
 *   silently accepted.
 * @param {{min:number,max:number}} [params.ecTarget]  from computeEcTarget; when
 *   omitted the band check is skipped (band.min/max come back null)
 * @param {string} [params.track]    optional fallback for isCompulsory when an
 *   entry carries no displayType
 * @param {string} [params.profile]
 * @param {Array<object>} [params.completedCredits]  imported-progress reader
 *   (§8 amendment 3) — passed-but-not-in-plan catalogue courses, so the EC
 *   band check doesn't overshoot by the completed EC the student already has.
 * @param {number} [params.periodCount=4]  plan-level semester count
 *   (planStructure.js) — threaded into every runValidation/computePlanConstraints/
 *   gateTotalEcOf call below so an n>4 plan is checked against its real
 *   structure instead of silently truncated to the first 4 periods.
 * @returns {{ok:boolean, suggestionOk:boolean, planComplete:boolean,
 *   findings:object[], newBlockingFindings:object[], unknownCodes:string[],
 *   invalidRemovals:{code:string,reason:string}[], band:{sum:number,min:number|null,max:number|null}}}
 *   `suggestionOk` — the suggestion itself is usable (no unknown/duplicate/
 *   excluded/ineligible/prereq-violating adds, no invalid removals, no blocking
 *   finding the adds introduced). `planComplete` — the resulting plan is inside
 *   the EC band with no blocking findings left. `ok` is both. Gate hard failures
 *   on `suggestionOk`; an incomplete plan is a normal state, not an error.
 */
export function verifySuggestions({
  adds = [],
  removes = [],
  moves = [],
  plan = [],
  rulesConfig = {},
  allCourses = [],
  ecTarget,
  track,
  profile,
  completedCredits = [],
  completedCodes = new Set(),
  excludeCodes = [],
  periodCount = 4,
  // The plan owner's intake offset, from the hydrate step. MUST match the
  // client apply-guard in src/hooks/usePlanAI.js, or the student sees
  // "couldn't be added at that quarter" on a move the AI was told was fine.
  offset = 0,
} = {}) {
  const codeIndex = buildCodeIndex(allCourses);
  const planIndex = new Map((plan || []).map((p) => [p.course.code, p]));

  const addItems = dedupeItems((adds || []).map(normalizeItem));
  const removeItems = dedupeItems((removes || []).map(normalizeItem));
  const normAdds = addItems.unique;
  const normRemoves = removeItems.unique;

  const unknownCodes = normAdds.filter((a) => !codeIndex.has(a.code)).map((a) => a.code);
  const unknownSet = new Set(unknownCodes);
  const excludedSet = new Set(excludeCodes || []);
  const excludedAddCodes = normAdds.filter((a) => excludedSet.has(a.code)).map((a) => a.code);

  const invalidRemovals = [];
  for (const r of normRemoves) {
    const entry = planIndex.get(r.code);
    if (!entry) {
      invalidRemovals.push({ code: r.code, reason: "not currently in the plan" });
    } else if (isCompulsoryEntry(entry, track, profile)) {
      invalidRemovals.push({ code: r.code, reason: "compulsory course" });
    }
  }
  const invalidSet = new Set(invalidRemovals.map((i) => i.code));

  const validRemoves = normRemoves.filter((r) => !invalidSet.has(r.code));
  // F1 — an add whose code is ALREADY in the plan (and not being removed in
  // this same batch) must not be simulated: it would resolve via the full
  // codeIndex and double-count its EC, inflating `sum` and potentially
  // failing the band check / trimming legitimate adds while the duplicate
  // itself still reached the student. Same treatment as an unknown code.
  const validRemoveSet = new Set(validRemoves.map((r) => r.code));
  const duplicatePlanAddCodes = normAdds
    .filter((a) => !unknownSet.has(a.code) && planIndex.has(a.code) && !validRemoveSet.has(a.code))
    .map((a) => a.code);
  const duplicateAddCodes = [...new Set([...addItems.duplicates, ...duplicatePlanAddCodes])];
  const duplicateSet = new Set(duplicatePlanAddCodes);

  const validAdds = normAdds.filter(
    (a) => !unknownSet.has(a.code) && !duplicateSet.has(a.code) && !excludedSet.has(a.code)
  );

  // A move is usable when the code is still in the plan after the removals and
  // the target period is one the catalogue actually offers that course in —
  // anything else is a re-placement the student's planner would refuse.
  const invalidMoves = [];
  const validMoves = [];
  for (const m of moves || []) {
    const code = typeof m === "string" ? m : m?.code;
    const to = Number(m?.to ?? m?.assignedQ ?? m?.q);
    const entry = planIndex.get(code);
    // Congruence-aware, not a raw course.quarters comparison — course.quarters
    // is always the catalogue's 1-4 slots, so on a plan with periodCount > 4 a
    // move to e.g. period 6 has to be checked via its catalogue slot (2), not
    // literal membership in [1..4].
    if (!entry || validRemoveSet.has(code)) {
      invalidMoves.push({ code, reason: "not currently in the plan" });
    } else if (isThesisEntry(entry)) {
      // The thesis is pinned to the last period the catalogue allows and
      // follows the structure (planStructure.js's lastAllowedPeriod, product
      // rule 2026-08-22). The planner offers no move chips for it, so an AI
      // move here would be a card the student cannot act on.
      invalidMoves.push({ code, reason: "the thesis stays in the last period" });
    } else if (!Number.isFinite(to) || !allowedPeriods(entry.course, periodCount, undefined, offset).includes(to)) {
      invalidMoves.push({ code, reason: "not offered in that period" });
    } else if (to !== entry.assignedQ) {
      validMoves.push({ code, to, from: entry.assignedQ });
    }
  }

  const simPlan = simulatePlan(
    plan,
    validAdds,
    validRemoves,
    codeIndex,
    rulesConfig,
    allCourses,
    validMoves,
    periodCount,
    offset,
    track,
    profile
  );
  const validation = runValidation(simPlan, rulesConfig, completedCredits, completedCodes, periodCount, offset);
  const blockingFindings = validation.findings.filter((f) => f.blocking && f.severity === "error");
  // Baseline diff: a blocking finding the student's plan ALREADY had is not the
  // suggestion's fault. Without this, asking the AI to fix an already-invalid
  // plan is unanswerable by construction — the pre-existing error counts
  // against every candidate repair, so no suggestion can ever verify. The
  // baseline applies the same removals but none of the adds, so a finding the
  // adds introduce (or fail to clear) still surfaces as theirs.
  const baselinePlan = simulatePlan(
    plan,
    [],
    validRemoves,
    codeIndex,
    rulesConfig,
    allCourses,
    validMoves,
    periodCount,
    offset,
    track,
    profile
  );
  const baselineFindingKeys = new Set(
    runValidation(baselinePlan, rulesConfig, completedCredits, completedCodes, periodCount, offset)
      .findings.filter((f) => f.blocking && f.severity === "error")
      .map(findingKey)
  );
  const newBlockingFindings = blockingFindings.filter((f) => !baselineFindingKeys.has(findingKey(f)));
  // APPLY-GUARD PARITY — the exact check src/App.jsx's aiApplyBlocked runs when
  // the student clicks Accept. Wider than the blocking-only diff above on two
  // axes, and both gaps were shipping cards the student could not accept:
  //   1. severity — a NON-blocking warning still blocks the add client-side.
  //      `workload_overload` is the live case: on TU Delft, 87% of electives
  //      run in a single quarter, so once that quarter is near its 19 EC
  //      ceiling every remaining course there verifies clean here and is then
  //      refused with "couldn't be added at that quarter".
  //   2. magnitude — findingKey is set membership, so a pre-existing violation
  //      getting WORSE (TUM: forschungspraxis 22 EC -> 33 EC against an 11 EC
  //      max) reads as "not new" here while findNewValidationFindings' penalty
  //      comparison correctly reads it as a regression.
  // Adds only, so workload_underload is excluded for the reason spelled out on
  // findNewValidationFindings itself (a first course in an empty period looks
  // like a brand-new finding purely because the period was invisible before).
  // findAddBlockingFindings, not findNewValidationFindings: an add whose course
  // fits in no offered period without tipping one over the workload guideline
  // is tolerated (see its doc comment — the TUM 11 EC research-practice block).
  const applyGuardFindings = findAddBlockingFindings(
    baselinePlan,
    simPlan,
    validAdds.map((a) => a.code),
    rulesConfig,
    completedCredits,
    completedCodes,
    AI_ADD_TOLERATED_FINDINGS,
    periodCount,
    // The same offset the two runValidation calls above (:494, :514) already
    // use. This call dropped it until 2026-09-08, so the verifier refused a
    // spring student any suggestion landing in a period the catalogue does
    // offer them. Must move in lockstep with src/App.jsx aiApplyBlocked, which
    // calls the same guard — see findNewValidationFindings for why.
    offset
  );
  // C3 — verifier-level prereq gate on suggested adds (see
  // findPrereqViolatingAdds' doc comment for why this differs from
  // validation.js's plan-wide WARNING-only prereq check).
  const prereqViolatingCodes = findPrereqViolatingAdds(
    validAdds,
    simPlan,
    codeIndex,
    completedCodes,
    periodCount,
    offset,
    track,
    profile
  );
  // P0 — verifier-level track/profile eligibility gate on suggested adds (see
  // findIneligibleAdds' doc comment).
  const ineligibleCodes = findIneligibleAdds(validAdds, codeIndex, { track, profile, rulesConfig });

  // Removals become swaps — see swapRemovalDefects. Every verdict is taken
  // against the original plan: a swap as its pair, an unpaired removal on its
  // own AND with the unpaired removals approved before it. The student clicks
  // cards one at a time, in any order, so no card may depend on another having
  // been applied first.
  const addedCodes = new Set(validAdds.map((a) => a.code));
  const badAddCodes = new Set([...prereqViolatingCodes, ...ineligibleCodes]);
  const addEntryByCode = new Map(simPlan.filter((p) => addedCodes.has(p.course.code)).map((p) => [p.course.code, p]));
  const usableAddCodes = new Set([...addedCodes].filter((code) => !badAddCodes.has(code)));
  invalidRemovals.push(
    ...swapRemovalDefects(plan, validRemoves, addEntryByCode, usableAddCodes, {
      rulesConfig,
      completedCredits,
      completedCodes,
      periodCount,
      offset,
    })
  );

  // Gate basis (gateTotalEcOf): the band check compares against the same
  // min/max thresholds runValidation's total_ec gate uses, so a Q3/Q4 course
  // on a y1Only tenant must not count here either.
  const sum = round1(gateTotalEcOf(simPlan, rulesConfig, completedCredits, periodCount));
  const band = { sum, min: ecTarget?.min ?? null, max: ecTarget?.max ?? null };
  const bandOk = ecTarget ? sum >= ecTarget.min && sum <= ecTarget.max : true;

  // Defects attributable to the SUGGESTION itself: the model named a course
  // that doesn't exist, is already planned, is excluded, is ineligible for this
  // track/profile, has an unmet prerequisite, or asked to remove something it
  // can't — plus any blocking finding the adds newly introduce. These are the
  // only conditions under which a suggestion is genuinely unusable.
  const suggestionOk =
    unknownCodes.length === 0 &&
    excludedAddCodes.length === 0 &&
    duplicateAddCodes.length === 0 &&
    removeItems.duplicates.length === 0 &&
    invalidRemovals.length === 0 &&
    invalidMoves.length === 0 &&
    newBlockingFindings.length === 0 &&
    applyGuardFindings.length === 0 &&
    prereqViolatingCodes.length === 0 &&
    ineligibleCodes.length === 0;

  // Whether the resulting plan is COMPLETE — inside the EC band with no
  // blocking findings left. Distinct from suggestionOk on purpose: a brand-new
  // plan is 12/60 EC after two perfectly valid adds, and one suggestion pass is
  // not expected to finish a degree. Callers must not treat this as a failure.
  const planComplete = bandOk && blockingFindings.length === 0;

  // `ok` keeps its original meaning (valid suggestion AND finished plan) — it
  // is what drives the corrective-retry / top-up loop in agentHandler.js, which
  // SHOULD keep working an incomplete plan. What must not key off it is the
  // degraded/422 decision; that uses suggestionOk.
  const ok = suggestionOk && planComplete;

  return {
    ok,
    suggestionOk,
    planComplete,
    findings: blockingFindings,
    newBlockingFindings,
    applyGuardFindings,
    unknownCodes,
    excludedAddCodes,
    duplicateAddCodes,
    duplicateRemovalCodes: removeItems.duplicates,
    invalidRemovals,
    invalidMoves,
    band,
    prereqViolatingCodes,
    ineligibleCodes,
  };
}

/**
 * Stable identity for a blocking finding, used to tell "this error was already
 * in the plan" from "these adds caused it". Includes the discriminator so a new
 * violation in one category/column isn't masked by a pre-existing one in
 * another.
 */
function findingKey(f) {
  const d = f?.data || {};
  const discriminator = d.category ?? d.key ?? (d.n != null ? `n${d.n}` : "");
  return `${f?.type}|${discriminator}`;
}

/**
 * Deterministic repair: always returns an {adds, removes, moves} package that
 * is safe to show the student, and — whenever the catalogue allows it — one
 * that leaves the plan fully valid.
 *
 * Everything unusable in the model's answer is dropped first (hallucinated
 * code, course already planned, wrong track/profile, dismissed course,
 * compulsory removal). What survives is handed to the deterministic solver
 * (src/lib/planSolver.js) as a starting point, which then adds, removes and
 * re-places whatever else it takes to clear every blocking rule. Safe to call
 * unconditionally — a clean, already-valid suggestion round-trips unchanged.
 *
 * Replaces the previous overshoot-trim/undershoot-top-up pair, which could only
 * add within the leftover total-EC headroom and only remove when the plan was
 * already over the total ceiling. That combination could not repair the two
 * cases students actually hit — an over-subscribed bucket starving the others,
 * and a small bucket deficit with no headroom left to pay for it.
 *
 * @param {object} params  same shape as verifySuggestions
 * @param {Array<object>|Array<{course:object}>} [params.rankedPool]  interest-ranked
 *   ordering used to break ties between equally valid candidates, so a top-up prefers a
 *   course this student's ambitions/skills/request actually relate to.
 * @param {Array<object>} [params.completedCredits]  imported-progress reader
 *   (§8 amendment 3) — see verifySuggestions' matching param doc comment.
 * @param {Set<string>} [params.completedCodes]  §8 amendment 5 — full
 *   completed-code Set; keeps the solver from re-offering a passed course.
 * @returns {{adds:{code:string,reason?:string,assignedQ?:number,provenance:string}[],
 *   removes:{code:string,reason?:string,provenance:string}[],
 *   moves:{code:string,from:number,to:number,reason?:string,provenance:string}[],
 *   dropped:string[], toppedUp:string[], autoRemoved:string[],
 *   droppedSwaps:{code:string, swapFor:string, replacement:string|null, removedAlone:boolean,
 *     broken:object|null}[],
 *   feasible:boolean}}
 */
export function repairSuggestions({
  adds = [],
  removes = [],
  moves = [],
  plan = [],
  rulesConfig = {},
  allCourses = [],
  ecTarget,
  track,
  profile,
  rankedPool,
  completedCredits = [],
  completedCodes = new Set(),
  excludeCodes = [],
  periodCount = 4,
  // The plan owner's intake offset, from the hydrate step — see
  // verifySuggestions' identical parameter.
  offset = 0,
  // Plan courses the student's request asked to replace (promptBlocks.js
  // findRequestedSwaps, swappable ones). A model swap on one of these is never
  // undone by re-adding the course — see solverExcludeCodes below.
  requestedSwapCodes = [],
  // Request locale ("de" | "en"), for the solver's own reason strings — the
  // card shows them whenever the solver, not the model, made the change.
  locale = "en",
} = {}) {
  const codeIndex = buildCodeIndex(allCourses);
  const planIndex = new Map((plan || []).map((p) => [p.course.code, p]));

  const addItems = dedupeItems((adds || []).map(normalizeItem));
  const removeItems = dedupeItems((removes || []).map(normalizeItem));
  const normAdds = addItems.unique;
  const normRemoves = removeItems.unique;

  // ── Sanitise the model's answer ───────────────────────────────────────────
  const excludedSet = new Set(excludeCodes || []);
  const unknownCodes = normAdds.filter((a) => !codeIndex.has(a.code)).map((a) => a.code);
  const unknownSet = new Set(unknownCodes);
  const excludedAddCodes = normAdds.filter((a) => excludedSet.has(a.code)).map((a) => a.code);

  const invalidRemovalCodes = [];
  for (const r of normRemoves) {
    const entry = planIndex.get(r.code);
    if (!entry || isCompulsoryEntry(entry, track, profile)) invalidRemovalCodes.push(r.code);
  }
  const invalidRemovalSet = new Set(invalidRemovalCodes);
  const seedRemoves = normRemoves.filter((r) => !invalidRemovalSet.has(r.code)).map((r) => r.code);
  const seedRemoveSet = new Set(seedRemoves);

  // An add whose code is already planned (and not being removed in the same
  // batch) would double-count; same treatment as an unknown code.
  const duplicatePlanAddCodes = normAdds
    .filter((a) => !unknownSet.has(a.code) && planIndex.has(a.code) && !seedRemoveSet.has(a.code))
    .map((a) => a.code);
  const duplicateAddCodes = [...new Set([...addItems.duplicates, ...duplicatePlanAddCodes])];
  const duplicateSet = new Set(duplicatePlanAddCodes);

  const candidateAdds = normAdds.filter(
    (a) => !unknownSet.has(a.code) && !duplicateSet.has(a.code) && !excludedSet.has(a.code)
  );
  const ineligibleCodes = findIneligibleAdds(candidateAdds, codeIndex, { track, profile, rulesConfig });
  const ineligibleSet = new Set(ineligibleCodes);
  const seedAdds = candidateAdds.filter((a) => !ineligibleSet.has(a.code));

  // Moves get the same treatment as adds: the solver is seeded with the moves
  // that SURVIVE validation, never the model's raw array. Seeding the raw array
  // replayed exactly the move verifySuggestions had just rejected — the repair
  // then emitted a package its own verifier refused on re-check, which
  // agentHandler reports as repair_incomplete and answers with a 422, throwing
  // away the valid adds alongside the bad move. Same three tests as the
  // verifier (in the plan, not the thesis, congruence-legal) so the two cannot
  // drift apart.
  const seedMoves = [];
  for (const m of moves || []) {
    const code = typeof m === "string" ? m : m?.code;
    const to = Number(m?.to ?? m?.assignedQ ?? m?.q);
    const entry = planIndex.get(code);
    if (!entry || seedRemoveSet.has(code)) continue;
    if (isThesisEntry(entry)) continue;
    if (!Number.isFinite(to) || !allowedPeriods(entry.course, periodCount, undefined, offset).includes(to)) continue;
    if (to === entry.assignedQ) continue;
    seedMoves.push({ code, to });
  }

  // ── Solve ────────────────────────────────────────────────────────────────
  // The solver owns every subsequent decision: which of the model's picks
  // survive, what else has to be added or dropped to clear each bucket, and
  // where everything sits. `ecTarget` (when a caller supplies one) overrides
  // the tenant's own total-EC band — the eval harness and a few callers use a
  // narrower band than rulesConfig states.
  //
  // Removals become swaps (see pairRepairRemovals). A removal no single add
  // can pay for — the solver's one-for-many trade, remove 6 EC for 5 + 3 — is
  // pinned (marked compulsory for the solver only) and the plan re-solved, at
  // most once per removal. Dropping it instead would serve adds that only
  // fitted because it was gone, and turn a package main verified into a 422.
  const modelAddReason = new Map(normAdds.map((a) => [a.code, a.reason]));
  const modelRemoveReason = new Map(normRemoves.map((r) => [r.code, r.reason]));
  const modelSwapFor = new Map(
    normRemoves.filter((r) => r.swapFor && r.swapFor !== r.code).map((r) => [r.code, r.swapFor])
  );
  // A course the student asked to replace never comes back as an add. The
  // request names it, so the interest ranking puts it first, and when the
  // model's replacement breaks a minimum the solver's cheapest fix was to put
  // it straight back: the swap vanished while the reasoning still announced it
  // (2026-09-25, LRG0100 → MW0258, a lab course). Kept out, the solver has to
  // find a replacement that holds the minimum; when none exists the
  // pin-and-re-solve below leaves the course where it is.
  const requestedSet = new Set(requestedSwapCodes || []);
  const solverExcludeCodes = [
    ...(excludeCodes || []),
    ...seedRemoves.filter((code) => requestedSet.has(code) && modelSwapFor.has(code)),
  ];
  const pairCtx = { track, profile, rulesConfig, completedCredits, completedCodes, periodCount, offset };
  const pinned = new Set();
  let solved;
  let outAdds;
  let outRemoves;
  let droppedRemovals = [];
  for (let round = 0; ; round++) {
    solved = solvePlan({
      plan: pinned.size > 0 ? plan.map((p) => (pinned.has(p.course.code) ? { ...p, displayType: "core" } : p)) : plan,
      rulesConfig,
      allCourses,
      track,
      profile,
      completedCredits,
      completedCodes,
      excludeCodes: solverExcludeCodes,
      rankedPool: (rankedPool || []).map((r) => r?.course || r),
      seedAdds: seedAdds.map((a) => ({ code: a.code, assignedQ: a.assignedQ })),
      seedRemoves: seedRemoves.filter((code) => !pinned.has(code)),
      seedMoves,
      ecTarget,
      periodCount,
      offset,
      locale,
    });

    // ── Map back to the {code, reason, provenance} shape callers expect ────
    // "ai" marks a course the model itself asked for, "auto" one the solver
    // added or dropped on its own — the client captions the two differently.
    outAdds = solved.adds.map((a) => ({
      code: a.code,
      reason: modelAddReason.get(a.code) || a.reason || "",
      assignedQ: a.assignedQ,
      provenance: modelAddReason.has(a.code) ? "ai" : "auto",
    }));
    const solvedRemoves = solved.removes.map((r) => ({
      code: r.code,
      reason: modelRemoveReason.get(r.code) || r.reason || "",
      provenance: modelRemoveReason.has(r.code) ? "ai" : "auto",
    }));
    const paired = pairRepairRemovals(plan, solvedRemoves, outAdds, codeIndex, modelSwapFor, pairCtx);
    // The model's reason for a removal it paired itself names that partner
    // ("replaced by MW0258"); under another partner it describes a swap the
    // card does not make.
    outRemoves = paired.removes.map((r) =>
      modelSwapFor.has(r.code) && r.swapFor !== modelSwapFor.get(r.code) ? { ...r, reason: "" } : r
    );
    if (paired.unpairable.length === 0) break;
    const fresh = paired.unpairable.filter((code) => !pinned.has(code));
    // Nothing new to pin (the solver removed an already-pinned entry, which
    // it cannot) or the re-solve budget is spent: drop what is left. The fixed
    // cap keeps repair inside api/agent.js's 60s deadline — solvePlan takes
    // no deadline of its own, and a TUM part-time solve costs ~280ms.
    if (fresh.length === 0 || round >= Math.min(MAX_REPAIR_RESOLVES, seedRemoves.length + solvedRemoves.length)) {
      droppedRemovals = paired.unpairable;
      break;
    }
    for (const code of fresh) pinned.add(code);
  }
  const outMoves = solved.moves.map((m) => ({ ...m, provenance: "auto" }));

  const finalAddCodes = new Set(outAdds.map((a) => a.code));
  const finalRemoveCodes = new Set(outRemoves.map((r) => r.code));
  return {
    adds: outAdds,
    removes: outRemoves,
    moves: outMoves,
    // Everything the model named that did not make it into the final package.
    dropped: [
      ...new Set([
        ...unknownCodes,
        ...excludedAddCodes,
        ...duplicateAddCodes,
        ...removeItems.duplicates,
        ...invalidRemovalCodes,
        ...ineligibleCodes,
        ...normAdds.map((a) => a.code),
        ...seedRemoves,
        ...droppedRemovals,
      ]),
    ].filter((code) => !finalAddCodes.has(code) && !finalRemoveCodes.has(code)),
    toppedUp: outAdds.filter((a) => a.provenance === "auto").map((a) => a.code),
    autoRemoved: outRemoves.filter((r) => r.provenance === "auto").map((r) => r.code),
    droppedSwaps: describeDroppedSwaps(plan, normRemoves, outRemoves, outAdds, codeIndex, allCourses, pairCtx),
    feasible: solved.feasible,
  };
}

/**
 * Trims a settled suggestion package to at most `limit` adds — "Suggest for me"
 * shows 5 at a time (founder decision, 2026-09-27), while repairSuggestions
 * completes the whole plan (15+ cards on a half-full TUM plan). The student
 * clicks again for the next batch; the declined-suggestion ledger keeps the
 * same cards from coming back.
 *
 * The model's own picks ("ai") go first; the remaining slots go to the top-ups
 * that close the most unmet minimum EC (unmetMinimumEc). An add is kept only when every prerequisite is already in
 * the plan (and not being removed in this package), passed, or kept earlier in
 * this batch, so no card ever needs a course that was cut. A removal survives
 * only when it stands alone or its `swapFor` partner was kept: a swap whose add
 * was cut would leave the student with a hole. Moves pass through unchanged.
 *
 * Pure: the caller re-verifies the result and falls back when it does not hold.
 *
 * @param {object} params
 * @param {Array<{code:string,provenance?:string}>} params.adds
 * @param {Array<{code:string,swapFor?:string}>} [params.removes]
 * @param {Array} [params.moves]
 * @param {Array<{course:{code:string}}>} params.plan
 * @param {Array<object>} params.allCourses
 * @param {Set<string>} [params.completedCodes]
 * @param {number} params.limit
 * @returns {{adds:Array, removes:Array, moves:Array, cut:string[]}}
 */
export function capSuggestionBatch({
  adds = [],
  removes = [],
  moves = [],
  plan = [],
  allCourses = [],
  completedCodes = new Set(),
  limit,
  // The rest of verifySuggestions' parameters (rulesConfig, ecTarget, track,
  // profile, completedCredits, periodCount, offset, ...) for the slot scoring.
  ...ctx
}) {
  if (!Number.isInteger(limit) || limit < 1 || adds.length <= limit) {
    return { adds, removes, moves, cut: [] };
  }
  const codeIndex = buildCodeIndex(allCourses);
  const removedCodes = new Set(removes.map((r) => r.code));
  const available = new Set(plan.map((p) => p.course.code).filter((code) => !removedCodes.has(code)));
  for (const code of completedCodes) available.add(code);

  const inBatch = new Set(adds.map((a) => a.code));
  const kept = new Set();
  // The batch adds `code` needs that are not kept yet, prerequisites first, or
  // null when one of them is neither available nor offered in this batch.
  const missingFor = (code, seen = new Set()) => {
    const need = [];
    for (const req of codeIndex.get(code)?.prereqs || []) {
      if (available.has(req) || kept.has(req) || seen.has(req)) continue;
      if (!inBatch.has(req)) return null;
      seen.add(req);
      const deeper = missingFor(req, seen);
      if (deeper === null) return null;
      need.push(...deeper, req);
    }
    return need;
  };

  const packageFor = (codes) => ({
    adds: adds.filter((a) => codes.has(a.code)),
    removes: removes.filter((r) => !r.swapFor || codes.has(r.swapFor)),
    moves,
  });

  // The model's picks first: they answer what the student asked for, and the
  // repair already dropped any that did not fit the rules.
  for (const add of adds.filter((a) => a.provenance === "ai")) {
    if (kept.size >= limit) break;
    if (kept.has(add.code)) continue;
    const need = missingFor(add.code);
    if (need === null || kept.size + need.length + 1 > limit) continue;
    for (const code of [...need, add.code]) kept.add(code);
  }

  // Every slot left goes to whichever top-up closes the most of what the plan
  // still lacks (total EC, category and column minimums), judged by the real
  // verifier at the period the solver placed it in — so the batch works on the
  // open rules and only uses room the solver found. Ties keep the given order,
  // which is the interest ranking.
  while (kept.size < limit) {
    let best = null;
    for (const add of adds) {
      if (kept.has(add.code)) continue;
      const need = missingFor(add.code);
      if (need === null || kept.size + need.length + 1 > limit) continue;
      const trial = new Set([...kept, ...need, add.code]);
      const check = verifySuggestions({ ...ctx, plan, allCourses, completedCodes, ...packageFor(trial) });
      if (!check.suggestionOk) continue;
      const gap = unmetMinimumEc(check.findings);
      if (!best || gap < best.gap) best = { gap, codes: [...need, add.code] };
    }
    if (!best) break;
    for (const code of best.codes) kept.add(code);
  }

  return { ...packageFor(kept), cut: adds.filter((a) => !kept.has(a.code)).map((a) => a.code) };
}

// EC still missing across the plan's unmet minimums: the total, each category
// and each module column. capSuggestionBatch fills its slots to shrink this.
function unmetMinimumEc(findings) {
  let gap = 0;
  for (const f of findings || []) {
    const d = f.data || {};
    if (f.type === "total_ec_low") gap += Math.max(0, (d.required ?? 0) - (d.total ?? 0));
    else if (f.type === "category_low" || f.type === "column_low" || f.type === "column_total_low") {
      gap += Math.max(0, (d.min ?? 0) - (d.ec ?? 0));
    }
  }
  return gap;
}

// Finding types a swap note can name by bucket ("would take Master's modules
// below 60 EC"); anything else is reported by type only.
const SWAP_MINIMUM_TYPES = ["category_low", "column_low", "column_total_low"];

// Every swap the model proposed that the final package does not make as
// proposed, and whose partner is no longer offered: `replacement` is the
// partner repair chose instead (null if none), `removedAlone` whether the
// removal still stands without a partner. `broken` is what the model's own
// pair broke — a bucket minimum with its label and min, any other finding by
// type only, null when the swap guard found nothing (the add never resolved,
// or it was dropped for another reason). The client puts this ahead of the
// model's reasoning, which still announces the swap it made up.
function describeDroppedSwaps(plan, normRemoves, outRemoves, outAdds, codeIndex, allCourses, ctx) {
  const planIndex = new Map((plan || []).map((p) => [p.course.code, p]));
  const finalSwapFor = new Map(outRemoves.map((r) => [r.code, r.swapFor ?? null]));
  const finalAddCodes = new Set(outAdds.map((a) => a.code));
  const out = [];
  for (const r of normRemoves) {
    if (!r.swapFor || r.swapFor === r.code || !planIndex.has(r.code)) continue;
    if (finalSwapFor.get(r.code) === r.swapFor) continue;
    // Its partner is still offered (another removal claimed it): nothing about
    // that course is untrue on screen, so there is nothing to correct.
    if (finalAddCodes.has(r.swapFor)) continue;
    const sim = codeIndex.has(r.swapFor)
      ? simulatePlan(
          plan,
          [{ code: r.swapFor }],
          [{ code: r.code }],
          codeIndex,
          ctx.rulesConfig,
          allCourses,
          [],
          ctx.periodCount,
          ctx.offset,
          ctx.track,
          ctx.profile
        )
      : [];
    const addEntry = sim.find((p) => p.course.code === r.swapFor);
    const blocking = addEntry ? swapBlocking(plan, planIndex.get(r.code), addEntry, ctx) : [];
    const minimum = blocking.find((b) => SWAP_MINIMUM_TYPES.includes(b.type));
    const d = minimum?.data || {};
    out.push({
      code: r.code,
      swapFor: r.swapFor,
      replacement: finalSwapFor.get(r.code) || null,
      removedAlone: finalSwapFor.has(r.code) && finalSwapFor.get(r.code) === null,
      // Bucket details only for a minimum: a ceiling finding carries `min` too
      // (column_high on FLEX has min 0), and "below 0 EC" reads backwards.
      broken: minimum
        ? {
            type: minimum.type,
            ...(d.category ? { category: d.category } : {}),
            ...(d.key ? { key: d.key } : {}),
            ...(d.label ? { label: d.label } : {}),
            ...(d.min != null ? { min: d.min } : {}),
          }
        : blocking[0]
          ? { type: blocking[0].type }
          : null,
    });
  }
  return out;
}
