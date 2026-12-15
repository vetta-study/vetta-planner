// Mon–Fri (plus Sat when anything meets then) week grid for one term.
// 0.9 px per minute; overlapping blocks share the day side by side
// (layoutLanes). The grid scrolls sideways inside its own wrapper, never the
// page, and every column has a minimum width instead of max-content. A day
// with side-by-side blocks gets LANE_MIN px per lane, so a clash widens its
// column (and scrolls) instead of squeezing "MW0832" down to "MW083".

import { t } from "../../lib/i18n.js";
import { bd, P, T } from "../../lib/theme.js";
import { WEEKDAYS } from "../../lib/timetable/dates.js";
import { layoutLanes } from "../../lib/timetable/lanes.js";
import { BlockContent, blockAriaLabel, blockSurface, isClashing, planBlocks } from "./parts.jsx";

const PX_PER_MIN = 0.9;
// Below this height a block with a pill (clash / choose group) shows code + kind
// on one line and no room; above it the room line and the pill both fit.
const CUE_FULL_HEIGHT = 100;
const HEADER_H = 28;
const COL_PAD = 10;
const COL_MIN = 120;
// Fits the widest single-line pieces of a block: "Gruppe wählen" (98px) and
// "⚠ Clash"/"⚠ Konflikt", plus the block's own padding.
const LANE_MIN = 112;

export function WeekGrid({ view, onOpen }) {
  const blocks = planBlocks(view);
  const days = [1, 2, 3, 4, 5];
  if (blocks.some((b) => b.weekday === 6)) days.push(6);
  const laidOut = new Map(days.map((d) => [d, layoutLanes(blocks.filter((b) => b.weekday === d))]));
  const colMin = new Map(
    days.map((d) => {
      const lanes = Math.max(1, ...laidOut.get(d).map((b) => b.lanes));
      return [d, lanes > 1 ? Math.max(COL_MIN, lanes * LANE_MIN + 2 * COL_PAD) : COL_MIN];
    })
  );
  const gridMin = 44 + days.reduce((sum, d) => sum + colMin.get(d) + 8, 0);
  const earliest = blocks.length ? Math.min(...blocks.map((b) => b.startMin)) : 480;
  const latestEnd = blocks.length ? Math.max(...blocks.map((b) => b.endMin)) : 1200;
  const scaleStart = Math.min(480, Math.floor(earliest / 60) * 60);
  const scaleEnd = Math.max(1200, Math.ceil(latestEnd / 60) * 60);
  const bodyH = (scaleEnd - scaleStart) * PX_PER_MIN;
  const hours = [];
  for (let m = scaleStart; m <= scaleEnd; m += 60) hours.push(m);

  return (
    <div style={{ overflowX: "auto", fontFamily: bd }}>
      <div style={{ display: "flex", gap: 8, minWidth: gridMin }}>
        <div
          aria-hidden="true"
          style={{ width: 36, flexShrink: 0, position: "relative", marginTop: COL_PAD + HEADER_H }}
        >
          {hours.map((m) => (
            <span
              key={m}
              className="tum-num"
              style={{
                position: "absolute",
                top: (m - scaleStart) * PX_PER_MIN - 8,
                right: 0,
                fontSize: 12,
                color: P.text3,
              }}
            >
              {m / 60}
            </span>
          ))}
        </div>
        {days.map((d) => (
          <div
            key={d}
            data-day={d}
            style={{
              flex: `${colMin.get(d) / COL_MIN} 1 0`,
              minWidth: colMin.get(d),
              background: T.colBg,
              borderRadius: T.rCol,
              padding: COL_PAD,
            }}
          >
            <div style={{ height: HEADER_H, fontSize: 13, fontWeight: 700, color: P.ink }}>{t(WEEKDAYS[d])}</div>
            <div style={{ position: "relative", height: bodyH }}>
              {hours.map((m) => (
                <div
                  key={m}
                  aria-hidden="true"
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    top: (m - scaleStart) * PX_PER_MIN,
                    borderTop: `1px solid ${P.borderLt}`,
                  }}
                />
              ))}
              {laidOut.get(d).map((b) => {
                const clash = !b.pending && isClashing(view, b);
                const height = Math.max(28, (b.endMin - b.startMin) * PX_PER_MIN);
                // A pill needs room: a block with a cue drops the room line (and puts
                // code + kind on one line) until it is CUE_FULL_HEIGHT tall, because a
                // two-line room name pushed the pill out of a 90-min block (81px).
                const compact = height < 60 || ((clash || b.pending) && height < CUE_FULL_HEIGHT);
                return (
                  <button
                    key={`${b.pending ? "p" : "e"}${b.id}`}
                    type="button"
                    data-code={b.code}
                    aria-label={blockAriaLabel(b, clash)}
                    onClick={() => onOpen(b)}
                    style={{
                      ...blockSurface(b, clash),
                      position: "absolute",
                      top: (b.startMin - scaleStart) * PX_PER_MIN,
                      height,
                      left: `calc(${(b.lane / b.lanes) * 100}% + 1px)`,
                      width: `calc(${100 / b.lanes}% - 2px)`,
                      padding: "4px 6px",
                      overflow: "hidden",
                      boxSizing: "border-box",
                    }}
                  >
                    <BlockContent b={b} clash={clash} compact={compact} shortCue />
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
