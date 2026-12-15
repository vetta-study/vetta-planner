// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

import { AdminTable, TD_STYLE, TH_STYLE } from "../../components/AdminShell.jsx";
import { P } from "../../lib/theme.js";
import { CELL_INPUT, GHOST_ADD_BTN, timeInputStyle } from "./courseRowHelpers.js";

export default function CourseExamsTable({ rows, onChange, onAdd }) {
  const update = (key, patch) => onChange(rows.map((r) => (r._key === key ? { ...r, ...patch } : r)));
  const remove = (key) => onChange(rows.filter((r) => r._key !== key));

  return (
    <div>
      <AdminTable style={{ marginBottom: 8 }}>
        <thead>
          <tr>
            {["Date", "Start", "End", "Room", "Label", ""].map((h) => (
              <th key={h} style={TH_STYLE}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row._key}>
              <td style={TD_STYLE}>
                <input
                  type="date"
                  value={row.date || ""}
                  onChange={(e) => update(row._key, { date: e.target.value })}
                  style={CELL_INPUT}
                />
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
                  placeholder="11:00"
                  style={{ ...timeInputStyle(row.endMin), width: 64 }}
                />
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
                  value={row.label || ""}
                  onChange={(e) => update(row._key, { label: e.target.value })}
                  style={{ ...CELL_INPUT, width: 120 }}
                />
              </td>
              <td style={{ ...TD_STYLE, textAlign: "right" }}>
                <button
                  type="button"
                  aria-label="Remove exam"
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
          ))}
        </tbody>
      </AdminTable>
      <button type="button" onClick={onAdd} style={GHOST_ADD_BTN}>
        + Exam
      </button>
    </div>
  );
}
