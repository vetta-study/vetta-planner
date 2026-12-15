// Planner handlers for links coming back from the study guide
// (docs/studyguide/06-spec.md §4.4, S-16):
//   ?add=<code>                      open Browse searched to that code (the
//                                    engine pins an exact code match first).
//                                    Nothing is added without the student's
//                                    own click on Add, so every plan rule
//                                    still applies. Before the planner step
//                                    it waits in sessionStorage.
//   ?shortlist=A,B,C                 open Browse restricted to those codes
//   ?view=timetable[&course=<code>]  timetable view; a known course's block ringed
//   ?restoreBrowse=1                 reopen Browse as it was before the guide
// Read once when the catalogue is ready; unknown codes are dropped, and every
// consumed param is removed from the URL (replace, no history entry).

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  readGuideParams,
  savePendingAdd,
  stripGuideParams,
  takeBrowseState,
  takePendingAdd,
} from "../lib/guideHandoff.js";
import { getActiveTenantSlug } from "../lib/tenant.js";

const PLANNER_STEP = 3;

export function useGuideHandoff({
  catalogueReady,
  step,
  courses,
  timetableAvailable,
  setBrowse,
  setSearchSeed,
  setPlannerView,
}) {
  const [params, setParams] = useSearchParams();
  const [seedCodes, setSeedCodes] = useState(null);
  const [initialState, setInitialState] = useState(null);
  const [addCode, setAddCode] = useState(null);
  const [timetableRequest, setTimetableRequest] = useState(null); // { code: string|null }
  const [highlightCode, setHighlightCode] = useState(null);
  const handled = useRef(false);
  const coursesRef = useRef(courses);
  coursesRef.current = courses;
  const known = (code) => coursesRef.current.some((c) => c.code === code);

  // biome-ignore lint/correctness/useExhaustiveDependencies: read once at the catalogueReady transition; params/setters are read at that moment on purpose
  useEffect(() => {
    if (!catalogueReady || handled.current) return;
    handled.current = true;
    const gp = readGuideParams(params.toString());
    if (!gp.any) return;
    setParams(stripGuideParams(params), { replace: true });
    const slug = getActiveTenantSlug();
    if (gp.add && known(gp.add)) {
      savePendingAdd(slug, gp.add);
      setAddCode(gp.add);
    }
    const codes = gp.shortlist.filter(known);
    if (codes.length) {
      setSeedCodes(codes);
      setBrowse(true);
    }
    if (gp.restoreBrowse) {
      setInitialState(takeBrowseState(slug));
      setBrowse(true);
    }
    if (gp.timetable) {
      setTimetableRequest({ code: gp.timetableCourse && known(gp.timetableCourse) ? gp.timetableCourse : null });
    }
  }, [catalogueReady]);

  // ?add= lands on the planner step only: before a track is chosen there is no
  // Browse to open, so it waits (in state and in sessionStorage).
  // biome-ignore lint/correctness/useExhaustiveDependencies: setters from App are stable state setters
  useEffect(() => {
    if (!catalogueReady || step !== PLANNER_STEP) return;
    const stored = takePendingAdd(getActiveTenantSlug());
    const code = addCode || stored;
    if (!code) return;
    setAddCode(null);
    if (!known(code)) return;
    setBrowse(true);
    setSearchSeed(code);
  }, [catalogueReady, step, addCode]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: setPlannerView is a stable state setter
  useEffect(() => {
    if (!timetableRequest || !timetableAvailable) return;
    setPlannerView("timetable");
    if (timetableRequest.code) setHighlightCode(timetableRequest.code);
    setTimetableRequest(null);
  }, [timetableRequest, timetableAvailable]);

  return { seedCodes, setSeedCodes, initialState, setInitialState, highlightCode };
}
