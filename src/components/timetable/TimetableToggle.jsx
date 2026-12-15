// "Plan | Timetable" segmented control — the LangToggle pattern (ChromeBar.jsx):
// a --tab-track groove with 3px padding, the active half a white pill. The
// control is 44px tall overall; the segments lose the groove's 6px.
// `options` ([{ value, label }], labels already translated) reuses the same
// control for "My timetable | All courses" (T6).

import { t } from "../../lib/i18n.js";
import { bd, P, T } from "../../lib/theme.js";

export function TimetableToggle({ value, onChange, options, label }) {
  const opts = options || [
    { value: "plan", label: t("Plan") },
    { value: "timetable", label: t("Timetable") },
  ];
  function seg(v) {
    const on = value === v;
    return {
      height: 38,
      padding: "0 16px",
      border: "none",
      borderRadius: T.rPill,
      background: on ? P.card : "transparent",
      color: on ? P.ink : P.text2,
      fontFamily: bd,
      fontSize: 13,
      fontWeight: on ? 700 : 600,
      cursor: "pointer",
      whiteSpace: "nowrap",
    };
  }
  return (
    <div
      {...(label ? { role: "group", "aria-label": label } : {})}
      style={{ display: "inline-flex", padding: 3, borderRadius: T.rPill, background: T.tabTrack, flexShrink: 0 }}
    >
      {opts.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          style={seg(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
