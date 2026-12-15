// Debounced server-sync hook.
// Watches plan state and upserts to /api/plans 700ms after the last change.
// Also records affinity data (keyword↔course learning) on each sync.
// Returns { _remoteId (ref), hasRemoteId (state), setHasRemoteId, commitPlanChange,
//   syncState }.
//
// syncState is "idle" | "saving" | "saved" | "retrying" | "error" and drives
// the save-state
// indicator in the chrome bar. It describes the SERVER sync only: sessions where
// Clerk has not loaded yet, and backend-disabled ones, never sync, so they stay "idle" and render nothing
// rather than claiming a save that cannot happen. It never starts at "saved" —
// on first mount no save has occurred yet.
//
// Multi-semester structure (docs/archive/multi-semester-structure-plan.md §2/§6):
// - periodCount/structureMode/splitCourseCodes are serialized into the plan's
//   `state` jsonb (additive, alongside yv/filterProfile). The server
//   (api/plans.js) re-sanitizes all three against the tenant's own
//   rulesConfig.planStructure + featureFlags.multiSemester on every write —
//   this hook's job is only to carry them, never to trust or enforce bounds
//   client-side.
// - Creation of the FIRST remote plan row (no _remoteId yet) is gated on
//   structure initialization for flag-ON tenants (plan doc §2: "gate plan
//   creation on config hydration + explicit structure initialization, or the
//   picker races a default-4 remote row into existence"). The gate holds only
//   while the structure CHOICE IS ACTUALLY PENDING: App.jsx passes
//   `structureChoicePending` — the same expression as its showStructurePicker
//   (flag on, config present, empty plan, no structureMode yet) — so the gate
//   covers exactly the window in which StructurePicker.jsx is on screen and a
//   create would stamp the still-defaulting local periodCount (4) into the DB
//   before the student picks e.g. partTime/8. When the picker CANNOT show
//   (a pre-existing populated plan), App.jsx silently defaults structureMode
//   to "fullTime" and the plan syncs normally with the sanitized default
//   periodCount — gating on structureMode-null alone would have left such a
//   student permanently unsynced, since the picker (the only structureMode
//   setter) never renders for them. Flag-OFF tenants never gate —
//   `_multiSemester` false short-circuits immediately, identical to
//   pre-feature behavior. Only the very first CREATE is gated; an
//   already-existing remote plan (any update) always syncs normally.

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api.js";
import { HTTPError } from "../lib/apiFetch.js";
import { getActiveTenantSlug } from "../lib/tenant.js";
import { _multiSemester } from "../lib/tenantFlags.js";

// Backoff for transient (5xx / network) sync failures only. Two retries is the
// point where a student would have noticed and reloaded anyway.
const SYNC_RETRY_DELAYS = [2000, 6000];

// A 429 is not a rejection of the plan, only of the timing: the same body will
// be accepted once the limiter window moves. So it gets its own budget (three
// attempts in all) before falling through to the definitive-4xx path and its
// "Could not save your plan" toast. The server's Retry-After wins when it sent
// one, capped so a long value can't leave the indicator on "retrying" for
// minutes.
const RATE_LIMIT_RETRY_DELAYS = [3000, 10000];
const MAX_RETRY_AFTER_MS = 30000;

function rateLimitDelay(err, rateAttempt) {
  const fallback = RATE_LIMIT_RETRY_DELAYS[rateAttempt];
  return err.retryAfterMs > 0 ? Math.min(err.retryAfterMs, MAX_RETRY_AFTER_MS) : fallback;
}

// Pure creation-race predicate — exported for direct unit testing
// (src/hooks/usePlanSync.test.js) since the effect it guards is otherwise
// only exercisable through a full renderHook harness. See the file header
// for the "why". `hasRemoteId` is whether a plan row already exists (an
// update, which is never gated); `multiSemesterOn` is the tenant's
// featureFlags.multiSemester (tenantFlags.js's `_multiSemester`, read at the
// call site); `structureChoicePending` is App.jsx's showStructurePicker
// condition — true only while the picker is (about to be) on screen and the
// student's explicit choice is still outstanding. A non-empty pre-existing
// plan makes it false, so those students sync with the defaulted structure
// instead of deadlocking on a picker that can never render.
// api/plans.js's 409 for an id-less, course-less save that would have wiped
// an existing plan with courses.
function isStaleClient(err) {
  return err instanceof HTTPError && err.status === 409 && err.message === "stale_client";
}

