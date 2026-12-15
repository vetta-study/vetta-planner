import { AdminTable, ErrorBanner, LoadingRows, TH_STYLE } from "../../../components/AdminShell.jsx";
import { Empty } from "../../../components/adminCharts.jsx";
import { formatRelativeTime } from "../../../lib/relativeTime.js";
import { P } from "../../../lib/theme.js";

const OWNER_TABLE_FRAME = { border: `1px solid ${P.borderMd}` };

export default function ApprovalInbox({ drafts, error, loading, onDecide }) {
  if (error) return <ErrorBanner message={error.message} />;
  if (loading) {
    return (
      <AdminTable style={OWNER_TABLE_FRAME}>
        <thead>
          <tr>
            <th style={TH_STYLE}>Kind</th>
          </tr>
        </thead>
        <LoadingRows cols={1} rows={2} />
      </AdminTable>
    );
  }
  const proposed = drafts.filter((d) => d.status === "proposed");
  if (!proposed.length) return <Empty label="No proposed drafts — nothing pending approval" />;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {proposed.map((d) => (
        <div
          key={d.id}
          style={{ border: `1px solid ${P.borderMd}`, borderRadius: 7, padding: "12px 14px", background: P.card }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 6 }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: P.slate, textTransform: "uppercase" }}>{d.kind}</span>
            <span style={{ fontSize: 11, color: P.slate3 }}>{formatRelativeTime(d.createdAt)}</span>
          </div>
          {d.kind === "prospect" ? (
            <div style={{ marginBottom: 10 }}>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>
                {d.meta?.org}{" "}
                {d.meta?.confidence && (
                  <span style={{ fontWeight: 400, color: P.slate3 }}>({d.meta.confidence} confidence)</span>
                )}
              </div>
              {d.meta?.role && <div style={{ fontSize: 12, color: P.slate3, marginBottom: 4 }}>{d.meta.role}</div>}
              <div style={{ fontSize: 13, color: P.slate2, whiteSpace: "pre-wrap", marginBottom: 6 }}>
                {d.meta?.rationale || d.body}
              </div>
              {Array.isArray(d.meta?.sourceUrls) && d.meta.sourceUrls.length > 0 && (
                <div style={{ fontSize: 11, color: P.slate3 }}>
                  Sources (untrusted, not links): {d.meta.sourceUrls.join(" · ")}
                </div>
              )}
            </div>
          ) : (
            <>
              {d.subject && <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>{d.subject}</div>}
              <div style={{ fontSize: 13, color: P.slate2, whiteSpace: "pre-wrap", marginBottom: 10 }}>{d.body}</div>
            </>
          )}
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              onClick={() => onDecide(d.id, "approve")}
              style={{
                fontSize: 12,
                padding: "5px 10px",
                borderRadius: 5,
                border: "none",
                background: P.green,
                color: "#fff",
                cursor: "pointer",
                fontWeight: 600,
              }}
            >
              Approve
            </button>
            <button
              type="button"
              onClick={() => onDecide(d.id, "dismiss")}
              style={{
                fontSize: 12,
                padding: "5px 10px",
                borderRadius: 5,
                border: `1px solid ${P.borderMd}`,
                background: "transparent",
                color: P.slate2,
                cursor: "pointer",
              }}
            >
              Dismiss
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
