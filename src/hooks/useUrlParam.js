// Generic URL-query-param-backed state, extracted from useStepNav.js once a
// second consumer (track/profile deep-linking) needed the identical mechanics.
//
// Makes `?key=value` the source of truth for one piece of state:
//   - `value` mirrors the query param (via `parse`, default identity).
//   - `setValue(v, {replace})` merge-preserving writes the param (via
//     `serialize`, default String) and updates state in the same call.
//     `replace` defaults to `defaultReplace` but can be overridden per call.
//     A serialized empty string deletes the param instead of writing `key=`,
//     so a fresh/unset value doesn't clutter the URL.
//   - `sanitize(candidate)` is caller-supplied and re-validates every value
//     that ever reaches state — the initial URL read AND every Back/Forward
//     sync — so a stale, hand-typed, or forged param can never land the app
//     on an illegal value.
//
// Sync direction is one-way (URL -> state): `setValue` writes the URL first
// and sets state to the same sanitized value in the same call, so the
// URL-watching effect below sees state already matches and no-ops. There is
// no state -> URL effect keyed on `value`, so there is no feedback loop to
// guard against — the only other URL write is `reconcile()`, which corrects
// the URL to match a sanitize() result (invalid/stale param, or a cascading
// change from a different key's sanitize) and converges in one extra pass
// since the corrected param then matches on the next read.
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

export function useUrlParam(key, { fallback, sanitize, parse = (x) => x, serialize = String, defaultReplace = false }) {
  const [params, setParams] = useSearchParams();
  const sanitizeRef = useRef(sanitize);
  sanitizeRef.current = sanitize;
  // `parse` defaults to a freshly-allocated identity function on every render
  // (default params re-evaluate each call) — ref it like sanitize so the
  // Back/Forward effect below doesn't re-run on every render just because
  // its identity changed, only when `params` actually does.
  const parseRef = useRef(parse);
  parseRef.current = parse;

  const raw = params.get(key);
  // Did the ENTRY url carry this param at all? Captured at first render,
  // because the mount effect below stamps the resolved fallback into the URL —
  // after that `params.get(key)` is never null and the question cannot be
  // asked any more. App.jsx's resumeAtPlanner effect needs it: an explicit
  // ?step= means a deep link, a Back/Forward walk or a Home click, and none of
  // those may be overridden.
  const hadParam = useRef(raw !== null).current;
  const candidateInitial = raw !== null ? parseRef.current(raw) : fallback;
  const initial = sanitizeRef.current(candidateInitial);
  const [value, setState] = useState(initial);

  // Rewrite ?key= to match `desired` (replace — a correction, not a user
  // navigation), unless it already does. A serialized empty string deletes
  // the param instead of writing `key=`, keeping an unset value tidy.
  function reconcile(desired) {
    const current = params.get(key);
    const serialized = serialize(desired);
    if (current === null && serialized === "") return; // already clean
    if (current === serialized) return; // already correct
    const next = new URLSearchParams(params);
    if (serialized === "") next.delete(key);
    else next.set(key, serialized);
    setParams(next, { replace: true });
  }

  // First paint: reconcile the URL with the resolved initial value. Covers
  // two cases: (1) the URL has no ?key yet — stamp the fallback so
  // refresh/Back/Forward are consistent from the very first render; (2) the
  // URL has a ?key but it was invalid and sanitize() already clamped
  // `initial` to something else on this same render — without this, `value`
  // would be correct but the URL would keep showing the stale/illegal param.
  // biome-ignore lint/correctness/useExhaustiveDependencies: mount-only by design, see comment above
  useEffect(() => {
    reconcile(initial);
  }, []);

  // Back/Forward (or any other ?key change not routed through setValue)
  // lands here: re-sanitize, sync state, AND reconcile the URL if sanitize
  // changed the value — e.g. another useUrlParam instance's sanitize just
  // cleared a related param (track -> profile), which changes `params` here
  // too but doesn't by itself correct THIS key. Without the reconcile call,
  // state would silently diverge from a URL that still shows the stale value
  // (same class of bug as the mount case, triggered by a cross-field cascade
  // instead of first paint). setValue already set state to the same
  // sanitized value it wrote, so this is a no-op for our own writes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reconcile is redefined each render but only ever reads params/key (already listed) plus the stable serialize/setParams — omitting it isn't stale, just avoids a pointless extra ref
  useEffect(() => {
    const r = params.get(key);
    if (r === null) return;
    const s = sanitizeRef.current(parseRef.current(r));
    setState((prev) => (prev === s ? prev : s));
    reconcile(s);
  }, [params, key]);

  function setValue(v, opts) {
    const replace = opts?.replace ?? defaultReplace;
    const s = sanitizeRef.current(v);
    const next = new URLSearchParams(params);
    const serialized = serialize(s);
    if (serialized === "") next.delete(key);
    else next.set(key, serialized);
    // `state` is opt-in (undefined for every existing caller, forwarded as-is
    // to react-router's navigate) — lets a caller stamp a marker onto the
    // history entry it creates, e.g. App.jsx's deep-link seed effect.
    setParams(next, { replace, state: opts?.state });
    setState(s);
  }

  return { value, setValue, hadParam };
}
