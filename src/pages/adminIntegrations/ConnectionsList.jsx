// Connections table (docs/integrations/03-spec.md §I1.6): Name · Source ·
// Status · Last run · Next run · actions. Per row one ghost "Dry run" and one
// filled "Run now", each disabled with its reason. Stacked cards on a phone.

import { AdminTable, Pill, TableHead, TD_STYLE } from "../../components/AdminShell.jsx";
import { bd, P, T } from "../../lib/theme.js";
import { DISABLED, FILLED, GHOST } from "./buttons.js";
import { RUN_STATUS_LABEL, relativeTime, runBlocker, STATUS_LABEL, statusInk } from "./labels.js";

const SOURCE = {
  fixture: "Test fixture",
  campusonline: "TUMonline",
  navigatum: "NavigaTUM",
  "timetable-feed": "Timetable feed",
};

function RunButtons({ c, busy, onStart }) {
  const dryBlock = runBlocker(c, { applying: false });
  const runBlock = runBlocker(c, { applying: true });
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      <button
        type="button"
        style={{ ...GHOST, ...(dryBlock || busy ? DISABLED : {}) }}
        disabled={!!dryBlock || busy}
        title={dryBlock || undefined}
        onClick={() => onStart(c.slug, true)}
      >
        Dry run
      </button>
      <button
        type="button"
        style={{ ...FILLED, ...(runBlock || busy ? DISABLED : {}) }}
        disabled={!!runBlock || busy}
        title={runBlock || undefined}
        onClick={() => onStart(c.slug, false)}
      >
        Run now
      </button>
      {(runBlock || dryBlock) && <span style={{ fontSize: 12, color: P.slate2 }}>{dryBlock || runBlock}</span>}
    </div>
  );
}

function LastRun({ c, onOpenRun }) {
  if (!c.lastRun) return <span style={{ color: P.slate3 }}>—</span>;
  return (
    <button
      type="button"
      onClick={() => onOpenRun(c.slug, c.lastRun.id)}
      style={{ ...GHOST, minHeight: 36, padding: "0 10px", fontWeight: 500 }}
    >
      {relativeTime(c.lastRun.startedAt)} · {RUN_STATUS_LABEL[c.lastRun.status] || c.lastRun.status}
      {c.lastRun.dryRun ? " (dry)" : ""}
    </button>
  );
}

function StatusSelect({ c, onStatus, busy }) {
  return (
    <select
      aria-label={`Status of ${c.label}`}
      value={c.status === "error" ? "" : c.status}
      disabled={busy}
      onChange={(e) => onStatus(c.slug, e.target.value)}
      style={{
        fontSize: 13,
        fontFamily: bd,
        minHeight: 44,
        borderRadius: T.rBtn,
        border: `1px solid ${P.border}`,
        background: P.card,
        color: P.ink,
        padding: "0 10px",
      }}
    >
      {c.status === "error" && <option value="">{STATUS_LABEL.error}</option>}
      {["off", "dry_run", "active", "paused"].map((s) => (
        <option key={s} value={s}>
          {STATUS_LABEL[s]}
        </option>
      ))}
    </select>
  );
}

function Card({ c, ...props }) {
  return (
    <li
      style={{
        listStyle: "none",
        background: P.card,
        borderRadius: T.rCard,
        boxShadow: T.shadowCard,
        padding: 16,
        marginBottom: 12,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
        <strong style={{ fontSize: 15, color: P.ink }}>{c.label}</strong>
        <Pill ink={statusInk(c.status)}>{STATUS_LABEL[c.status] || c.status}</Pill>
      </div>
      <div style={{ fontSize: 13, color: P.slate2, marginBottom: 8 }}>
        {SOURCE[c.provider] || c.provider} · Next run {relativeTime(c.nextRunAt)}
      </div>
      <div style={{ marginBottom: 8 }}>
        <LastRun c={c} onOpenRun={props.onOpenRun} />
      </div>
      <div style={{ display: "grid", gap: 8 }}>
        <StatusSelect c={c} onStatus={props.onStatus} busy={props.busy} />
        <RunButtons c={c} busy={props.busy} onStart={props.onStart} />
      </div>
    </li>
  );
}

export default function ConnectionsList({ connections, isMobile, ...props }) {
  if (isMobile) {
    return (
      <ul style={{ margin: 0, padding: 0 }}>
        {connections.map((c) => (
          <Card key={c.slug} c={c} {...props} />
        ))}
      </ul>
    );
  }
  return (
    <AdminTable>
      <TableHead cols={["Name", "Source", "Status", "Last run", "Next run", ""]} />
      <tbody>
        {connections.map((c) => (
          <tr key={c.slug}>
            <td style={{ ...TD_STYLE, fontWeight: 600, color: P.ink }}>{c.label}</td>
            <td style={TD_STYLE}>{SOURCE[c.provider] || c.provider}</td>
            <td style={TD_STYLE}>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <Pill ink={statusInk(c.status)}>{STATUS_LABEL[c.status] || c.status}</Pill>
                <StatusSelect c={c} onStatus={props.onStatus} busy={props.busy} />
              </div>
            </td>
            <td style={TD_STYLE}>
              <LastRun c={c} onOpenRun={props.onOpenRun} />
            </td>
            <td style={TD_STYLE}>{relativeTime(c.nextRunAt)}</td>
            <td style={TD_STYLE}>
              <RunButtons c={c} busy={props.busy} onStart={props.onStart} />
            </td>
          </tr>
        ))}
      </tbody>
    </AdminTable>
  );
}
