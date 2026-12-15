// Shared chart primitives for the per-tenant Admin dashboard (Admin.jsx) and
// the owner-only Command Center (Owner.jsx). Extracted verbatim from
// Admin.jsx — two additive, backward-compatible generalizations for Owner's
// needs: Sparkline's `days` window (default 14, unchanged for Admin) and
// BarChart's `formatValue` value-column formatter (default identity,
// unchanged for Admin) — Owner needs a 60-day window and "$0.04"/"12,480"
// value formatting that won't fit the hardcoded 28px column as raw numbers.
import { useId, useState } from "react";
import { P, T } from "../lib/theme.js";

// ── "?" explainer ─────────────────────────────────────────────────────────
// An advisor reading these panels cannot see which table, filter or time
// window produced a number — and a metric they can't interpret is a metric
// they can't act on. Every statistic therefore carries its own derivation
// behind a "?", collapsed by default so the dashboard stays scannable.
// Round ghost button, brand fill while open (Cool mist).
function HelpButton({ open, onToggle, controls, title }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={controls}
      aria-label={`How "${title}" is calculated`}
      title={`How "${title}" is calculated`}
      style={{
        flexShrink: 0,
        width: 17,
        height: 17,
        lineHeight: "15px",
        padding: 0,
        fontSize: 11,
        fontWeight: 700,
        fontFamily: "inherit",
        color: open ? P.card : P.slate2,
        background: open ? P.brandFill : "transparent",
        border: `1px solid ${open ? P.brandFill : P.border}`,
        borderRadius: T.rPill,
        cursor: "pointer",
      }}
    >
      ?
    </button>
  );
}

function HelpBody({ id, text }) {
  return (
    <div
      id={id}
      style={{
        padding: "12px 0",
        borderTop: `1px solid ${P.borderLt}`,
        fontSize: 12,
        lineHeight: 1.55,
        color: P.slate2,
        // Longer derivations are written as blank-line-separated paragraphs;
        // without this they collapse into one wall of text.
        whiteSpace: "pre-line",
      }}
    >
      {text}
    </div>
  );
}

