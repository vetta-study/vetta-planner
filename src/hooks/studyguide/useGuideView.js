// studyguide_viewed once per pathname and page kind (06-spec §8). The ref
// also absorbs StrictMode's double effect run in development.

import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { trackGuideView } from "../../lib/studyguide/analytics.js";

export function useGuideView(pageKind, courseCode) {
  const { pathname } = useLocation();
  const last = useRef(null);
  useEffect(() => {
    const key = `${pathname}|${pageKind}`;
    if (!pageKind || last.current === key) return;
    last.current = key;
    trackGuideView(pageKind, courseCode);
  }, [pathname, pageKind, courseCode]);
}
