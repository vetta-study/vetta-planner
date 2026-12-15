// One run in the Integrations run panel: start it, keep ticking it every 2 s
// while it is open and the panel is mounted (each tick is one ≤50 s server
// slice), stop it, and apply selected changes from its preview
// (docs/integrations/03-spec.md §I1.5–I1.6).

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "../../lib/apiFetch.js";
import { OPEN_RUN } from "./labels.js";

const TICK_MS = 2000;
// A tick that made no progress (the schedule holds the run's lease) slows the
// panel down, so an open tab stays well inside the 120-per-10-min rate limit.
const STALLED_TICK_MS = 15_000;

// Auto-continues an open run; the effect's cleanup stops it when the panel closes.
function useAutoTick({ run, setRun, setError, post, fetchRun, onChanged }) {
  const ticking = useRef(false);
  const stalled = useRef(false);
  useEffect(() => {
    if (!run || !OPEN_RUN.has(run.status)) return;
    const tick = async () => {
      if (ticking.current) return;
      ticking.current = true;
      try {
        const d = await post("integrations-tick", { runId: run.id });
        stalled.current = d.run?.ticks === run.ticks;
        setRun(d.run);
        if (!OPEN_RUN.has(d.run?.status)) onChanged?.();
      } catch (err) {
        // 409 not_open: the schedule finished the run meanwhile — show where it ended.
        const d = await fetchRun(run.id).catch(() => null);
        if (d?.run && !OPEN_RUN.has(d.run.status)) setRun(d.run);
        else setError(err.message);
      } finally {
        ticking.current = false;
      }
    };
    const timer = setTimeout(tick, stalled.current ? STALLED_TICK_MS : TICK_MS);
    return () => clearTimeout(timer);
  }, [run, setRun, setError, post, fetchRun, onChanged]);
}

export function useIntegrationRun({ slug, getToken, onChanged }) {
  const [run, setRun] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [acceptResult, setAcceptResult] = useState(null);

  const post = useCallback(
    (action, body) => apiFetch(`/api/admin/${action}`, { method: "POST", body: { tenant: slug, ...body }, getToken }),
    [slug, getToken]
  );
  const fetchRun = useCallback(
    (id) => apiFetch(`/api/admin/integrations-run?tenant=${slug}&id=${id}`, { getToken }),
    [slug, getToken]
  );
  const guarded = async (fn) => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setBusy(false);
    }
  };
  useAutoTick({ run, setRun, setError, post, fetchRun, onChanged });
  const close = useCallback(() => setRun(null), []);

  const withRun = (fn) =>
    guarded(async () => {
      setAcceptResult(null);
      setRun((await fn()).run);
    });
  return {
    run,
    busy,
    error,
    acceptResult,
    start: (connection, dryRun) =>
      withRun(() => post("integrations-start", { connection, dryRun })).then(() => onChanged?.()),
    open: (runId) => withRun(() => fetchRun(runId)),
    abort: () => guarded(async () => setRun((await post("integrations-abort", { runId: run.id })).run)),
    accept: (items) =>
      guarded(async () => {
        setAcceptResult(await post("integrations-accept", { runId: run.id, items }));
        onChanged?.();
      }),
    close,
  };
}
