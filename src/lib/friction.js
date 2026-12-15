// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Friction instrumentation — docs/archive/analytics-coverage-plan.md W5.
//
// ONE event (`friction_encountered`) with a `kind` discriminator, per the plan's
// "few events, rich properties" rule. This module owns the part of W5 that is
// actually hard: turning a RENDER-DERIVED STATE into a countable EPISODE.
//
// ── Why this is not a one-liner ──────────────────────────────────────────────
// Two of the three kinds are not user actions at all. `ec_cap` is
// `bandFor(...).overCap` — a boolean recomputed on every render of every quarter
// card. `prereq_conflict` is an entry in `getConflicts(plan, completedCodes)` —
// recomputed on every plan edit. Firing where those RENDER would emit one event
// per render per quarter: thousands per session, straight through the identity
// rate limit (api/analytics.js, 772 events / 10 min), evicting `session_ended`
// and `course_added` — the events the funnel is actually built on.
//
// So the unit of measurement here is the EPISODE, not the render:
//   * a friction state is identified by a stable KEY (kind + the thing it is
//     about — a quarter number, a course code);
//   * an episode OPENS on the transition into that key being present and emits
//     exactly one `phase:"encountered"` event;
//   * while the key stays present, nothing is emitted, however many times the
//     component re-renders or the plan is edited;
//   * an episode CLOSES on the transition out, emitting one `phase:"resolved"`
//     event carrying `resolved_within_s`;
//   * the same key can only re-open after it has closed.
//
// ── Why `phase` rather than one event ────────────────────────────────────────
// The plan asks for `resolved_within_s` "where measurable" ON `friction_encountered`.
// That value cannot exist at onset — it is only known once the state clears — and
// firing only at resolution would silently delete every UNRESOLVED episode, which
// is the interesting half (friction the student never fixed, then abandoned).
// `phase` keeps the plan's single event name and makes the two moments
// non-double-counting by construction:
//   episodes        = count(phase='encountered')
//   resolution rate = count(phase='resolved') / count(phase='encountered')
//   unresolved      = the difference; no row is its own evidence of absence.
//
// ── Why `at_load` ────────────────────────────────────────────────────────────
// planA is rehydrated from localStorage synchronously at first render, so a
// student who left a quarter over the EC cap yesterday is ALREADY in that state
// when today's session starts. Counting that as a fresh encounter double-counts
// one unresolved episode once per page load. Suppressing it entirely would hide
// "arrived with a broken plan", which is a real and different signal. So the
// first reconcile of a page load is flagged rather than dropped:
//   created this session = phase='encountered' AND at_load=false
//   inherited            = phase='encountered' AND at_load=true
// Resolutions stay symmetric — an inherited episode that gets fixed still emits
// its `resolved` row, which is exactly the "student cleaned up on return" case.
//
// This module is deliberately tenant-free and React-free: the caller derives
// which quarters are over cap (that rule lives in tenantFlags.bandFor and
// planStructure.isStretchedPlan and must not be duplicated here) and this module
// owns only the transition bookkeeping.

import { now } from "./timing.js";

/**
 * Whole seconds between two `timing.now()` readings, or null when the pair
 * cannot produce an honest duration. Derived from the same readings the caller
 * passed in rather than calling `now()` again, so the transition rules stay
 * testable without fake timers.
 */
function elapsedSeconds(start, end) {
  if (typeof start !== "number" || !Number.isFinite(start)) return null;
  if (typeof end !== "number" || !Number.isFinite(end)) return null;
  const d = end - start;
  if (!Number.isFinite(d) || d < 0) return null;
  return Math.round(d / 1000);
}

/**
 * The `kind` enum. Mirrored by FRICTION_KINDS in api/analytics.js — the two
 * lists must stay identical or an event 400s.
 *
 * THREE kinds, not the six the plan lists. The other three were checked against
 * the code and are not instrumentable here (see the report/spec for the full
 * argument):
 *   gate_blocked          — already shipped twice over. The submission gate has
 *                           exactly two student-facing surfaces: export
 *                           (src/App.jsx handlePrint, fires `plan_export_blocked`)
 *                           and submit (src/hooks/useSubmissions.js handleSubmit,
 *                           fires `plan_validation` with
 *                           `resultedInShare: gate.status !== "blocked"`).
 *                           A third encoding would give "how often is the gate
 *                           blocking" two incompatible denominators.
 *   quarter_move_rejected — no such code path exists. The quarter picker is fed
 *                           `allowedPeriods(course, n)` (src/components/cards/PlanCard.jsx),
 *                           so an illegal quarter is never OFFERED; `chQ`/`chQPlanB`
 *                           are unconditional `setPlan` maps and cannot refuse.
 *                           The one genuine refusal nearby is the thesis-split
 *                           button's `disabled={!isSplit && splitWouldOverflow}`,
 *                           and a disabled button dispatches no click — there is
 *                           no intent to observe, only a control the student may
 *                           never have reached for.
 *   ai_apply_blocked      — already its own allowlisted event, fired from two
 *                           call sites in src/App.jsx with a richer payload than
 *                           `context` could carry. Re-emitting it here would
 *                           double-count it, and would also move it from the
 *                           member-gated `ai_*` class into the anonymous-writable
 *                           set, breaking the AI funnel's denominators.
 */
