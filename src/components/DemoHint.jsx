import { useState } from "react";
import { t } from "../lib/i18n.js";
import { storage } from "../lib/storage.js";
import { _isDemo } from "../lib/tenantFlags.js";
import { bd, P, T } from "../lib/theme.js";

var STORAGE_KEY = "aePlanner.tum.hints";

function readDismissed() {
  var raw;
  try {
    raw = storage.get(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (_) {
    return [];
  }
}

function persistDismissed(id) {
  var cur = readDismissed();
  try {
    if (cur.indexOf(id) < 0) {
      cur.push(id);
      storage.set(STORAGE_KEY, JSON.stringify(cur));
    }
  } catch (_) {
    // localStorage unavailable — hint just won't stay dismissed across reloads
  }
}

// Small dismissible inline callout shown only in TUM pitch-demo mode
// (_isDemo, see tenantFlags.js) — guides a viewer through the self-build
// flow (track pick, Browse Electives, Ask AI, validation strip) without
// requiring a tour library. Dismissal persists per-browser via localStorage
// so a repeat run-through of the demo is clean.
export var DemoHint = (props) => {
  var id = props.id;
  var [dismissed, setDismissed] = useState(() => readDismissed().indexOf(id) >= 0);
  if (!_isDemo || dismissed) return null;
  return (
    <div
      role="note"
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 8,
        background: P.cyanLt,
        border: `1px solid ${P.cyanMd}`,
        borderRadius: T.rMd,
        padding: "8px 10px",
        margin: "8px 0",
        fontFamily: bd,
        fontSize: 12,
        color: P.cyanDk,
        lineHeight: 1.5,
        ...props.style,
      }}
    >
      <span style={{ flex: 1 }}>{props.children}</span>
      <button
        type="button"
        aria-label={t("Dismiss hint")}
        onClick={() => {
          persistDismissed(id);
          setDismissed(true);
        }}
        style={{
          background: "none",
          border: "none",
          cursor: "pointer",
          padding: 0,
          color: P.cyanDk,
          fontSize: 14,
          lineHeight: 1,
          flexShrink: 0,
        }}
      >
        ×
      </button>
    </div>
  );
};