export function shouldGateCreation(hasRemoteId, multiSemesterOn, structureChoicePending) {
  return !hasRemoteId && !!multiSemesterOn && !!structureChoicePending;
}

// A custom course carries its own details to the server, because there is no
// catalogue row to look them up from on the way back. Every other entry sends
// its code and nothing else, exactly as before — these four keys are absent
// (not `undefined`) on a catalogue course, so the request body is byte-identical
// for a plan that has no custom courses in it.
function customFields(p) {
  if (p.displayType !== "custom" || !p.course) return {};
  return {
    customName: p.course.name,
    customEc: p.course.ec,
    customLink: p.course.customLink || null,
    customSpan: p.course.span || 1,
  };
}

function coursesFromPlans(planA, planB) {
  return [
    ...(planA || [])
      .map((p) => ({
        courseCode: p.course?.code,
        variant: "A",
        assignedQ: p.assignedQ,
        displayType: p.displayType,
        ...customFields(p),
      }))
      .filter((p) => p.courseCode),
    ...(planB || [])
      .map((p) => ({
        courseCode: p.course?.code,
        variant: "B",
        assignedQ: p.assignedQ,
        displayType: p.displayType,
        ...customFields(p),
      }))
      .filter((p) => p.courseCode),
  ];
}

// Omits a field entirely (not even as an `undefined` key) rather than
// serializing a not-yet-resolved value — a caller that never passes
// periodCount/structureMode/splitCourseCodes still round-trips a plain
// {yv, filterProfile} state exactly as before this feature existed.
// Exported for direct unit testing alongside shouldGateCreation.
export function structureStateExtras(periodCount, structureMode, splitCourseCodes) {
  return {
    ...(periodCount != null ? { periodCount } : {}),
    ...(structureMode ? { structureMode } : {}),
    ...(Array.isArray(splitCourseCodes) && splitCourseCodes.length ? { splitCourseCodes } : {}),
  };
}

// Signature of a save payload (everything but the row id): the hook keeps the
// signature of the last payload the server accepted and skips a debounced save
// whose payload is identical. Before this, every page load POSTed the plan
// back unchanged (the effect fires once the restored/hydrated state lands),
// which bumped updated_at on every visit and — worse — let a device holding a
// stale local copy overwrite the server plan just by opening the page. Now
// only an actual edit saves. Exported for src/hooks/usePlanSync.test.js.
export function payloadSignature(payload) {
  if (!payload) return "";
  const { id: _id, ...rest } = payload;
  return fingerprint(JSON.stringify(rest));
}

