// The student's connected TUMonline calendar (docs/integrations/03-spec.md
// §I3.3–§I3.5): status, the events of the plan's terms, the "TUMonline"
// layer toggle, connect / disconnect, and the matched-courses read. Off (no
// request at all) unless the tenant's personalCalendarImport flag is on; a
// 404 or any failed status read hides the feature (`available` false).
//
// The pasted link is never kept here: connect() sends it once and forgets it.
// Reading the status is what refreshes the feed server-side (lazily, at most
// every 6 h) — there is no polling.

import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api.js";
import { addDays, todayIso } from "../lib/timetable/dates.js";
import { trackEvent } from "../lib/track.js";

const EMPTY = Object.freeze([]);
const MAX_RANGE_DAYS = 179;
// What the server keeps (api/_lib/personalCalendar/service.js refreshNow):
// events from 180 days back to 365 days ahead. A term wholly outside it has
// nothing to read, so it costs no request. A day of slack each side.
const KEPT_BEFORE_DAYS = 181;
const KEPT_AFTER_DAYS = 366;

// A term's lecture period, capped to the server's 180-day window; null when
// the term has no dates or lies wholly outside what the server keeps.
function rangeOf(term, today) {
  if (!term?.lectureStart || !term?.lectureEnd) return null;
  if (term.lectureEnd < addDays(today, -KEPT_BEFORE_DAYS) || term.lectureStart > addDays(today, KEPT_AFTER_DAYS))
    return null;
  const cap = addDays(term.lectureStart, MAX_RANGE_DAYS);
  return { from: term.lectureStart, to: term.lectureEnd < cap ? term.lectureEnd : cap };
}

// "from|to,from|to" of every plan term's range, deduplicated: a stable effect key.
function rangesKey(terms, today) {
  const keys = new Set();
  for (const term of terms || EMPTY) {
    const r = rangeOf(term, today);
    if (r) keys.add(`${r.from}|${r.to}`);
  }
  return [...keys].join(",");
}

function useStatus(on, slug) {
  const [status, setStatus] = useState(null);
  const [nonce, setNonce] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: nonce is the trigger — reload() bumps it to re-read the status after connect
  useEffect(() => {
    if (!on) {
      setStatus(null);
      return undefined;
    }
    let cancelled = false;
    api.personalCalendarStatus(slug).then(
      (s) => !cancelled && setStatus(s),
      () => !cancelled && setStatus(null)
    );
    return () => {
      cancelled = true;
    };
  }, [on, slug, nonce]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return [status, setStatus, reload];
}

// The events of EVERY plan term, not only the one on screen: the overlay's
// clashes join the plan-wide clash list (checklist, PlanCard), which must not
// change with the selected term tab. One request per term (each ≤ 180 days).
function usePlanEvents(on, slug, status, terms, today) {
  const [events, setEvents] = useState(EMPTY);
  const key = rangesKey(terms, today);
  const connected = status?.connected === true;
  const version = status?.lastSuccessAt ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the trigger — a fresh fetch on the server re-reads the events
  useEffect(() => {
    if (!on || !connected || !key) {
      setEvents(EMPTY);
      return undefined;
    }
    let cancelled = false;
    const ranges = key.split(",").map((r) => r.split("|"));
    // One failed range (a 429, a blip) must not blank the terms that loaded.
    Promise.allSettled(ranges.map(([from, to]) => api.personalCalendarEvents(slug, from, to))).then((pages) => {
      if (cancelled) return;
      const byId = new Map();
      for (const page of pages)
        if (page.status === "fulfilled") for (const e of page.value?.events || EMPTY) byId.set(e.id, e);
      setEvents(byId.size ? [...byId.values()] : EMPTY);
    });
    return () => {
      cancelled = true;
    };
  }, [on, connected, slug, key, version]);
  return [events, setEvents];
}

/** terms: the plan's timetable terms; today: "YYYY-MM-DD" (tests), default the local date. */
export function usePersonalCalendar({ enabled, slug, terms, today = todayIso() }) {
  const on = !!(enabled && slug && api.backendEnabled);
  const [status, setStatus, reload] = useStatus(on, slug);
  const [events, setEvents] = usePlanEvents(on, slug, status, terms, today);
  const [layerOn, setLayerOn] = useState(true);

  const connect = useCallback(
    async (url) => {
      try {
        const r = await api.personalCalendarAction(slug, { action: "connect", url });
        trackEvent("tumonline_calendar_connected", { matched: r?.matched ?? null });
        return r;
      } finally {
        reload();
      }
    },
    [slug, reload]
  );

  const disconnect = useCallback(async () => {
    await api.personalCalendarAction(slug, { action: "disconnect" });
    setStatus({ connected: false });
    setEvents(EMPTY);
    trackEvent("tumonline_calendar_disconnected", {});
  }, [slug, setStatus, setEvents]);

  const loadCourses = useCallback(() => api.personalCalendarCourses(slug), [slug]);

  return {
    available: on && status !== null,
    status,
    // What the timetable lays over the week: nothing while the layer is off.
    events: layerOn ? events : EMPTY,
    layerOn,
    setLayerOn,
    connect,
    disconnect,
    loadCourses,
  };
}
