// Phone layout (<640px): one day at a time. A scrollable row of day chips,
// then that day's blocks in time order as full-width buttons, with the same
// content and cues as the week grid.

import { useState } from "react";
import { t } from "../../lib/i18n.js";
import { bd, P } from "../../lib/theme.js";
import { fmtMin, isoWeekday, todayIso, WEEKDAYS } from "../../lib/timetable/dates.js";
import { BlockContent, blockAriaLabel, blockSurface, chipStyle, isClashing, planBlocks } from "./parts.jsx";

export function DayList({ view, onOpen }) {
  const blocks = planBlocks(view);
  const days = [1, 2, 3, 4, 5, 6].filter((d) => blocks.some((b) => b.weekday === d));
  const today = isoWeekday(todayIso());
  const [picked, setPicked] = useState(null);
  const day = days.includes(picked) ? picked : days.includes(today) ? today : days[0];
  if (!days.length) return null;
  const list = blocks.filter((b) => b.weekday === day).sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);

  return (
    <div style={{ fontFamily: bd }}>
      <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 4 }}>
        {days.map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={d === day}
            onClick={() => setPicked(d)}
            style={chipStyle(d === day)}
          >
            {t(WEEKDAYS[d])}
          </button>
        ))}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
        {list.map((b) => {
          const clash = !b.pending && isClashing(view, b);
          return (
            <button
              key={`${b.pending ? "p" : "e"}${b.id}`}
              type="button"
              data-code={b.code}
              aria-label={blockAriaLabel(b, clash)}
              onClick={() => onOpen(b)}
              style={{ ...blockSurface(b, clash), width: "100%", minHeight: 44, padding: "10px 12px" }}
            >
              <span className="tum-num" style={{ fontSize: 12, fontWeight: 600, color: P.text2 }}>
                {fmtMin(b.startMin)}–{fmtMin(b.endMin)}
              </span>
              <BlockContent b={b} clash={clash} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
