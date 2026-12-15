// The run panel under a connection row (docs/integrations/03-spec.md §I1.6):
// progress while the run is open (the hook keeps ticking it), counts per
// entity, errors, and the Changes table. Escape closes it.

import { useEffect } from "react";
import { Pill } from "../../components/AdminShell.jsx";
import { bd, P, T } from "../../lib/theme.js";
import ChangesTable from "./ChangesTable.jsx";
import { ENTITY_LABEL, OPEN_RUN, RUN_STATUS_LABEL, runStatusInk } from "./labels.js";

const GHOST_BTN = {
  fontSize: 13,
  fontWeight: 600,
  fontFamily: bd,
  minHeight: 44,
  padding: "0 16px",
  borderRadius: T.rBtn,
  border: `1px solid ${P.border}`,
  background: P.card,
  color: P.slate,
  cursor: "pointer",
};
const COUNT_COLS = [
  ["fetched", "Read"],
  ["created", "New"],
  ["updated", "Changed"],
  ["unchanged", "Same"],
  ["proposed", "Needs approval"],
  ["conflicts", "Admin edit kept"],
  ["retireCandidates", "Gone upstream"],
  ["errors", "Errors"],
];

function CountsTable({ counts }) {
  const entities = Object.entries(counts || {}).filter(([, c]) => c && typeof c === "object" && "fetched" in c);
  if (!entities.length) return null;
  return (
    <div style={{ overflowX: "auto", marginBottom: 16 }}>
      <table style={{ borderCollapse: "collapse", fontSize: 13, fontFamily: bd }}>
        <thead>
          <tr>
            <th style={{ textAlign: "left", padding: "6px 12px 6px 0", color: P.slate3 }}>Entity</th>
            {COUNT_COLS.map(([, label]) => (
              <th
                key={label}
                style={{ textAlign: "right", padding: "6px 0 6px 12px", color: P.slate3, whiteSpace: "nowrap" }}
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {entities.map(([entity, c]) => (
            <tr key={entity}>
              <td style={{ padding: "6px 12px 6px 0", color: P.slate }}>{ENTITY_LABEL[entity] || entity}</td>
              {COUNT_COLS.map(([key]) => (
                <td
                  key={key}
                  className="tum-num"
                  style={{ textAlign: "right", padding: "6px 0 6px 12px", color: P.slate }}
                >
                  {c[key] ?? 0}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ErrorsList({ errors }) {
  if (!errors?.length) return null;
  return (
    <ul
      style={{
        margin: "0 0 16px",
        padding: "10px 16px",
        background: P.redLt,
        borderRadius: T.rMd,
        fontSize: 12,
        color: P.redDk,
      }}
    >
      {errors.slice(0, 10).map((e, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two warnings can share a timestamp; the list never reorders
        <li key={`${i}|${e.at}|${e.code}|${e.externalId}`} style={{ listStyle: "none", padding: "2px 0" }}>
          {e.entity ? `${ENTITY_LABEL[e.entity] || e.entity} ${e.externalId || ""}: ` : ""}
          {e.message}
        </li>
      ))}
    </ul>
  );
}

function AcceptNotice({ result }) {
  if (!result) return null;
  const stale = result.stale?.length || 0;
  return (
    <div role="status" style={{ fontSize: 13, color: stale ? P.warn : P.green, margin: "12px 0", fontFamily: bd }}>
      {stale
        ? `${stale} changes were made since this preview. Run the dry run again.`
        : `Applied ${result.applied} ${result.applied === 1 ? "change" : "changes"}.`}
    </div>
  );
}

function PanelHeader({ run, busy, abort, close }) {
  const open = OPEN_RUN.has(run.status);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 16 }}>
      <h2 style={{ fontSize: 15, fontWeight: 700, color: P.ink, margin: 0, fontFamily: bd }}>
        {run.dryRun ? "Dry run" : "Run"} #{run.id}
      </h2>
      <Pill ink={runStatusInk(run.status)}>{RUN_STATUS_LABEL[run.status] || run.status}</Pill>
      {open && (
        <span style={{ fontSize: 13, color: P.slate2 }}>Working… this page keeps the run going while it is open.</span>
      )}
      <span style={{ flex: 1 }} />
      {open && (
        <button type="button" style={GHOST_BTN} onClick={abort} disabled={busy}>
          Stop
        </button>
      )}
      <button type="button" style={GHOST_BTN} onClick={close}>
        Close
      </button>
    </div>
  );
}

export default function RunPanel({ ctl, isMobile }) {
  const { run, busy, error, acceptResult, abort, accept, close } = ctl;
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);
  if (!run) return null;
  const surface = { background: P.card, borderRadius: T.rCard, boxShadow: T.shadowCard, margin: "12px 0 20px" };
  return (
    <section aria-label="Run details" style={{ ...surface, padding: isMobile ? 16 : 20 }}>
      <PanelHeader run={run} busy={busy} abort={abort} close={close} />
      {error && <p style={{ fontSize: 13, color: P.redDk }}>{error}</p>}
      {run.counts?.error && <p style={{ fontSize: 13, color: P.redDk }}>{run.counts.error}</p>}
      <CountsTable counts={run.counts} />
      <ErrorsList errors={run.errors} />
      <h3 style={{ fontSize: 14, fontWeight: 700, color: P.ink, margin: "0 0 8px", fontFamily: bd }}>Changes</h3>
      <AcceptNotice result={acceptResult} />
      <ChangesTable
        key={run.id}
        items={run.preview?.items}
        truncated={run.preview?.truncated}
        dryRun={run.dryRun}
        busy={busy || OPEN_RUN.has(run.status)}
        onApply={accept}
        isMobile={isMobile}
      />
    </section>
  );
}
