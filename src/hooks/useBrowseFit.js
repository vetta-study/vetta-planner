// Fit signals for Browse (browse-relevance spec §6.2), computed without
// blocking the phone: the first page of cards synchronously, the rest in
// setTimeout(0) chunks so no single task runs long. The math is
// src/lib/browse/fit.js's; this hook only schedules it.
//
// `context` is null unless the tenant's browseFit flag is on (App.jsx builds
// it, for the Plan A panel only): { plan, before, rulesConfig, splitCodes,
// makeEntry }. Null in, null out: no work, no state, and every consumer
// renders exactly as it did before the feature existed.
import { useEffect, useMemo, useState } from "react";
import { computeFits } from "../lib/browse/fit.js";
import { runValidation } from "../lib/validation.js";

// One page of Browse results (ResultList RESULTS_PER_PAGE).
export const FIT_FIRST_PAGE = 40;
export const FIT_CHUNK = 50;
// Stable defaults: a fresh `new Set()` / `[]` per render would change `base`
// every render, and the chunk effect would then re-run forever.
const NO_CODES = new Set();
const NO_CREDITS = [];

export function useBrowseFit({
  courses,
  context,
  completedCredits = NO_CREDITS,
  completedCodes = NO_CODES,
  periodCount = 4,
  offset = 0,
  targetQ,
  firstCodes,
}) {
  // Everything a fit depends on. A new plan, rules config, placement or
  // semester filter invalidates every fit; a new search or filter does not
  // (fits are per course, not per list), which is why `firstCodes` is NOT here.
  const base = useMemo(() => {
    if (!context) return null;
    const { plan, rulesConfig } = context;
    const planCodes = new Set(plan.map((p) => p.course.code));
    return {
      candidates: (courses || []).filter((c) => !planCodes.has(c.code)),
      ctx: {
        plan,
        rulesConfig,
        completedCredits,
        completedCodes,
        periodCount,
        offset,
        targetQ,
        splitCodes: context.splitCodes,
        makeEntry: context.makeEntry,
        // App.jsx passes liveValidation, the sidebar's own result for this
        // exact plan and rules; recomputed only for a caller without one.
        before:
          context.before || runValidation(plan, rulesConfig, completedCredits, completedCodes, periodCount, offset),
      },
    };
  }, [courses, context, completedCredits, completedCodes, periodCount, offset, targetQ]);

  // The first page, synchronously, so the cards a student sees first never
  // wait. `firstCodes` (the visible order) decides which page that is; it is
  // read once per `base`, so re-sorting the list does not recompute.
  // biome-ignore lint/correctness/useExhaustiveDependencies: firstCodes is read only when base changes — a new visible order must not throw away fits that are still valid for the same plan
  const first = useMemo(() => {
    if (!base) return null;
    const wanted = new Set((firstCodes || []).slice(0, FIT_FIRST_PAGE));
    const head = base.candidates.filter((c) => wanted.has(c.code));
    for (const c of base.candidates) {
      if (head.length >= FIT_FIRST_PAGE) break;
      if (!wanted.has(c.code)) head.push(c);
    }
    return computeFits(head, base.ctx);
  }, [base]);

  // `lastComplete` survives a change of `base` on purpose: it is the last fit
  // map that covered every candidate, and the Best-fit ORDER keeps using it
  // while a new plan's fits fill in. Without it every Add would drop the list
  // back to catalogue order and jump to the new order a moment later — cards
  // moving under the student's finger, twice per click.
  const [rest, setRest] = useState({ base: null, fits: null, complete: false, lastComplete: null });

  useEffect(() => {
    if (!base || !first) return;
    const pending = base.candidates.filter((c) => !first.has(c.code));
    if (pending.length === 0) {
      setRest((prev) => ({ ...prev, base, fits: first, complete: true, lastComplete: first }));
      return;
    }
    const acc = new Map(first);
    let cancelled = false;
    let timer = null;
    const step = (from) => {
      if (cancelled) return;
      const chunk = pending.slice(from, from + FIT_CHUNK);
      for (const [code, fit] of computeFits(chunk, base.ctx)) acc.set(code, fit);
      const done = from + FIT_CHUNK >= pending.length;
      const fits = new Map(acc);
      setRest((prev) => ({ base, fits, complete: done, lastComplete: done ? fits : prev.lastComplete }));
      if (!done) timer = setTimeout(() => step(from + FIT_CHUNK), 0);
    };
    timer = setTimeout(() => step(0), 0);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [base, first]);

  if (!base) return null;
  const current =
    rest.base === base && rest.fits
      ? { fits: rest.fits, complete: rest.complete }
      : { fits: first, complete: base.candidates.length <= first.size };
  // What the Best-fit order may use: the current fits once they are complete,
  // otherwise the last complete map (null only before the very first one).
  return { ...current, orderFits: current.complete ? current.fits : rest.lastComplete };
}
