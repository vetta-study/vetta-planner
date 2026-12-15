// Shared building blocks for the owner Growth section forms/tables
// (src/pages/owner/growth/*). Split out of the former ownerGrowth.jsx.

import { bd, P } from "../../../lib/theme.js";

export const STAGES = ["prospect", "contacted", "demo", "pilot", "negotiation", "won", "lost"];
const CLOSED_STAGES = new Set(["won", "lost"]);
export const SOURCES = ["manual", "inbound", "agent"];

export const INPUT_STYLE = {
  width: "100%",
  boxSizing: "border-box",
  fontSize: 13,
  padding: "7px 10px",
  borderRadius: 5,
  border: `1px solid ${P.borderMd}`,
  background: P.card,
  color: P.ink,
  fontFamily: bd,
};

const LABEL_STYLE = { fontSize: 11, fontWeight: 600, color: P.slate2, display: "block", marginBottom: 4 };

// `children` is a render-prop so the id only needs to be threaded once (into
// the control), keeping call sites terse while still giving biome's static
// a11y check a real htmlFor/id pair to see.
export function Field({ id, label, children }) {
  return (
    <div>
      <label htmlFor={id} style={LABEL_STYLE}>
        {label}
      </label>
      {children(id)}
    </div>
  );
}

function todayUtc() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

function endOfTodayUtc() {
  const d = new Date();
  d.setUTCHours(23, 59, 59, 999);
  return d;
}

// Due-cell urgency: skips won/lost (a dead deal's stale date isn't "overdue").
export function dueUrgency(lead) {
  if (!lead.nextActionDue || CLOSED_STAGES.has(lead.stage)) return null;
  const due = new Date(lead.nextActionDue);
  if (due < todayUtc()) return "overdue";
  if (due <= endOfTodayUtc()) return "today";
  return null;
}

export function StageSelect({ value, onChange }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      style={{
        fontSize: 12,
        padding: "3px 6px",
        borderRadius: 4,
        border: `1px solid ${P.borderMd}`,
        background: P.card,
        color: P.ink,
      }}
    >
      {STAGES.map((s) => (
        <option key={s} value={s}>
          {s}
        </option>
      ))}
    </select>
  );
}
