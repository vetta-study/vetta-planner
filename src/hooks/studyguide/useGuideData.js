// Data hooks for the study guide pages. One small state machine each:
// { status: "loading" | "ready" | <errorKind>, data }. The index rows keep ONE
// array identity per load, because useCourseSearch memoises its index on the
// catalogue array's identity (src/hooks/useCourseSearch.js).

import { useCallback, useEffect, useState } from "react";
import {
  errorKind,
  fetchGuideCourse,
  fetchGuideIndex,
  fetchGuideProgramme,
  fetchGuideRegulation,
  fetchGuideTrack,
} from "../../lib/studyguide/api.js";

function useLoad(loader, deps) {
  const [state, setState] = useState({ status: "loading", data: null });
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `deps` is the caller's key list; `loader` is a fresh closure over exactly those keys
  useEffect(() => {
    let alive = true;
    setState({ status: "loading", data: null });
    loader()
      .then((data) => alive && setState({ status: "ready", data }))
      .catch((err) => alive && setState({ status: errorKind(err), data: null }));
    return () => {
      alive = false;
    };
  }, [...deps, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, retry };
}

export function useGuideIndex(slug) {
  return useLoad(() => fetchGuideIndex(slug), [slug]);
}

// S3: a requested academic year ("2025-26") is passed on; none keeps the old call shape.
const withYear = (args, year) => (year ? [...args, year] : args);

export function useGuideCourse(slug, code, year = null) {
  return useLoad(() => fetchGuideCourse(...withYear([slug, code], year)), [slug, code, year]);
}

export function useGuideTrack(slug, trackCode) {
  return useLoad(() => fetchGuideTrack(slug, trackCode), [slug, trackCode]);
}

export function useGuideProgramme(slug, programme, year = null) {
  return useLoad(() => fetchGuideProgramme(...withYear([slug, programme], year)), [slug, programme, year]);
}

export function useGuideRegulation(slug, programme, regulation, year = null) {
  return useLoad(
    () => fetchGuideRegulation(...withYear([slug, programme, regulation], year)),
    [slug, programme, regulation, year]
  );
}
