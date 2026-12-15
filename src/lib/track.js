// Fire-and-forget funnel analytics — dual-sink.
//   1. enqueue   → batched POST /api/analytics → events table (always; first-party)
//   2. phCapture → PostHog EU (consent-gated; posthog.js no-ops if not granted)
// Both calls are wrapped in try/catch so a failure never affects the UI.
// Named trackEvent (not track) to avoid colliding with the `track` state var
// that App.jsx still owns.
//
// Sink 1 goes through lib/eventQueue.js rather than api.logEvent since W6: one
// request per ~10 events instead of one per event, flushed on count, on a
// 3000 ms timer, or on page teardown. The queue keeps the localhost skip
// api.logEvent had. Two analytics paths deliberately stay unbatched because
// they fire while something is already going wrong and must not sit in a
// buffer that may never flush: client_crash (src/main.jsx) and
// quality_api_error (src/lib/apiFetch.js), both of which POST directly.
//
// session_id is sent inside `payload`; api/analytics.js's eventRow() derives
// events.session_id from it and eventPayload() strips it back out before the
// jsonb `payload` column is written, so the server stores it in exactly one
// place. The client still has to send it here — this is the only copy that
// ever leaves the browser.
//
// WHY THIS LIVES HERE AND NOT IN App.jsx (moved by analytics-coverage-plan W3):
// it used to be a module-private function inside App.jsx, which meant every
// component that wanted to fire an event had to be handed it as a prop. W3
// instruments BrowseElectives, BrowseCard and PlanCard; PlanCard alone has five
// render sites across two files (src/App.jsx x4 and src/components/SemesterGrid.jsx),
// so prop-threading would have meant a pass-through prop on SemesterGrid and
// three React.memo boundaries to keep referentially stable — with a silent
// "one call site left unwired" failure mode at every one of them. A module
// import binds once and cannot be forgotten at a call site.
// There is no import cycle: this module imports only from src/lib/*, and
// nothing under src/lib imports App.jsx. Components must import THIS file, never
// App.jsx, or that stops being true.
import { enqueue } from "./eventQueue.js";
import { phCapture } from "./posthog.js";
import { getSession, sessionStartProps } from "./sessionId.js";
import { getActiveTenantSlug } from "./tenant.js";

export function trackEvent(type, payload) {
  // Called on every event, which is what makes the 30-minute inactivity window
  // *rolling*. isNew is true only on the call that minted the session, so a
  // remount re-enters here and does not re-fire session_started. Fired before
  // the triggering event so session_started is the session's first row; the
  // type guard stops the recursion at one level.
  // session_ended is excluded from the mint-and-fire path: it only ever runs
  // during page teardown, and a session minted there is a phantom — nothing
  // will ever happen in it, so announcing its start is pure noise. It also
  // brings its OWN session_id (takeSessionEnd reads the session without
  // refreshing it), which is why the assignment below never overwrites one
  // that is already set: a tab hidden past the 30-minute window would
  // otherwise stamp session A's exit with the id of the session B that
  // getSession just minted underneath it.
  const s = getSession();
  if (s.isNew && type !== "session_started" && type !== "session_ended")
    trackEvent("session_started", sessionStartProps());
  const p = { ...payload };
  if (s.id && p.session_id == null) p.session_id = s.id;
  try {
    enqueue(getActiveTenantSlug(), type, p);
  } catch {}
  try {
    phCapture(type, p);
  } catch {}
}
