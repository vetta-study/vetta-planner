// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// One row per weekly session. Start/end are kept as raw "HH:MM" text so a
// half-typed value never gets silently coerced — parseHm(text) is re-derived
// wherever a number is needed (validation, preview, save).

import { Fragment, useState } from "react";
import { AdminTable, TD_STYLE, TH_STYLE } from "../../components/AdminShell.jsx";
import { bd, P, T } from "../../lib/theme.js";
import { KINDS } from "../../lib/timetable/attended.js";
import { WEEKDAYS } from "../../lib/timetable/dates.js";
import { CELL_INPUT, GHOST_ADD_BTN, timeInputStyle } from "./courseRowHelpers.js";
import WeeksPicker from "./WeeksPicker.jsx";

function weeksSummary(weeks) {
  return weeks == null ? "All" : `Weeks ${weeks.join(",")}`;
}

export default function CourseSessionsTable({ term, rows, onChange, onAdd }) {
  const [expandedKey, setExpandedKey] = useState(null);

  const update = (key, patch) => onChange(rows.map((r) => (r._key === key ? { ...r, ...patch } : r)));
  const remove = (key) => {
    onChange(rows.filter((r) => r._key !== key));
    if (expandedKey === key) setExpandedKey(null);
  };

  return (
    <div>
      <AdminTable style={{ marginBottom: 8 }}>
        <thead>
          <tr>
            {["Kind", "Group", "Day", "Start", "End", "Weeks", "Room", "Note", ""].map((h) => (
              <th key={h} style={TH_STYLE}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <Fragment key={row._key}>
              <tr>
                <td style={TD_STYLE}>
                  <select
                    value={row.kind}
                    onChange={(e) => update(row._key, { kind: e.target.value })}
                    style={{ ...CELL_INPUT, minWidth: 96 }}
                  >
                    {KINDS.map((k) => (
                      <option key={k} value={k}>
                        {k[0].toUpperCase() + k.slice(1)}
                      </option>
                    ))}
                  </select>
                </td>
                <td style={TD_STYLE}>
                  <input
                    value={row.groupLabel || ""}
                    onChange={(e) => update(row._key, { groupLabel: e.target.value })}
                    placeholder="all"
                    style={CELL_INPUT}
                  />
                </td>
                <td style={TD_STYLE}>
                  <select
                    value={row.weekday}
                    onChange={(e) => update(row._key, { weekday: Number(e.target.value) })}
                    style={{ ...CELL_INPUT, minWidth: 64 }}
                  >
                    {WEEKDAYS.slice(1).map((d, i) => (
                      <option key={d} value={i + 1}>
                        {d}
                      </option>
                    ))}
                  </select>
                </td>
                <td style={TD_STYLE}>
                  <input
                    value={row.startMin}
                    onChange={(e) => update(row._key, { startMin: e.target.value })}
                    placeholder="09:00"
                    style={{ ...timeInputStyle(row.startMin), width: 64 }}
                  />
                </td>
                <td style={TD_STYLE}>
                  <input
                    value={row.endMin}
                    onChange={(e) => update(row._key, { endMin: e.target.value })}
                    placeholder="10:30"
                    style={{ ...timeInputStyle(row.endMin), width: 64 }}
                  />
                </td>
                <td style={TD_STYLE}>
                  <button
                    type="button"
                    onClick={() => setExpandedKey(expandedKey === row._key ? null : row._key)}
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      fontFamily: bd,
                      padding: "4px 8px",
                      borderRadius: T.rSm,
                      border: `1px solid ${P.border}`,
                      background: P.card,
                      color: P.slate,
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {weeksSummary(row.weeks)}
                  </button>
                </td>
                <td style={TD_STYLE}>
                  <input
                    value={row.room || ""}
                    onChange={(e) => update(row._key, { room: e.target.value })}
                    style={{ ...CELL_INPUT, width: 90 }}
                  />
                </td>
                <td style={TD_STYLE}>
                  <input
                    value={row.note || ""}
                    onChange={(e) => update(row._key, { note: e.target.value })}
                    style={{ ...CELL_INPUT, width: 100 }}
                  />
                </td>
                <td style={{ ...TD_STYLE, textAlign: "right" }}>
                  <button
                    type="button"
                    aria-label="Remove session"
                    onClick={() => remove(row._key)}
                    style={{
                      border: "none",
                      background: "transparent",
                      color: P.slate3,
                      cursor: "pointer",
                      fontSize: 13,
                    }}
                  >
                    ✕
                  </button>
                </td>
              </tr>
              {expandedKey === row._key && (
                <tr>
                  <td colSpan={9} style={{ ...TD_STYLE, background: P.bg }}>
                    <WeeksPicker term={term} value={row.weeks} onChange={(weeks) => update(row._key, { weeks })} />
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </AdminTable>
      <button type="button" onClick={onAdd} style={GHOST_ADD_BTN}>
        + Session
      </button>
    </div>
  );
}