export const FRICTION_KINDS = Object.freeze(["ec_cap", "prereq_conflict"]);

/**
 * Upper bound on simultaneously-open episodes. A plan cannot realistically hold
 * more than a couple of dozen (quarters + courses with unmet prereqs), so this
 * only ever binds on a corrupted stored plan. It caps the ref's memory and, more
 * importantly, caps how many events one reconcile pass can emit — the render-loop
 * blowout this module exists to prevent must not be reachable through a merely
 * enormous input either.
 */
export const MAX_OPEN_EPISODES = 64;

/**
 * Which of the three `reason` values describes a course's unmet prerequisites.
 * getConflicts tags each unmet entry "missing" (the prerequisite is not in the
 * plan at all) or "ordering" (it is, but not early enough). A course can have
 * both.
 */
function reasonFor(unmet) {
  let missing = false;
  let ordering = false;
  for (const u of unmet || []) {
    if (u?.reason === "ordering") ordering = true;
    else missing = true;
  }
  if (missing && ordering) return "mixed";
  if (ordering) return "ordering";
  return "missing";
}

/**
 * The friction states currently true of the plan, each with a stable key.
 *
 * @param {object} input
 * @param {Array<{quarter:number, ec:number}>} input.overCapQuarters Quarters the
 *   student can SEE flagged over the EC cap. Derived by the caller from
 *   `bandFor(...).overCap`, with `isStretchedPlan` respected — a stretched plan
 *   deliberately renders no band at all, and instrumenting a warning the student
 *   was never shown would be measuring the code rather than the experience.
 * @param {Array<{code:string, unmet:Array}>} input.conflicts `getConflicts()` output.
 * @returns {Array<{key:string, kind:string, context:object}>}
 */
export function activeFrictionStates({ overCapQuarters = [], conflicts = [] } = {}) {
  const out = [];
  for (const q of overCapQuarters) {
    if (!Number.isInteger(q?.quarter)) continue;
    out.push({
      key: `ec_cap|${q.quarter}`,
      kind: "ec_cap",
      // `ec` is the reading AT ONSET and is not updated as the student piles
      // more on — the episode is "this quarter went over", not "this quarter is
      // now at 24 EC". Rounded to one decimal, matching what the card renders.
      context: { quarter: q.quarter, ec: Math.round((Number(q.ec) || 0) * 10) / 10 },
    });
  }
  for (const c of conflicts) {
    const code = c?.code;
    if (typeof code !== "string" || code.length === 0) continue;
    out.push({
      key: `prereq_conflict|${code}`,
      kind: "prereq_conflict",
      // getConflicts also returns `name` (the course title). Deliberately NOT
      // carried: the code identifies the course for analysis, the title is
      // catalogue content and adds nothing a join cannot recover.
      context: { course_code: code, unmet_count: (c?.unmet || []).length, reason: reasonFor(c?.unmet) },
    });
  }
  return out;
}

/**
 * Diff the open episodes against the states that are true now.
 *
 * Pure and clock-injected so the transition rules can be tested without timers.
 * The caller keeps `next` in a ref and feeds it back on the following pass.
 *
 * @param {Map<string, {kind:string, context:object, at:number}>} prev
 * @param {Array<{key:string, kind:string, context:object}>} active
 * @param {number} [nowMs] A `timing.now()` reading. Monotonic where available;
 *   never an epoch timestamp (the two must not be mixed — see timing.js).
 * @returns {{next: Map, entered: Array, resolved: Array}}
 */
export function reconcileFriction(prev, active, nowMs = now()) {
  const open = prev instanceof Map ? prev : new Map();
  const next = new Map();
  const entered = [];
  const resolved = [];
  const fresh = [];
  const seen = new Set();

  // Pass 1 — carry over everything already open, collect the genuinely new.
  // Carrying over FIRST is what makes MAX_OPEN_EPISODES safe: an existing
  // episode can never be evicted by a newer one and then re-reported as
  // resolved-and-re-encountered on alternating passes.
  for (const s of active || []) {
    const key = s?.key;
    if (typeof key !== "string" || seen.has(key)) continue;
    seen.add(key);
    const existing = open.get(key);
    if (existing) next.set(key, existing);
    else fresh.push(s);
  }

  // Pass 2 — open the new ones, up to the ceiling.
  for (const s of fresh) {
    if (next.size >= MAX_OPEN_EPISODES) break;
    next.set(s.key, { kind: s.kind, context: s.context, at: nowMs });
    entered.push({ kind: s.kind, context: s.context });
  }

  // Pass 3 — anything open that is no longer true has been resolved.
  for (const [key, rec] of open) {
    if (next.has(key)) continue;
    const secs = elapsedSeconds(rec.at, nowMs);
    resolved.push({
      kind: rec.kind,
      context: rec.context,
      // Omitted rather than zeroed when unmeasurable. A fabricated 0 would read
      // as "the student fixed it instantly", which is the opposite of "we could
      // not measure it" — same rule timing.js applies to duration_ms.
      ...(secs === null ? {} : { resolved_within_s: secs }),
    });
  }

  return { next, entered, resolved };
}
