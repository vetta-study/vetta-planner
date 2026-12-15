// The plan's calendar subscription link (docs/plans/2026-10-04-timetable-next-spec.md
// §6.2/§8, T2). `initial` is the status the timetable GET returned for this
// plan — undefined when the server has the feature off, which hides the UI.
// A create/revoke answer overrides it, keyed to the plan it was made for, so
// switching plans can never show plan A's link status on plan B. The token
// itself is never kept here: createFeed returns the path to the caller once.

import { useCallback, useState } from "react";
import { api } from "../lib/api.js";
import { trackEvent } from "../lib/track.js";

export function useCalendarFeed({ slug, planId, initial }) {
  const [override, setOverride] = useState({ planId: null, feed: undefined });
  const feed = planId != null && override.planId === planId ? override.feed : initial;

  const createFeed = useCallback(
    async (lang) => {
      const r = await api.timetableFeed({ tenant: slug, action: "feed-create", planId, lang });
      setOverride({ planId, feed: r.feed });
      trackEvent("timetable_feed_created", {});
      return r.path;
    },
    [slug, planId]
  );

  const revokeFeed = useCallback(async () => {
    const r = await api.timetableFeed({ tenant: slug, action: "feed-revoke", planId });
    setOverride({ planId, feed: r.feed });
    trackEvent("timetable_feed_revoked", {});
  }, [slug, planId]);

  return { feed, planId, createFeed, revokeFeed };
}
