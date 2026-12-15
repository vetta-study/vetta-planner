// The shortlist as React state, mirrored to localStorage when it can be
// (src/lib/studyguide/shortlist.js). `persisted: false` drives the
// "Not saved on this device" line.

import { useCallback, useState } from "react";
import { readShortlist, toggleCode, writeShortlist } from "../../lib/studyguide/shortlist.js";

function safeStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function useShortlist(slug) {
  const [state, setState] = useState(() => readShortlist(slug, safeStorage()));
  const update = useCallback(
    (next) => {
      setState((prev) => {
        const codes = typeof next === "function" ? next(prev.codes) : next;
        const persisted = writeShortlist(slug, codes, safeStorage());
        return { codes, persisted };
      });
    },
    [slug]
  );
  const toggle = useCallback((code) => update((codes) => toggleCode(codes, code)), [update]);
  const remove = useCallback((code) => update((codes) => codes.filter((c) => c !== code)), [update]);
  return { codes: state.codes, persisted: state.persisted, toggle, remove };
}
