// Shared derivation notes, primitives and generic table used across the
// Curriculum & capacity panels. Split out of AdminCurriculum.jsx (pure
// extraction — no behaviour change) per docs/plans/2026-09-24-code-cleanup-plan.md §3b.

import { AdminTable, TD_STYLE, TH_STYLE } from "../../components/AdminShell.jsx";
import { Section } from "../../components/adminCharts.jsx";
import { P, T } from "../../lib/theme.js";

export const GAP = 16;

// "Q1", "Semester 1": term labels come from the tenant's display config
// (payload.labels), never a hardcoded word.
export function termLabelFor(labels) {
  const names = labels?.termLabels;
  const word = labels?.termWord || "Term";
  return (n) => names?.[n - 1] || (word.length > 1 ? `${word} ${n}` : `${word}${n}`);
}

// ── Shared derivation notes ────────────────────────────────────────────────
// Two rules hold for almost every figure on this page, and an advisor who
// doesn't know them will misread half the panels. Stated once here, appended
// to the panels they actually govern rather than repeated verbatim.
export const ACTIVE_VARIANT_NOTE =
  "Counts the plan each student is actually working in: if they switched to their alternative Plan B, Plan B is what is counted, never both.";
export const K_ANON_NOTE =
  "Any group smaller than 5 students is dropped before it leaves the database, so a small cohort cannot be traced back to an individual. Rows you would expect to see may therefore be missing rather than zero.";
export const NO_DATE_CUTOFF_NOTE = "All plans, no date cut-off — this is the cohort as it stands right now.";
// ACC-06: every term axis on this page is the student's own plan position
// (1..n through THEIR degree), not a calendar term. The two coincide only for
// a single-intake cohort — a February starter's "1" is a different month from
// a September starter's. Labelled "programme term" everywhere a human reads it.
export const PROGRAMME_TERM_NOTE =
  '"Programme term" means the position in the student\'s own degree — their first, second, third term of study — not a calendar term. Students who started in different intakes are counted together by position, so this axis does not tell you which month a cohort sits in.';

// ── Horizontal meter ───────────────────────────────────────────────────────
// One row = one label, one bar, one figure. Used for every "share of cohort"
// and "share of catalogue" number on this page so they read as one scale.
export function Meter({ label, pct, right, sub, tone }) {
  const color = tone === "bad" ? P.redDk : tone === "warn" ? P.warn : tone === "good" ? P.green : P.brandFill;
  const bg = tone === "bad" ? P.redLt : tone === "warn" ? P.warnLt : tone === "good" ? P.greenLt : P.cyanLt;
  return (
    <div style={{ padding: "8px 0", borderBottom: `1px solid ${P.borderLt}` }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10 }}>
        <span style={{ fontSize: 12, color: P.ink, fontWeight: 500 }}>{label}</span>
        <span style={{ fontSize: 12, fontWeight: 700, color, whiteSpace: "nowrap" }}>{right}</span>
      </div>
      <div style={{ height: 6, background: bg, borderRadius: T.rPill, marginTop: 5, overflow: "hidden" }}>
        <div
          style={{
            width: `${Math.max(0, Math.min(100, pct ?? 0))}%`,
            height: "100%",
            background: color,
            borderRadius: T.rPill,
          }}
        />
      </div>
      {sub && <div style={{ fontSize: 11, color: P.slate2, marginTop: 4 }}>{sub}</div>}
    </div>
  );
}

export function StatTile({ label, value, sub, tone }) {
  const color = tone === "bad" ? P.redDk : tone === "warn" ? P.warn : P.ink;
  return (
    <div style={{ padding: "2px 0" }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: P.slate2 }}>{label}</div>
      <div
        style={{
          fontSize: 24,
          fontWeight: 700,
          color,
          marginTop: 4,
          letterSpacing: -0.5,
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {value ?? "—"}
      </div>
      {sub && <div style={{ fontSize: 12, color: P.slate3, marginTop: 2 }}>{sub}</div>}
    </div>
  );
}

export function PairTable({ title, subtitle, help, rows, colA, colB, valueLabel }) {
  if (!rows || rows.length === 0) return null;
  return (
    <Section title={title} subtitle={subtitle} help={help}>
      <AdminTable>
        <thead>
          <tr>
            {[colA, colB, valueLabel].map((h) => (
              <th key={h} style={TH_STYLE}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.a}-${r.b}`} style={{ borderBottom: `1px solid ${P.borderLt}` }}>
              <td style={{ ...TD_STYLE, paddingLeft: 14, fontFamily: "monospace", fontWeight: 600 }}>{r.a}</td>
              <td style={{ ...TD_STYLE, fontFamily: "monospace", fontWeight: 600 }}>{r.b}</td>
              <td style={{ ...TD_STYLE, fontWeight: 600, color: P.ink }}>{r.value}</td>
            </tr>
          ))}
        </tbody>
      </AdminTable>
    </Section>
  );
}
