// The run's Changes table (docs/integrations/03-spec.md §I1.6): one row per
// changed or held-back field. Proposals and admin-edit conflicts carry a
// checkbox; "Apply selected" accepts exactly those. Course rows are shown but
// never selectable in I1 (course writes wait for the archive A3 writer).

import { useMemo, useState } from "react";
import { TD_STYLE, TH_STYLE } from "../../components/AdminShell.jsx";
import { bd, P, T } from "../../lib/theme.js";
import { ENTITY_LABEL, formatValue, outcomeLabel, POLICY_LABEL } from "./labels.js";

const HELD = new Set(["propose", "conflict"]);
const SR_ONLY = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
};
const rowKey = (r) => `${r.entity}|${r.externalId}|${r.field}`;

/** Preview items → flat rows. */
function changeRows(items) {
  const rows = [];
  for (const item of items || []) {
    for (const [field, f] of Object.entries(item.fields || {})) {
      const selectable = HELD.has(f.outcome) && item.entity !== "course";
      rows.push({
        ...f,
        entity: item.entity,
        externalId: item.externalId,
        field,
        action: item.action,
        local: f.local,
        ref: item.local,
        selectable,
      });
    }
  }
  return rows;
}

const FILLED_BTN = {
  fontSize: 13,
  fontWeight: 700,
  fontFamily: bd,
  minHeight: 44,
  padding: "0 18px",
  borderRadius: T.rBtn,
  border: "none",
  background: P.brandFill,
  color: "#fff",
  cursor: "pointer",
};

function itemLabel(r) {
  const what = ENTITY_LABEL[r.entity] || r.entity;
  return `${what} ${r.ref?.code || r.externalId}`;
}

function cellsOf(r, dryRun) {
  return [
    itemLabel(r),
    r.field === "*" ? "Whole row" : r.field,
    formatValue(r.field, r.local),
    formatValue(r.field, r.remote),
    POLICY_LABEL[r.policy] || r.policy,
    outcomeLabel(r.outcome, { dryRun, retire: r.action === "retire" }),
  ];
}

function SelectBox({ r, checked, onToggle }) {
  if (!r.selectable) return null;
  return (
    <input
      type="checkbox"
      checked={checked}
      onChange={onToggle}
      aria-label={`Select ${itemLabel(r)} ${r.field}`}
      style={{ width: 20, height: 20 }}
    />
  );
}

// Phone: one stacked card per change, the checkbox in a 44px target.
function ChangeCard({ r, dryRun, checked, onToggle }) {
  const c = cellsOf(r, dryRun);
  return (
    <li
      style={{
        listStyle: "none",
        padding: "12px 0",
        borderBottom: `1px solid ${P.borderLt}`,
        display: "flex",
        gap: 12,
      }}
    >
      <div style={{ minWidth: 44, minHeight: 44, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <SelectBox r={r} checked={checked} onToggle={onToggle} />
      </div>
      <div style={{ fontSize: 13, color: P.slate, lineHeight: 1.5 }}>
        <div style={{ fontWeight: 700 }}>
          {c[0]} · {c[1]}
        </div>
        <div>Ours: {c[2]}</div>
        <div>Theirs: {c[3]}</div>
        <div style={{ color: P.slate2 }}>
          {c[4]} · {c[5]}
        </div>
      </div>
    </li>
  );
}

function ChangeRow({ r, dryRun, checked, onToggle }) {
  return (
    <tr>
      <td style={{ ...TD_STYLE, width: 44 }}>
        <SelectBox r={r} checked={checked} onToggle={onToggle} />
      </td>
      {cellsOf(r, dryRun).map((c, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed column order
        <td key={i} style={{ ...TD_STYLE, color: i === 5 && r.outcome === "conflict" ? P.warn : TD_STYLE.color }}>
          {c}
        </td>
      ))}
    </tr>
  );
}

function Grid({ children, isMobile }) {
  if (isMobile) return <ul style={{ margin: 0, padding: 0 }}>{children}</ul>;
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th style={TH_STYLE}>
              <span style={SR_ONLY}>Select</span>
            </th>
            {["Item", "Field", "Ours", "Theirs", "Rule", "Action"].map((h) => (
              <th key={h} style={TH_STYLE}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export default function ChangesTable({ items, dryRun, truncated, busy, onApply, isMobile }) {
  const rows = useMemo(() => changeRows(items), [items]);
  const [selected, setSelected] = useState(() => new Set());
  const toggle = (key) =>
    setSelected((s) => {
      const next = new Set(s);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  if (!rows.length) return <p style={{ fontSize: 13, color: P.slate2, fontFamily: bd }}>No changes.</p>;
  const chosen = rows.filter((r) => selected.has(rowKey(r)));
  const apply = () => onApply(chosen.map((r) => ({ entity: r.entity, externalId: r.externalId, field: r.field })));
  const Row = isMobile ? ChangeCard : ChangeRow;
  return (
    <div>
      <Grid isMobile={isMobile}>
        {rows.map((r) => (
          <Row
            key={rowKey(r)}
            r={r}
            dryRun={dryRun}
            checked={selected.has(rowKey(r))}
            onToggle={() => toggle(rowKey(r))}
          />
        ))}
      </Grid>
      {truncated && <p style={{ fontSize: 12, color: P.slate2 }}>Showing the first 200 changes.</p>}
      {rows.some((r) => r.selectable) && (
        <div style={{ marginTop: 12 }}>
          <button
            type="button"
            style={{ ...FILLED_BTN, opacity: chosen.length && !busy ? 1 : 0.6 }}
            disabled={!chosen.length || busy}
            onClick={apply}
          >
            Apply selected
          </button>
        </div>
      )}
    </div>
  );
}
