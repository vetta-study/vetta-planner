// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Read-only mini week preview for the course editor — same lane layout and
// kind colours the student grid uses (spec §11), at 0.5px/minute.

import { P, T } from "../../lib/theme.js";
import { WEEKDAYS } from "../../lib/timetable/dates.js";
import { layoutLanes } from "../../lib/timetable/lanes.js";
import { parseHm } from "./timeInput.js";

const KIND_COLORS = {
  lecture: { bg: P.cyanLt, border: P.cyanBd },
  tutorial: { bg: P.greenLt, border: P.greenBd },
  lab: { bg: P.purpleLt2, border: P.purpleBd },
};

export default function CoursePreview({ sessions }) {
  const blocks = sessions
    .map((r) => ({ kind: r.kind, weekday: r.weekday, startMin: parseHm(r.startMin), endMin: parseHm(r.endMin) }))
    .filter((r) => r.startMin != null && r.endMin != null && r.startMin < r.endMin && r.weekday >= 1 && r.weekday <= 6);

  const hasSaturday = blocks.some((b) => b.weekday === 6);
  const dayCount = hasSaturday ? 6 : 5;
  const rangeStart = blocks.length ? Math.min(...blocks.map((b) => b.startMin)) : 8 * 60;
  const rangeEnd = blocks.length ? Math.max(...blocks.map((b) => b.endMin)) : 18 * 60;
  const height = Math.max(40, (rangeEnd - rangeStart) * 0.5);

  return (
    <div style={{ display: "flex", gap: 4, border: `1px solid ${P.borderMd}`, borderRadius: T.rMd, padding: 8 }}>
      {WEEKDAYS.slice(1, dayCount + 1).map((label, i) => {
        const day = i + 1;
        const laid = layoutLanes(blocks.filter((b) => b.weekday === day));
        return (
          <div key={label} style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 9, fontWeight: 700, color: P.slate3, textAlign: "center", marginBottom: 2 }}>
              {label}
            </div>
            <div style={{ position: "relative", height, background: P.bg, borderRadius: T.rSm }}>
              {laid.map((b, idx) => {
                const colors = KIND_COLORS[b.kind] || KIND_COLORS.lecture;
                return (
                  <div
                    // biome-ignore lint/suspicious/noArrayIndexKey: read-only preview blocks, recomputed every render
                    key={idx}
                    style={{
                      position: "absolute",
                      top: (b.startMin - rangeStart) * 0.5,
                      height: Math.max(2, (b.endMin - b.startMin) * 0.5),
                      left: `${(b.lane / b.lanes) * 100}%`,
                      width: `${(1 / b.lanes) * 100}%`,
                      background: colors.bg,
                      border: `1px solid ${colors.border}`,
                      borderRadius: T.rSm,
                      boxSizing: "border-box",
                    }}
                  />
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
