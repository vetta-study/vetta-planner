// URL-synced wizard-step navigation.
//
// The student flow (landing -> track -> about-you -> planner -> columns) used to
// keep its current page in a bare `useState`, never reflected in the URL. That
// meant the whole multi-page flow was a single history entry, so the browser
// Back/Forward buttons couldn't walk between steps — pressing Back left the app
// entirely instead of going to the previous step.
//
// This is a thin wrapper over useUrlParam.js (the generic ?key= mechanics were
// extracted there once track/profile deep-linking needed the identical logic).
// `step` pushes a new history entry by default (Back should walk steps) —
// unlike track/profile, which default to `{replace:true}`.
//   - `navStep(n)` pushes (so Back returns to the prior step).
//   - `navStep(n, {replace:true})` is for programmatic transitions that should
//     NOT be a Back target (e.g. server-hydration jump-to-planner, full reset).
//   - `sanitize(candidate)` re-validates every step value that ever reaches
//     state — the initial URL read AND every Back/Forward sync — so a stale,
//     hand-typed, or forged `?step=` can never land the app on an illegal
//     screen (e.g. the planner with no track selected).
import { useUrlParam } from "./useUrlParam.js";

export function useStepNav({ fallback, sanitize }) {
  const {
    value: step,
    setValue: navStep,
    hadParam: entryHadStep,
  } = useUrlParam("step", {
    fallback,
    sanitize,
    parse: Number,
    serialize: String,
    defaultReplace: false,
  });
  return { step, navStep, entryHadStep };
}
