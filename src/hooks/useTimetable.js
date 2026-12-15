// Student timetable state: fetches published data once per (slug, planId),
// keeps the anchor + group choices, saves them 700 ms after the last change
// (only once the plan has a server id and its stored settings have loaded),
// and derives everything else with the pure src/lib/timetable/view.js model.
// The timetable is a VIEW of the live plan: plan edits re-derive instantly,
// with no round-trip.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api.js";
import { _personalCalendarImport } from "../lib/tenantFlags.js";
import { anchorColumns, defaultTerm, validAnchor } from "../lib/timetable/anchor.js";
import { EMPTY_CLASHES, sameClashes, sameClashList } from "../lib/timetable/clash.js";
import { todayIso } from "../lib/timetable/dates.js";
import { withPersonalOverlay } from "../lib/timetable/personal.js";
import { buildTimetableModel } from "../lib/timetable/view.js";
import { trackEvent } from "../lib/track.js";
import { useCalendarFeed } from "./useCalendarFeed.js";
import { usePersonalCalendar } from "./usePersonalCalendar.js";

const SAVE_DELAY_MS = 700;
// A failed GET is retried after 1 s, then 3 s later; a third failure surfaces
// the inline retry line (loadFailed) instead of silently dropping the feature.
const RETRY_DELAYS_MS = Object.freeze([1000, 3000]);
// One shared empty list, so a tenant without the timetable hands the memo'd
// PlanChecklist the same `clashList` on every App render.
const EMPTY_LIST = Object.freeze([]);
const EMPTY_SETTINGS = Object.freeze({ anchor: null, groups: Object.freeze({}) });

// Local picks over stored groups, per course, so picking a lab keeps the
// stored tutorial of the same course.
function mergeGroups(stored, picked) {
  const out = { ...stored };
  for (const [code, kinds] of Object.entries(picked)) out[code] = { ...(stored[code] || {}), ...kinds };
  return out;
}