// ── KPI card ──────────────────────────────────────────────────────────────
export function KPICard({ label, value, sub, help }) {
  const [open, setOpen] = useState(false);
  const helpId = useId();
  return (
    <div
      style={{
        background: P.card,
        borderRadius: T.rCard,
        boxShadow: T.shadowCard,
        padding: "16px 18px",
      }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", gap: 6, marginBottom: 5 }}>
        <div
          style={{
            flex: 1,
            fontSize: 13,
            fontWeight: 600,
            color: P.slate2,
          }}
        >
          {label}
        </div>
        {help && <HelpButton open={open} onToggle={() => setOpen(!open)} controls={helpId} title={label} />}
      </div>
      <div
        style={{
          fontSize: 28,
          fontWeight: 700,
          color: P.ink,
          letterSpacing: -0.5,
          lineHeight: 1.1,
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {value ?? "—"}
      </div>
      {sub && <div style={{ fontSize: 12, color: P.slate3, marginTop: 5 }}>{sub}</div>}
      {help && open && (
        <div
          id={helpId}
          style={{
            fontSize: 12,
            lineHeight: 1.5,
            color: P.slate2,
            marginTop: 10,
            paddingTop: 10,
            borderTop: `1px solid ${P.borderLt}`,
            whiteSpace: "pre-line",
          }}
        >
          {help}
        </div>
      )}
    </div>
  );
}

// ── Section wrapper ────────────────────────────────────────────────────────
export function Section({ title, subtitle, help, children }) {
  const [open, setOpen] = useState(false);
  const helpId = useId();
  return (
    <div style={{ background: P.card, borderRadius: T.rCard, boxShadow: T.shadowCard, padding: 20 }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 8, marginBottom: 14 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 18, fontWeight: 700, color: P.ink, letterSpacing: -0.2 }}>{title}</div>
          {subtitle && <div style={{ fontSize: 13, color: P.slate3, marginTop: 3 }}>{subtitle}</div>}
        </div>
        {help && <HelpButton open={open} onToggle={() => setOpen(!open)} controls={helpId} title={title} />}
      </div>
      {help && open && (
        <div style={{ marginBottom: 14 }}>
          <HelpBody id={helpId} text={help} />
        </div>
      )}
      <div>{children}</div>
    </div>
  );
}

// ── Empty / no-data ────────────────────────────────────────────────────────
export function Empty({ label = "No data yet" }) {
  return <div style={{ color: P.slate3, fontSize: 12, fontStyle: "italic" }}>{label}</div>;
}

// ── Incident severity/status badges + pill, shared by Admin health and Owner
// (extracted verbatim from AdminHealth.jsx — Owner.jsx had a drifted local
// copy with its own radius; the pill radius token is the canonical value here) ──────────────────────────────────────────────────
export const SEVERITY_META = {
  low: { bg: P.borderLt, color: P.slate2 },
  medium: { bg: P.amberLt, color: P.warn },
  high: { bg: P.warnLt, color: P.warn },
  critical: { bg: P.redLt, color: P.red },
};

export const STATUS_META = {
  open: { bg: P.redLt, color: P.red },
  diagnosing: { bg: P.amberLt, color: P.warn },
  healing: { bg: P.amberLt, color: P.warn },
  monitoring: { bg: P.cyanLt, color: P.cyanDk },
  resolved: { bg: P.greenLt, color: P.green },
  escalated: { bg: P.redLt, color: P.red },
};

export function Pill({ label, meta }) {
  const m = meta || { bg: P.borderLt, color: P.slate2 };
  return (
    <span
      style={{
        fontSize: 11,
        fontWeight: 600,
        padding: "2px 8px",
        borderRadius: T.rPill,
        background: m.bg,
        color: m.color,
        whiteSpace: "nowrap",
      }}
    >
      {label}
    </span>
  );
}

// ── Horizontal bar chart ───────────────────────────────────────────────────
export function BarChart({ rows, keyProp, valueProp, formatValue = (v) => v }) {
  if (!rows?.length) return <Empty />;
  const peak = Math.max(...rows.map((r) => Number(r[valueProp]))) || 1;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
      {rows.map((r, i) => (
        <div key={r[keyProp] ?? i} style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div
            style={{
              width: 120,
              fontSize: 12,
              color: P.slate,
              flexShrink: 0,
              textOverflow: "ellipsis",
              overflow: "hidden",
              whiteSpace: "nowrap",
            }}
            title={String(r[keyProp])}
          >
            {r[keyProp]}
          </div>
          <div
            style={{
              flex: 1,
              background: P.borderLt,
              borderRadius: T.rPill,
              height: 8,
              position: "relative",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                position: "absolute",
                inset: "0 auto 0 0",
                width: `${Math.round((Number(r[valueProp]) / peak) * 100)}%`,
                background: P.brandFill,
                borderRadius: T.rPill,
              }}
            />
          </div>
          <div
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: P.ink,
              minWidth: 28,
              textAlign: "right",
              flexShrink: 0,
            }}
          >
            {formatValue(r[valueProp])}
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Sparkline — N-day activity series (default 14, matching Admin's original) ──
export function Sparkline({ rows, days: dayCount = 14 }) {
  if (!rows?.length) return <Empty />;
  const days = [];
  const today = new Date();
  for (let i = dayCount - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const found = rows.find((r) => String(r.day).slice(0, 10) === key);
    days.push({ label: key.slice(5), count: found ? Number(found.count) : 0 });
  }
  const max = Math.max(...days.map((d) => d.count), 1);
  const W = 420,
    H = 140,
    PAD = 8;
  const step = (W - PAD * 2) / (days.length - 1);
  const pts = days.map((d, i) => `${PAD + i * step},${H - PAD - (d.count / max) * (H - PAD * 2)}`);
  const line = `M ${pts[0]} ${pts
    .slice(1)
    .map((p) => `L ${p}`)
    .join(" ")}`;

  return (
    <div>
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} aria-hidden="true" style={{ display: "block" }}>
        <path d={line} fill="none" stroke={P.cyan} strokeWidth="1.8" strokeLinejoin="round" />
        {days.map(
          (d, i) =>
            d.count > 0 && (
              <circle
                key={d.label}
                cx={PAD + i * step}
                cy={H - PAD - (d.count / max) * (H - PAD * 2)}
                r="2.5"
                fill={P.cyan}
                stroke={P.card}
                strokeWidth="1.5"
              />
            )
        )}
      </svg>
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 4 }}>
        <span style={{ fontSize: 10, color: P.slate3 }}>{days[0]?.label}</span>
        <span style={{ fontSize: 10, color: P.slate3 }}>{days[days.length - 1]?.label}</span>
      </div>
    </div>
  );
}
