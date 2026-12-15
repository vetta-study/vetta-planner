// Students → Cohort table: one row per student account (GET /api/admin/students).
// Status is written out in words; the tint behind it is only a second cue.
// At phone width AdminTable scrolls sideways inside its card, never the page.

import { Link } from "react-router-dom";
import { AdminTable, TD_STYLE, TH_STYLE } from "../../components/AdminShell.jsx";
import { P, T } from "../../lib/theme.js";
import { lastActiveLabel, studentStatus } from "./filters.js";

const TONE = {
  ok: { bg: P.greenLt, color: P.green },
  warn: { bg: P.amberLt, color: P.warn },
  neutral: { bg: P.sand, color: P.slate2 },
};

function creditsText(totalEc, ecMin, ecMax) {
  if (totalEc == null) return "—";
  if (ecMin != null && ecMax != null) return `${totalEc} of ${ecMin}–${ecMax}`;
  if (ecMin != null) return `${totalEc} of ${ecMin}+`;
  return String(totalEc);
}

function StatusLabel({ student }) {
  const { label, tone } = studentStatus(student);
  const s = TONE[tone];
  return (
    <span
      style={{
        fontSize: 12,
        fontWeight: 600,
        padding: "2px 8px",
        borderRadius: T.rPill,
        background: s.bg,
        color: s.color,
        whiteSpace: "nowrap",
      }}
    >
      {label}
    </span>
  );
}

const LINK_STYLE = {
  fontSize: 12,
  fontWeight: 600,
  padding: "4px 10px",
  borderRadius: T.rBtn,
  border: `1px solid ${P.borderMd}`,
  background: P.card,
  color: P.slate,
  textDecoration: "none",
  whiteSpace: "nowrap",
  display: "inline-block",
};

export function RosterTable({ students, slug, trackLabel, ecMin, ecMax, now = new Date() }) {
  return (
    <AdminTable>
      <thead>
        <tr>
          {["Student", trackLabel, "Credits (EC)", "Status", "Last active"].map((h) => (
            <th key={h} style={TH_STYLE}>
              {h}
            </th>
          ))}
          <th style={TH_STYLE} />
        </tr>
      </thead>
      <tbody>
        {students.map((s) => (
          <tr key={s.userId}>
            <td style={{ ...TD_STYLE, minWidth: 160 }}>
              <div style={{ color: P.ink, fontWeight: 500 }}>{s.name || s.email || "—"}</div>
              {s.email && s.name && <div style={{ fontSize: 11, color: P.slate3 }}>{s.email}</div>}
            </td>
            <td style={{ ...TD_STYLE, fontFamily: "monospace", fontSize: 12 }}>{s.trackCode || "—"}</td>
            <td style={{ ...TD_STYLE, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
              {creditsText(s.totalEc, ecMin, ecMax)}
            </td>
            <td style={TD_STYLE}>
              <StatusLabel student={s} />
            </td>
            <td style={{ ...TD_STYLE, whiteSpace: "nowrap", color: s.inactive ? P.warn : P.slate2 }}>
              {lastActiveLabel(s.lastActiveAt, now)}
            </td>
            <td style={{ ...TD_STYLE, textAlign: "right" }}>
              {s.submission && (
                // Same URL shape as the review queue: the detail page loads the
                // plan from ?submission=, so the submitted plan is shown even
                // when the student has since started another one.
                <Link
                  to={`/admin/${slug}/students/review/${s.planId ?? s.submission.id}?submission=${s.submission.id}`}
                  style={LINK_STYLE}
                >
                  Review
                </Link>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </AdminTable>
  );
}