// `offsetKnown` (App passes useIntake's offsetSettled): false only while the
// intake read is in flight; a failed read settles at the safe default 0.
// Callers that do not pass it are never pending.
export function useTimetable({ enabled, slug, planId, plan, n, offset, offsetKnown = true }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // Bumped by retry(): re-runs the fetch effect after the retries gave up.
  const [retryNonce, setRetryNonce] = useState(0);
  const [settings, setSettings] = useState(EMPTY_SETTINGS);
  const [selectedTermId, setSelectedTermId] = useState(null);
  const [saveError, setSaveError] = useState(false);
  const timer = useRef(null);
  // The debounced save not yet sent, bound to the planId it was made for.
  const pendingSave = useRef(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // The plan the local settings belong to. Switching away from a saved plan
  // (to another one, or to null when the plan is cleared) resets them in the
  // same render, before any effect or click can read them, so plan A's anchor
  // and groups can never be saved under plan B. Only a plan that never had an
  // id keeps its settings when the id arrives: carryTo marks that id, and the
  // fetch for it saves an anchor picked while the plan was still unsaved.
  const [settingsOwner, setSettingsOwner] = useState(planId);
  const carryTo = useRef(null);
  // settings-save replaces the whole stored row, so nothing is saved for a
  // plan until its stored settings have loaded (loadedFor). A pick made
  // before that is held (heldFor) and saved once, merged over what loaded.
  const loadedFor = useRef(undefined);
  const heldFor = useRef(null);
  if (settingsOwner !== planId) {
    setSettingsOwner(planId);
    setSaveError(false);
    heldFor.current = null;
    // A→B→A before B loads must not treat A as still loaded.
    loadedFor.current = undefined;
    carryTo.current = settingsOwner == null ? planId : null;
    if (settingsOwner != null) {
      setSettings(EMPTY_SETTINGS);
      settingsRef.current = EMPTY_SETTINGS;
    }
  }

  const flushSave = useCallback(() => {
    clearTimeout(timer.current);
    const send = pendingSave.current;
    pendingSave.current = null;
    if (send) send();
  }, []);

  const persist = useCallback(
    (next) => {
      setSettings(next);
      if (!planId) return;
      if (loadedFor.current !== planId) {
        heldFor.current = planId;
        return;
      }
      clearTimeout(timer.current);
      pendingSave.current = () =>
        api
          .saveTimetableSettings({
            tenant: slug,
            action: "settings-save",
            planId,
            anchor: next.anchor,
            groups: next.groups,
          })
          .then(() => setSaveError(false))
          .catch(() => setSaveError(true));
      timer.current = setTimeout(flushSave, SAVE_DELAY_MS);
    },
    [planId, slug, flushSave]
  );

  // Leaving the page, or switching plan, sends a save still waiting on the
  // debounce (fire and forget) rather than dropping it: a group picked just
  // before navigating away would otherwise be lost. A pick still held for a
  // plan whose settings never loaded is not sent: without the stored row to
  // merge over, it would overwrite it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: planId/slug are the trigger — the cleanup must run when they change, flushing the save made for the OLD plan
  useEffect(() => flushSave, [planId, slug, flushSave]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: retryNonce is the trigger — retry() bumps it to re-run the fetch after the automatic retries gave up
  useEffect(() => {
    if (!enabled || !slug || !api.backendEnabled) return undefined;
    let cancelled = false;
    let retryTimer = null;
    setLoading(true);
    setLoadFailed(false);
    const onLoaded = (d) => {
      // Consumed only by a fetch that lands, so StrictMode's double effect
      // cannot swallow the null -> id carry-over.
      const carried = planId != null && carryTo.current === planId;
      const held = planId != null && heldFor.current === planId;
      carryTo.current = null;
      heldFor.current = null;
      loadedFor.current = planId;
      setData(d);
      setLoading(false);
      const stored = { anchor: d.settings?.anchor ?? null, groups: d.settings?.groups || {} };
      const local = settingsRef.current;
      const merged = { anchor: local.anchor ?? stored.anchor, groups: mergeGroups(stored.groups, local.groups) };
      // Save once, merged over what loaded: a pick made while this plan's
      // settings were loading, or an anchor picked while the plan had no id
      // (unless the stored settings already carry one, which then win).
      if (held || (carried && local.anchor && !stored.anchor)) persist(merged);
      else setSettings(stored.anchor ? stored : merged);
    };
    const attempt = (failures) => {
      // then(ok, fail), not .catch: a throw while applying a loaded payload
      // must not be mistaken for a failed GET and retried.
      api.getTimetable(slug, planId).then(
        (d) => {
          if (!cancelled) onLoaded(d);
        },
        (err) => {
          if (cancelled) return;
          // A 4xx is an answer, not an outage: signed out (401), not enabled
          // (404), ID-account tenant (403), rate-limited (429). Final and
          // silent, as before the retry existed — retrying would only repeat
          // it (and a 429 would make it worse).
          const status = err?.status;
          if (status >= 400 && status < 500) {
            setData(null);
            setLoading(false);
            return;
          }
          if (failures < RETRY_DELAYS_MS.length) {
            retryTimer = setTimeout(() => attempt(failures + 1), RETRY_DELAYS_MS[failures]);
            return;
          }
          setData(null);
          setLoadFailed(true);
          setLoading(false);
        }
      );
    };
    attempt(0);
    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
    };
  }, [enabled, slug, planId, persist, retryNonce]);

  const retry = useCallback(() => setRetryNonce((x) => x + 1), []);

  const slotsPerYear = data?.slotsPerYear || null;
  const terms = data?.terms || EMPTY_LIST;
  const anchorTerm = useMemo(() => defaultTerm(terms, todayIso()), [terms]);
  const anchorChoices = useMemo(
    () =>
      anchorTerm && slotsPerYear ? anchorColumns(anchorTerm, { slotsPerYear, offset, periodCount: n }) : EMPTY_LIST,
    [anchorTerm, slotsPerYear, offset, n]
  );

  // An anchor picked under a different intake reads as unset (prompt again).
  const anchor = slotsPerYear ? validAnchor(settings.anchor, { slotsPerYear, offset }) : null;
  const groups = settings.groups;

  const planModel = useMemo(() => {
    if (!data || !anchor) return null;
    return buildTimetableModel({ data, anchor, groups, planEntries: plan || [], slotsPerYear, periodCount: n });
  }, [data, anchor, groups, plan, slotsPerYear, n]);

  // The student's TUMonline calendar (integrations spec §I3.4), for every
  // term of the plan, laid over the plan's model: its blocks are drawn beside
  // the plan's and its clashes join the plan-wide clash list — the same list
  // whichever term tab is on screen. Flag off (read at render: a live
  // binding), no request and the model is unchanged.
  const planTerms = useMemo(() => (planModel?.views || EMPTY_LIST).map((v) => v.term), [planModel]);
  const personalCalendar = usePersonalCalendar({
    enabled: !!(enabled && _personalCalendarImport),
    slug,
    terms: planTerms,
  });
  const model = useMemo(
    () => withPersonalOverlay(planModel, personalCalendar.events),
    [planModel, personalCalendar.events]
  );

  // Same clashes after a plan edit -> the same Map, so PlanCard's context
  // consumers do not all re-render on every edit.
  const lastClashes = useRef(EMPTY_CLASHES);
  const clashCodes = useMemo(() => {
    const next = model?.clashCodes || EMPTY_CLASHES;
    return sameClashes(lastClashes.current, next) ? lastClashes.current : next;
  }, [model]);
  lastClashes.current = clashCodes;
  const lastClashList = useRef(EMPTY_LIST);
  const clashList = useMemo(() => {
    const next = model?.clashList || EMPTY_LIST;
    return sameClashList(lastClashList.current, next) ? lastClashList.current : next;
  }, [model]);
  lastClashList.current = clashList;

  const setAnchorColumn = useCallback(
    (period) => {
      if (!anchorTerm) return;
      persist({
        ...settingsRef.current,
        anchor: { academicYear: anchorTerm.academicYear, slot: anchorTerm.catalogueSlot, period },
      });
    },
    [anchorTerm, persist]
  );

  const setGroup = useCallback(
    (code, kind, label) => {
      const cur = settingsRef.current;
      persist({ ...cur, groups: { ...cur.groups, [code]: { ...(cur.groups[code] || {}), [kind]: label } } });
      trackEvent("timetable_group_chosen", { kind });
    },
    [persist]
  );

  // For the "All courses" view (T6): every published session, and which
  // codes the plan already holds.
  const planCodes = useMemo(() => new Set((plan || []).map((p) => p.course?.code).filter(Boolean)), [plan]);
  // `feed` is absent from the GET (undefined) whenever the tenant's
  // calendarFeed is off. Read only once `data` is this plan's fetch, so a
  // plan switch never shows the previous plan's link status.
  const calendarFeed = useCalendarFeed({
    slug,
    planId,
    initial: loadedFor.current === planId ? data?.feed : undefined,
  });

  const views = model?.views || EMPTY_LIST;
  const selectedView = views.find((v) => v.term.id === selectedTermId) || views[0] || null;

  return {
    available: !!(enabled && terms.length),
    loading,
    // The GET failed on every attempt: show the inline retry line.
    loadFailed,
    retry,
    // The intake offset is not known yet, so no anchor can be judged: the
    // view shows its loading state rather than the anchor prompt.
    anchorPending: !offsetKnown,
    anchorTerm,
    anchorChoices,
    anchor,
    setAnchorColumn,
    views,
    selectedView,
    selectTerm: setSelectedTermId,
    groups,
    setGroup,
    clashCodes,
    clashList,
    saveError,
    published: data,
    planCodes,
    calendarFeed,
    personalCalendar,
    // For the anchor chips' column labels and the .ics UIDs.
    planId,
    periodCount: n,
    offset,
  };
}
