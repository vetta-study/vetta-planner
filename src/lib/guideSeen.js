// One-time auto-open bookkeeping for the student guide.
//
// Lives in its own tiny module rather than
// alongside the component: App.jsx needs the "have they seen it?" check on
// every planner render, but StudentGuide.jsx is React.lazy'd. Exporting the key
// from the component would make App.jsx import the component eagerly and defeat
// the code split.

import { storage } from "./storage.js";
import { getActiveTenantSlug } from "./tenant.js";

// Bump the version suffix to re-show the guide to every existing student after
// a UI change big enough that the old walkthrough would mislead them.
const GUIDE_SEEN_PREFIX = "aePlanner.guideSeen.v1";

// Scoped per tenant. localStorage is per ORIGIN, and every tenant lives on the
// same origin under a path prefix (/tum, /tudelft), so one shared key meant
// reading the TUM guide suppressed TU Delft's first-run auto-open and vice
// versa — two different curricula, one flag. Sharing was harmless while only
// TUM had a guide; it stopped being harmless the moment TU Delft got its own
// section set. Real students only ever see one tenant, but anyone showing both
// (a demo, a coordinator, us) hit it immediately.
export function guideSeenKey(slug) {
  return `${GUIDE_SEEN_PREFIX}.${slug || getActiveTenantSlug()}`;
}

// Pre-tenant-scoping key. Only TUM ever had a guide while this key was in use,
// so a value here means "this student dismissed the TUM guide" and nothing
// else — it is adopted onto the tum key alone. Without this, every TUM student
// who already dismissed the guide would get it auto-opened at them one more
// time, purely because we renamed a localStorage key underneath them.
const LEGACY_KEY = GUIDE_SEEN_PREFIX;

// Runs on the tum read only. Doing it on any tenant would let a /tudelft visit
// consume and delete the legacy value before the TUM read ever saw it, which
// is the exact re-show this function exists to prevent.
function adoptLegacyKey(key) {
  if (key !== guideSeenKey("tum")) return null;
  const legacy = storage.get(LEGACY_KEY);
  if (!legacy) return null;
  storage.set(key, legacy);
  storage.remove(LEGACY_KEY);
  return legacy;
}

export function hasSeenGuide() {
  const key = guideSeenKey();
  return !!(storage.get(key) || adoptLegacyKey(key));
}

export function markGuideSeen() {
  storage.set(guideSeenKey(), new Date().toISOString());
}

// ── W6 part 3 (2026-09-22): the guide coach mark ─────────────────────────────
// Tenants with featureFlags.guideAutoOpen used to have the StudentGuide MODAL
// thrown open at them on their first arrival at the planner. The flag stays on
// (flipping it would change live TUM instantly); what it does changed — it now
// shows a small, ignorable coach mark under the "?" button instead.
//
// Its own key, not guideSeen's: dismissing a hint is not reading the guide, and
// conflating the two would make "never show the hint again" also mean "this
// student has seen the guide". Same tenant-scoped shape and the same reason —
// localStorage is per origin and every tenant shares it under a path prefix.
// Reads/writes go through storage.js, which try/catches every access, so a
// blocked-storage browser just re-shows the hint rather than throwing.
const COACH_MARK_PREFIX = "aePlanner.guideCoachMark.v1";

export function guideCoachMarkKey(slug) {
  return `${COACH_MARK_PREFIX}.${slug || getActiveTenantSlug()}`;
}

export function hasSeenGuideCoachMark() {
  return !!storage.get(guideCoachMarkKey());
}

export function markGuideCoachMarkSeen() {
  storage.set(guideCoachMarkKey(), new Date().toISOString());
}
