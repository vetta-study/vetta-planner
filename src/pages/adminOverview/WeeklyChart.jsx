// Weekly active students as 12 columns. Takes the API's `weeklyActive` (12 ISO
// weeks, oldest first). Three kinds of week, told apart by shape and label,
// never by colour alone:
//   a number → filled bar with the value on top
//   0        → a thin tick on the baseline, labelled 0
//   null     → 1–4 students, hidden for privacy: a short hatched outline, "<5"

import { useEffect, useId, useRef, useState } from "react";
import { P } from "../../lib/theme.js";

function weekLabel(week) {
  const d = new Date(`${week}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return week;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

const valuesOf = (weeks) => (weeks || []).map((w) => (w.students == null ? null : Number(w.students)));

function chartSummary(weeks) {
  const shown = weeks.filter((w) => w.students != null);
  if (!shown.length) return "Weekly active students: no week reached 5 students yet.";
  const first = shown[0];
  const last = shown[shown.length - 1];
  const hidden = weeks.length - shown.length;
  const range =
    shown.length === 1
      ? `${last.students} in the week of ${weekLabel(last.week)}`
      : `from ${first.students} in the week of ${weekLabel(first.week)} to ${last.students} in the week of ${weekLabel(last.week)}`;
  const gaps = hidden
    ? `; ${hidden} ${hidden === 1 ? "week had" : "weeks had"} fewer than 5 students and ${hidden === 1 ? "is" : "are"} hidden`
    : "";
  return `Weekly active students over the last ${weeks.length} weeks, ${range}${gaps}.`;
}

// Tracks the rendered width so the SVG is drawn at 1:1 and its text stays at
// its real size on a phone. jsdom has no ResizeObserver; the fallback is used.
function useWidth(fallback) {
  const ref = useRef(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => {
      const w = Math.round(entry.contentRect.width);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

const HEIGHT = 180;
const TOP = 20; // room for the value label above the tallest bar
const BOTTOM = HEIGHT - 24; // baseline; the week labels sit under it
const HIDDEN_H = 16; // height of a hidden-week placeholder
const TEXT = { fontFamily: "inherit", fontSize: 11 };

function HatchPattern({ id }) {
  return (
    <pattern id={id} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1="0" y1="0" x2="0" y2="5" stroke={P.slate3} strokeWidth="1.5" />
    </pattern>
  );
}

export function WeeklyChart({ weeks }) {
  const [ref, width] = useWidth(1080);
  // useId gives ":r1:"-style ids, which url(#…) does not always resolve.
  const hatchId = `wk-hatch-${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  const values = valuesOf(weeks);
  const n = values.length;
  const max = Math.max(1, ...values.filter((v) => v != null));
  const slot = n ? width / n : width;
  const barW = Math.max(8, Math.min(44, slot * 0.62));
  const scale = (BOTTOM - TOP) / max;
  // On a phone twelve dates do not fit: label every k-th week, counting back
  // from the latest so the most recent week is always named.
  const labelEvery = Math.max(1, Math.ceil(46 / slot));
  const anyHidden = values.some((v) => v == null);

  return (
    <div ref={ref} style={{ width: "100%", display: "flex", flexDirection: "column", gap: 8 }}>
      <svg
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        aria-label={chartSummary(weeks)}
        style={{ display: "block", maxWidth: "100%" }}
      >
        <defs>
          <HatchPattern id={hatchId} />
        </defs>
        <line x1={0} x2={width} y1={BOTTOM} y2={BOTTOM} stroke={P.border} />
        {values.map((v, i) => {
          const cx = slot * i + slot / 2;
          const x = cx - barW / 2;
          const key = weeks[i].week;
          if (v == null) {
            return (
              <g key={key} data-week="hidden">
                <rect
                  x={x + 0.5}
                  y={BOTTOM - HIDDEN_H}
                  width={barW - 1}
                  height={HIDDEN_H}
                  fill={`url(#${hatchId})`}
                  stroke={P.slate3}
                  strokeDasharray="3 2"
                  rx={2}
                />
                <text x={cx} y={BOTTOM - HIDDEN_H - 5} textAnchor="middle" fill={P.slate3} style={TEXT}>
                  {"<5"}
                </text>
              </g>
            );
          }
          const h = v === 0 ? 2 : Math.max(2, v * scale);
          return (
            <g key={key} data-week={v === 0 ? "zero" : "value"}>
              <rect
                x={x}
                y={BOTTOM - h}
                width={barW}
                height={h}
                fill={v === 0 ? P.slate3 : P.brandFill}
                rx={v === 0 ? 1 : 3}
              />
              <text
                x={cx}
                y={BOTTOM - h - 5}
                textAnchor="middle"
                fill={v === 0 ? P.slate3 : P.ink}
                style={{ ...TEXT, fontWeight: v === 0 ? 400 : 600 }}
              >
                {v}
              </text>
            </g>
          );
        })}
        {weeks.map((w, i) =>
          (n - 1 - i) % labelEvery === 0 ? (
            <text key={w.week} x={slot * i + slot / 2} y={HEIGHT - 6} textAnchor="middle" fill={P.slate3} style={TEXT}>
              {weekLabel(w.week)}
            </text>
          ) : null
        )}
      </svg>
      {anyHidden && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: P.slate2 }}>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" style={{ flexShrink: 0 }}>
            <defs>
              <HatchPattern id={`${hatchId}-key`} />
            </defs>
            <rect
              x="0.5"
              y="0.5"
              width="13"
              height="13"
              rx="2"
              fill={`url(#${hatchId}-key)`}
              stroke={P.slate3}
              strokeDasharray="3 2"
            />
          </svg>
          <span>Fewer than 5 students that week, so the number is hidden for privacy.</span>
        </div>
      )}
    </div>
  );
}
