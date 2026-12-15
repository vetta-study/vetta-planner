// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Week-selector for one session row: pick "All" or a specific set of lecture
// weeks. `value` follows the same null-means-all convention as the
// `sessions.weeks` column (src/lib/timetable/rows.js normalizeSession).

import { bd, P, T } from "../../lib/theme.js";
import { addDays } from "../../lib/timetable/dates.js";
import { inHoliday, lectureWeeks } from "../../lib/timetable/weeks.js";

const SHORTCUT_STYLE = {
  fontSize: 11,
  fontWeight: 600,
  fontFamily: bd,
  padding: "4px 10px",
  borderRadius: T.rSm,
  border: `1px solid ${P.border}`,
  background: P.card,
  color: P.slate,
  cursor: "pointer",
};

function fullWeekIndexes(term) {
  return lectureWeeks(term).map((w) => w.index);
}

// A week is fully inside a holiday when every day Monday..Saturday it covers
// falls in a holiday range — Sunday is deliberately excluded, lectures never
// run on Sunday, so a Sunday-only gap should not mark the whole week.
function isHolidayWeek(term, monday) {
  for (let i = 0; i < 6; i++) {
    if (!inHoliday(term, addDays(monday, i))) return false;
  }
  return true;
}

function toggleWeek(index, term, value, onChange) {
  const total = fullWeekIndexes(term);
  const current = value == null ? total : value;
  const checked = current.includes(index);
  let next;
  if (checked) {
    next = current.filter((w) => w !== index);
    if (next.length === 0) return; // unticking the last box is a no-op
  } else {
    next = [...current, index].sort((a, b) => a - b);
  }
  onChange(next.length === total.length ? null : next);
}

export default function WeeksPicker({ term, value, onChange }) {
  const weeks = lectureWeeks(term);
  const total = weeks.map((w) => w.index);
  const checkedSet = value == null ? new Set(total) : new Set(value);

  return (
    <div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
        <button type="button" style={SHORTCUT_STYLE} onClick={() => onChange(null)}>
          All
        </button>
        <button
          type="button"
          style={SHORTCUT_STYLE}
          onClick={() => onChange(weeks.filter((w) => w.index % 2 === 1).map((w) => w.index))}
        >
          Every other (from week 1)
        </button>
        <button
          type="button"
          style={SHORTCUT_STYLE}
          onClick={() => onChange(weeks.filter((w) => w.index % 2 === 0).map((w) => w.index))}
        >
          Every other (from week 2)
        </button>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 12px" }}>
        {weeks.map((w) => {
          const holiday = isHolidayWeek(term, w.monday);
          const dateLabel = new Date(`${w.monday}T00:00:00Z`).toLocaleDateString("en-GB", {
            day: "numeric",
            month: "short",
            timeZone: "UTC",
          });
          return (
            <label
              key={w.index}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                fontSize: 12,
                fontFamily: bd,
                color: holiday ? P.slate3 : P.slate,
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={checkedSet.has(w.index)}
                onChange={() => toggleWeek(w.index, term, value, onChange)}
              />
              <span style={{ textDecoration: holiday ? "line-through" : "none" }}>
                Week {w.index} · {dateLabel}
                {holiday ? " (holiday)" : ""}
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}