// Two independent 32-bit FNV-1a passes over the JSON, hex-joined: a short
// stable fingerprint, so what localStorage keeps is 16 hex characters and not
// a second copy of the plan (courses, ambitions, free-text skills) that
// sign-out / delete-account would then have to wipe too.
function fnv1a(str, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
function fingerprint(str) {
  return fnv1a(str, 0x811c9dc5) + fnv1a(str, 0x12345678);
}

// Pure payload builder: `i` is the current props snapshot (see _inputs below).
function buildPayloadFrom(i, nextPlanA, nextPlanB, stateExtras) {
  return {
    tenant: getActiveTenantSlug(),
    trackCode: i.track || null,
    profileCode: i.profile || null,
    ambitionCode: i.ambitionCode || null,
    ambitionDetail: i.ambitionDetail || null,
    activeVariant: i.activePlan,
    ambitions: i.ambitions,
    skills: i.skills,
    state: { yv: i.yv, filterProfile: i.filterProfile, ...stateExtras },
    courses: coursesFromPlans(nextPlanA, nextPlanB),
  };
}

// The signature survives a reload in localStorage, next to the plan itself
// (plannerStorage.js's aePlanner.<slug>.v1): a restored local state that
// matches it was already saved by the previous session, so it is not re-sent;
// one that differs (an edit the previous session never got to save) still is.
function savedSigKey(slug) {
  return `aePlanner.${slug || "default"}.savedSig.v1`;
}
function readSavedSig(slug) {
  try {
    return localStorage.getItem(savedSigKey(slug)) || "";
  } catch {
    return "";
  }
}
function writeSavedSig(slug, sig) {
  try {
    if (sig) localStorage.setItem(savedSigKey(slug), sig);
    else localStorage.removeItem(savedSigKey(slug));
  } catch {}
}

export function usePlanSync({
  planA,
  planB,
  activePlan,
  track,
  profile,
  ambitionCode,
  ambitionDetail,
  ambitions,
  skills,
  yv,
  filterProfile,
  clerkUser,
  periodCount,
  structureMode,
  splitCourseCodes,
  // App.jsx's showStructurePicker condition — see shouldGateCreation. Falsy
  // (including omitted, for callers predating the multi-semester feature)
  // means "no choice pending", i.e. never gate.
  structureChoicePending,
  // App.jsx's planHydrated: false until the sign-in hydration (listPlans →
  // adopt the newest server plan) has settled. Gates only the first CREATE.
  // Defaults to true for callers that have no hydration step.
  planHydrated = true,
  // Optional: (err) => void, invoked when the DEBOUNCED (not commitPlanChange)
  // save is rejected with a definitive 4xx (out-of-range courses, stale-tab
  // structure-shrink reject — api/plans.js). A 4xx here means the server and
  // this debounced payload have genuinely diverged, so silently swallowing it
  // (the pre-existing behavior) leaves both sides disagreeing indefinitely
  // with the student never told their change didn't save. This hook has no
  // access to the plan-state setters (setPlanA/setPlanB live in App.jsx), so
  // it cannot re-fetch-and-reconcile on its own — onSyncRejected is the seam
  // a caller can use to do that. Optional and no-op by default: an unset
  // caller still gets a loud, distinguishable console.error instead of the
  // old generic warning.
  onSyncRejected,
  // Optional: () => void, invoked when the server answers an id-less save
  // with 409 stale_client (see isStaleClient). App re-runs its sign-in
  // hydration so the session adopts the server plan instead of retrying.
  onStaleClient,
} = {}) {
  var _syncTimer = useRef(null);
  var _remoteId = useRef(null);
  var [hasRemoteId, setHasRemoteId] = useState(false);
  var [syncState, setSyncState] = useState("idle");
  var _retryTimer = useRef(null);
  var _saveQueue = useRef(Promise.resolve());
  // Bumped by resetSync (Start over). Any save queued, debounced or retrying
  // under an older epoch is dropped instead of sent — a no-id save left over
  // from before the reset would otherwise recreate a row after delete-all.
  var _epoch = useRef(0);
  // Signature of the last payload the server accepted (see payloadSignature).
  // Seeded once from localStorage so a plain reload of an already-saved plan
  // sends nothing.
  var [initialSig] = useState(() => readSavedSig(getActiveTenantSlug()));
  var _persistedSig = useRef(initialSig);
  // Set by markServerStateAdopted(): the next effect run sees state that came
  // FROM the server (sign-in hydration), so it is recorded as persisted
  // instead of being saved straight back.
  var _adoptNextState = useRef(false);
  const rememberPersisted = useCallback((sig) => {
    _persistedSig.current = sig;
    writeSavedSig(getActiveTenantSlug(), sig);
  }, []);
  const markServerStateAdopted = useCallback(() => {
    _adoptNextState.current = true;
  }, []);
  // Signature of the payload currently on the wire (null when idle). An edit
  // reverted while a save is in flight must still be sent: its signature
  // equals the persisted one, but the request on the wire carries the
  // un-reverted plan and will be recorded as persisted when it lands.
  var _inFlightSig = useRef(null);

  // Latest props, read by the stable callbacks below at CALL time: App.jsx's
  // sign-in hydration captures hasUnsavedLocalWork once per sign-in, and the
  // student may have picked a track or typed skills in the meantime.
  var _inputs = useRef(null);
  _inputs.current = {
    track,
    profile,
    ambitionCode,
    ambitionDetail,
    activePlan,
    ambitions,
    skills,
    yv,
    filterProfile,
    planA,
    planB,
    periodCount,
    structureMode,
    splitCourseCodes,
  };
  // The payload the server receives, minus the row id — shared by save() and
  // the effect's "has anything changed" check so the two can never disagree.
  const buildPayload = useCallback(
    (nextPlanA, nextPlanB, stateExtras) => buildPayloadFrom(_inputs.current, nextPlanA, nextPlanB, stateExtras),
    []
  );
  // True when the local state differs from the last payload the server
  // accepted — App.jsx's hydration keeps the local copy only in that case and
  // otherwise adopts the server plan, so a device that merely holds an OLD,
  // fully-saved copy no longer overwrites newer work done elsewhere.
  const hasUnsavedLocalWork = useCallback(() => {
    const i = _inputs.current;
    const sig = payloadSignature(
      buildPayloadFrom(i, i.planA, i.planB, structureStateExtras(i.periodCount, i.structureMode, i.splitCourseCodes))
    );
    return sig !== _persistedSig.current;
  }, []);
  // The server has no row for this student (deleted elsewhere, or never
  // created): whatever the device remembers as "persisted" is not, so the next
  // effect run creates the row again instead of deduping it away.
  const forgetPersisted = useCallback(() => rememberPersisted(""), [rememberPersisted]);

  // useCallback (not a plain function declaration) so its identity only
  // changes when one of these props actually changes — the debounce effect
  // below depends on it, and a fresh identity every render would reset the
  // 700ms timer on every unrelated App.jsx re-render instead of only on a
  // real plan/track/profile/etc. change.
  //
  // Saves run strictly one after another through _saveQueue, and `id` is read
  // when a save STARTS, not when it is queued. A save that lands behind an
  // in-flight create therefore picks up the id that create returns instead of
  // POSTing a second create — production had "My plan" rows minted in pairs
  // seconds apart from exactly that overlap (a cold Neon start keeps the first
  // POST pending past the next 700ms debounce).
  const save = useCallback(
    (nextPlanA, nextPlanB, stateExtras) => {
      const epoch = _epoch.current;
      const run = _saveQueue.current
        .catch(() => {})
        .then(async () => {
          if (epoch !== _epoch.current) return null;
          const payload = buildPayload(nextPlanA, nextPlanB, stateExtras);
          const sig = payloadSignature(payload);
          _inFlightSig.current = sig;
          try {
            const result = await api.upsertPlan({
              id: _remoteId.current || undefined,
              ...payload,
            });
            if (result?.plan?.id) {
              _remoteId.current = result.plan.id;
              setHasRemoteId(true);
            }
            rememberPersisted(sig);
            return result;
          } finally {
            if (_inFlightSig.current === sig) _inFlightSig.current = null;
          }
        });
      _saveQueue.current = run;
      return run;
    },
    [buildPayload, rememberPersisted]
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: buildPayload is a stable callback that reads profile/ambitionCode/ambitionDetail/activePlan/ambitions/skills/yv/filterProfile through the _inputs ref, so those are listed explicitly — the debounced save must still fire when one of them changes
  useEffect(() => {
    if (!api.backendEnabled) return;
    // /api/plans always requires a signed-in user (401 otherwise). Sign-in is
    // mandatory, so this only waits for Clerk to finish loading; plan state
    // still persists via localStorage meanwhile.
    if (!clerkUser) return;
    // Guard: don't sync until the user has at least picked a track or added a course.
    if (!track && (!planA || planA.length === 0) && (!planB || planB.length === 0)) return;
    // Multi-semester structure creation-race guard — see file header. Only
    // the very first plan row (no _remoteId yet) is gated, and only while the
    // structure picker's choice is actually pending.
    if (shouldGateCreation(!!_remoteId.current, _multiSemester, structureChoicePending)) return;
    // Sign-in hydration (App.jsx) is what adopts the plan this user already
    // has on the server. A create that fires before it settles mints a second
    // row next to that plan — so no create until it has.
    if (!_remoteId.current && !planHydrated) return;
    var extras = structureStateExtras(periodCount, structureMode, splitCourseCodes);
    var sig = payloadSignature(buildPayload(planA, planB, extras));
    if (_adoptNextState.current) {
      // This state came from the server a moment ago (sign-in hydration):
      // record it as persisted and send nothing back.
      _adoptNextState.current = false;
      rememberPersisted(sig);
      setSyncState("saved");
      return;
    }
    // Nothing changed since the last accepted save (typically: a page load
    // restoring the plan the previous session already saved) — no request.
    // Unless a DIFFERENT payload is on the wire right now: then this state is
    // a revert of it and must follow (see _inFlightSig).
    if (sig === _persistedSig.current && (!_inFlightSig.current || _inFlightSig.current === sig)) {
      // An edit undone inside the debounce window lands here while the
      // indicator still says "saving" for a request that will never leave.
      setSyncState((s) => (s === "saving" || s === "retrying" ? "saved" : s));
      return;
    }
    clearTimeout(_syncTimer.current);
    clearTimeout(_retryTimer.current);
    // Armed the moment a change lands, not when the request leaves: during the
    // 700ms debounce there ARE unsaved changes, so "Saved" would be a lie.
    setSyncState("saving");
    var cancelled = false;
    var epoch = _epoch.current;
    async function attemptSave(attempt, rateAttempt = 0) {
      if (cancelled || epoch !== _epoch.current) return;
      setSyncState("saving");
      try {
        await save(planA, planB, extras);
        if (cancelled || epoch !== _epoch.current) return;
        setSyncState("saved");
      } catch (err) {
        if (cancelled || epoch !== _epoch.current) return;
        // api/plans.js refused to let this id-less save overwrite a plan that
        // has courses (fresh device / cleared storage). Not a divergence to
        // toast about and never something to retry: the caller re-hydrates
        // from the server plan, which then becomes this session's _remoteId.
        if (isStaleClient(err)) {
          setSyncState("idle");
          if (typeof onStaleClient === "function") {
            try {
              onStaleClient();
            } catch {}
          }
          return;
        }
        if (err instanceof HTTPError && err.status === 429 && rateAttempt < RATE_LIMIT_RETRY_DELAYS.length) {
          console.warn("[usePlanSync] save rate-limited (429), retrying:", err.message);
          setSyncState("retrying");
          _retryTimer.current = setTimeout(
            () => attemptSave(attempt, rateAttempt + 1),
            rateLimitDelay(err, rateAttempt)
          );
          return;
        }
        if (err instanceof HTTPError && err.status >= 400 && err.status < 500) {
          console.error(
            "[usePlanSync] server rejected the debounced save (client/server plan state diverged) — a manual refresh will re-sync:",
            err.message
          );
          setSyncState("error");
          if (typeof onSyncRejected === "function") {
            try {
              onSyncRejected(err);
            } catch {}
          }
          // No retry on 4xx: the same rejected body would just be rejected again.
          return;
        }
        console.warn("[usePlanSync] backend sync failed (localStorage kept):", err.message);
        if (attempt < SYNC_RETRY_DELAYS.length) {
          setSyncState("retrying");
          _retryTimer.current = setTimeout(() => attemptSave(attempt + 1), SYNC_RETRY_DELAYS[attempt]);
        } else {
          setSyncState("error");
        }
      }
    }
    _syncTimer.current = setTimeout(() => attemptSave(0), 700);
    return () => {
      cancelled = true;
      clearTimeout(_syncTimer.current);
      clearTimeout(_retryTimer.current);
    };
  }, [
    planA,
    planB,
    track,
    clerkUser,
    periodCount,
    structureMode,
    splitCourseCodes,
    structureChoicePending,
    planHydrated,
    onSyncRejected,
    onStaleClient,
    save,
    buildPayload,
    rememberPersisted,
    // buildPayload is stable and reads these through _inputs, so they are
    // listed here explicitly: a profile or ambition edit must still save.
    profile,
    ambitionCode,
    ambitionDetail,
    activePlan,
    ambitions,
    skills,
    yv,
    filterProfile,
  ]);

  // Start over: drop every pending, queued or retrying save, wait out the one
  // in flight, then forget the remote id. App awaits this BEFORE its
  // delete-all, so nothing from the old session can land after the delete.
  const resetSync = useCallback(async () => {
    _epoch.current += 1;
    clearTimeout(_syncTimer.current);
    clearTimeout(_retryTimer.current);
    await _saveQueue.current.catch(() => {});
    _remoteId.current = null;
    _adoptNextState.current = false;
    rememberPersisted("");
    setHasRemoteId(false);
    setSyncState("idle");
  }, [rememberPersisted]);

  // Atomic, awaitable save primitive for the restructure command
  // (src/components/RestructureDialog.jsx): snapshot -> apply -> await this
  // -> revert on {ok:false}. Bypasses the 700ms debounce entirely (and
  // cancels any pending debounced save first, so a stale queued save built
  // from pre-restructure planA/planB can't land afterward and clobber it).
  // nextStateExtras is passed through to the server as-is (not filtered by
  // structureStateExtras) — the restructure flow always computes a complete,
  // intentional {periodCount, structureMode, splitCourseCodes}, unlike the
  // debounced path where these may still be unresolved.
  async function commitPlanChange(nextPlanA, nextPlanB, nextStateExtras = {}) {
    if (!api.backendEnabled || !clerkUser) return { ok: true }; // localStorage-only mode: nothing server-side to fail
    clearTimeout(_syncTimer.current);
    clearTimeout(_retryTimer.current);
    setSyncState("saving");
    try {
      await save(nextPlanA, nextPlanB, nextStateExtras);
      setSyncState("saved");
      return { ok: true };
    } catch (err) {
      console.error("[usePlanSync] commitPlanChange rejected by the server:", err.message);
      setSyncState("error");
      return { ok: false };
    }
  }

  return {
    _remoteId,
    hasRemoteId,
    setHasRemoteId,
    commitPlanChange,
    resetSync,
    syncState,
    markServerStateAdopted,
    hasUnsavedLocalWork,
    forgetPersisted,
  };
}
