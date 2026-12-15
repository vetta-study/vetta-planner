// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Shared "load a JSON path with Clerk auth" hook for admin pages. Built on the
// same apiFetch() every admin page already calls directly.
//
// Cancellation on unmount/dep change mirrors the AdminCurriculum.jsx version
// (src/pages/AdminCurriculum.jsx ~1164): a stale response from a superseded
// request (e.g. the tenant slug changed mid-flight) must never overwrite state
// for the request that replaced it. AdminHealth.jsx's version (~197) has no
// such guard — this hook always applies it, since it is strictly safer.
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "../lib/apiFetch.js";

export function useAdminFetch(path, { getToken, enabled = true } = {}, deps = []) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reloadToken, setReloadToken] = useState(0);

  const reload = useCallback(() => setReloadToken((n) => n + 1), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `deps` is the caller-declared dependency list, by design
  useEffect(() => {
    if (!enabled || !path) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    apiFetch(path, { getToken })
      .then((d) => {
        if (!cancelled) {
          setData(d);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, enabled, getToken, reloadToken, ...deps]);

  return { data, loading, error, reload };
}
