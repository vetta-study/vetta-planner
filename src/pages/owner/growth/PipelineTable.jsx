import { AdminTable, ErrorBanner, LoadingRows, TD_STYLE, TH_STYLE } from "../../../components/AdminShell.jsx";
import { Empty } from "../../../components/adminCharts.jsx";
import { formatRelativeTime } from "../../../lib/relativeTime.js";
import { P } from "../../../lib/theme.js";

const OWNER_TABLE_FRAME = { border: `1px solid ${P.borderMd}` };

import { dueUrgency, StageSelect } from "./fields.jsx";

function DueCell({ lead }) {
  const urgency = dueUrgency(lead);
  const text = lead.nextActionDue ? String(lead.nextActionDue).slice(0, 10) : "—";
  if (!urgency) return <td style={TD_STYLE}>{text}</td>;
  const isOverdue = urgency === "overdue";
  return (
    <td style={{ ...TD_STYLE, color: isOverdue ? P.red : P.warn, fontWeight: 600 }}>
      {text}{" "}
      <span
        style={{
          fontSize: 9,
          fontWeight: 700,
          padding: "1px 5px",
          borderRadius: 4,
          background: isOverdue ? P.redLt : P.warnLt,
          color: isOverdue ? P.red : P.warn,
          textTransform: "uppercase",
          letterSpacing: 0.4,
        }}
      >
        {isOverdue ? "Overdue" : "Today"}
      </span>
    </td>
  );
}

export default function PipelineTable({ leads, error, loading, onStageChange, onLogTouch, onEdit }) {
  if (error) return <ErrorBanner message={error.message} />;
  if (loading) {
    return (
      <AdminTable style={OWNER_TABLE_FRAME}>
        <thead>
          <tr>
            <th style={TH_STYLE}>Org</th>
          </tr>
        </thead>
        <LoadingRows cols={1} rows={3} />
      </AdminTable>
    );
  }
  if (!leads.length) return <Empty label="No leads yet — click Add lead above" />;
  return (
    <AdminTable style={OWNER_TABLE_FRAME}>
      <thead>
        <tr>
          <th style={TH_STYLE}>Org</th>
          <th style={TH_STYLE}>Contact</th>
          <th style={TH_STYLE}>Stage</th>
          <th style={TH_STYLE}>Next action</th>
          <th style={TH_STYLE}>Due</th>
          <th style={TH_STYLE}>Last touch</th>
          <th style={TH_STYLE} />
        </tr>
      </thead>
      <tbody>
        {leads.map((l) => (
          <tr key={l.id}>
            <td style={TD_STYLE}>{l.org}</td>
            <td style={TD_STYLE}>
              {l.contactName || "—"}
              {l.email ? <div style={{ fontSize: 11, color: P.slate3 }}>{l.email}</div> : null}
            </td>
            <td style={TD_STYLE}>
              <StageSelect value={l.stage} onChange={(stage) => onStageChange(l.id, stage)} />
            </td>
            <td style={TD_STYLE}>{l.nextAction || "—"}</td>
            <DueCell lead={l} />
            <td style={TD_STYLE}>{formatRelativeTime(l.lastTouchAt)}</td>
            <td style={TD_STYLE}>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  onClick={() => onLogTouch(l)}
                  style={{
                    fontSize: 11,
                    padding: "4px 8px",
                    borderRadius: 4,
                    border: `1px solid ${P.borderMd}`,
                    background: P.card,
                    color: P.slate2,
                    cursor: "pointer",
                  }}
                >
                  Log touch
                </button>
                <button
                  type="button"
                  onClick={() => onEdit(l)}
                  style={{
                    fontSize: 11,
                    padding: "4px 8px",
                    borderRadius: 4,
                    border: `1px solid ${P.borderMd}`,
                    background: P.card,
                    color: P.slate2,
                    cursor: "pointer",
                  }}
                >
                  Edit
                </button>
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </AdminTable>
  );
}
