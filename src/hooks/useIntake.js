// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Owns the client's autumn/spring intake state so App.jsx does not grow another
// fetch block. One responsibility: read the signed-in student's intake for the
// active tenant, expose the derived offset, and write the answer once.
//
// `offset` is computed by intakeOffset() — the single place the offset is ever
// derived, shared verbatim with the server (api/_lib/hydratePlan.js), so client
// and server can never disagree about which columns a course is legal in.
//
// Flag off, signed out, or the request failing all resolve to offset 0, which is
// exactly today's behaviour. A student never sees a half-shifted planner because
// a fetch lost a race.
//
// See docs/superpowers/specs/2026-09-08-intake-autumn-spring-design.md §7.

import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api.js";
import { intakeOffset } from "../lib/planStructure.js";
import { getIntakeConfig } from "../lib/tenantFlags.js";

// `resolved` answers "is this offset AUTHORITATIVE, or just the safe default we
// fall back to?" — a question `enabled:false` cannot answer, because it is the
// same for a tenant without the feature (0 is genuinely correct, and the server
// agrees) and for a read that failed (0 is a guess, and the server may well
// resolve 2). Consumers that compare their offset against the SERVER's must not
// treat a guess as a disagreement. See usePlanAI.js's `_offset` guard.
const IDLE = { intake: "autumn", intakeSetAt: null, springOffset: 0, enabled: false, resolved: false, failed: false };

// `tenantReady` is App.jsx's catalogueReady: the tenant row has been fetched
// and hydrateTenantConfig() has run, so getIntakeConfig() reflects this tenant
// rather than the pre-hydration default of false.
export function useIntake(slug, signedIn, tenantReady = false) {
  const [state, setState] = useState(IDLE);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!slug || !signedIn || !api.backendEnabled || !tenantReady) {
      setState(IDLE);
      return;
    }
    // Do not ask at all on a tenant without the feature. The answer would
    // always be enabled:false, and the client already knows that from the
    // tenant row it fetched anyway — so this was one uncacheable, DB-hitting
    // request per page load per signed-in student, on every tenant, to learn
    // something it had already been told. That is the whole October TUM pilot.
    //
    // The SERVER stays authoritative for the value: it re-checks the same flag
    // and gates the write on it (api/intake.js). This only decides whether to
    // ask, never what the answer means. Both read the same tenants row, so they
    // cannot meaningfully disagree.
    //
    // Gated on tenantReady rather than checked bare, because _intakeChoice is
    // false until hydrateTenantConfig() runs — checking it too early would skip
    // the fetch on a tenant that does have the feature, and the student would
    // never be asked.
    if (!getIntakeConfig().enabled) {
      // The tenant has no intake feature, so 0 is the real answer, not a
      // fallback — resolveOwnerOffset returns 0 for this tenant too.
      setState({ ...IDLE, resolved: true });
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .getIntake(slug)
      .then((data) => {
        if (cancelled) return;
        // An empty answer (204) is a failed read, not a pending one: leaving both
        // flags false would keep the timetable on "Loading…" forever.
        if (!data) {
          setState({ ...IDLE, failed: true });
          return;
        }
        setState({
          intake: data.intake === "spring" ? "spring" : "autumn",
          intakeSetAt: data.intakeSetAt ?? null,
          springOffset: Number.isInteger(data.springOffset) ? data.springOffset : 0,
          enabled: data.enabled === true,
          resolved: true,
        });
      })
      // A failed read leaves the student on today's behaviour rather than on a
      // guess — never surfaced as an error, because there is nothing they could
      // do about it and the planner is fully usable at offset 0.
      .catch(() => {
        if (!cancelled) setState({ ...IDLE, failed: true });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slug, signedIn, tenantReady]);

  // How many courses the server moved when it re-placed the student's plans
  // under their declared intake, and any it could not place. Returned so the
  // caller can TELL them — a plan that silently rearranges itself the moment
  // you answer a question reads as a bug, not a feature.
  const setIntake = useCallback(
    async (value) => {
      const intake = value === "spring" ? "spring" : "autumn";
      const before = state;
      // The offset the caller will be running at once this resolves, returned
      // because the caller's own `offset` binding is still the pre-click one
      // inside its `.then`. Read from `state` (already a dependency of this
      // callback) rather than from inside a setState updater: React invokes an
      // updater lazily, on the next render, which can be AFTER this await.
      const nextOffset = state.enabled ? intakeOffset({ intake: { springOffset: state.springOffset } }, intake) : 0;
      // Optimistic: the modal must close on the click, not on the round-trip.
      setState((prev) => ({ ...prev, intake, intakeSetAt: new Date().toISOString() }));
      try {
        const saved = await api.setIntake(slug, intake);
        if (saved?.intake) {
          setState((prev) => ({ ...prev, intake: saved.intake, intakeSetAt: saved.intakeSetAt ?? prev.intakeSetAt }));
        }
        return { moved: saved?.moved || 0, stranded: saved?.stranded || [], ok: true, offset: nextOffset };
      } catch {
        // The write is no longer one-shot, so an optimistic value that the
        // server rejected is a REAL divergence now, not a harmless one: the
        // planner would lay out columns at an offset the saved plan was never
        // moved to. Roll back to what we last read — except for
        // `intakeSetAt`, which stays stamped so a failed FIRST answer does not
        // drop the student back into the blocking modal they just escaped.
        setState((prev) => ({ ...before, intakeSetAt: prev.intakeSetAt ?? before.intakeSetAt }));
      }
      // `offset: null` means "nothing changed server-side" — the caller must NOT
      // re-place its local plan off the back of a write that did not land.
      return { moved: 0, stranded: [], ok: false, offset: null };
    },
    // `state` is a real dependency now that a failure has to roll back to the
    // last value we actually read from the server.
    [slug, state]
  );

  return {
    intake: state.intake,
    intakeSetAt: state.intakeSetAt,
    // The tenant flag is the kill switch: with it off the offset is 0 even if
    // the membership row somehow carries 'spring'.
    offset: state.enabled ? intakeOffset({ intake: { springOffset: state.springOffset } }, state.intake) : 0,
    needsChoice: state.enabled && state.intakeSetAt == null,
    enabled: state.enabled,
    // True once `offset` above is the server's answer rather than the safe
    // default. False while the read is still in flight and false forever after
    // one that failed — in both cases `offset` is 0 because that is the usable
    // fallback, NOT because the student starts in autumn.
    offsetKnown: state.resolved,
    // True once the read has finished either way: a view that waits for the
    // offset (the timetable's anchor) must stop waiting after a failed read
    // and fall back to offset 0, as the rest of the planner does.
    offsetSettled: state.resolved || state.failed,
    setIntake,
    loading,
  };
}
