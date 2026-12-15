import { useState } from "react";
import { ErrorBanner } from "../../../components/AdminShell.jsx";
import { Empty } from "../../../components/adminCharts.jsx";
import { P } from "../../../lib/theme.js";

const SCOUT_STATUS_LABEL = {
  spotted: "Spotted",
  researched: "Researched",
  approved: "Approved",
  dismissed: "Dismissed",
};

// Global Prospect Scout — on-demand, two-stage pipeline (api/_lib/
// prospectScoutTools.js). This table IS the "spotted log": the dedupe
// guarantee lives in the DB (unique org+track index), this just renders it.
// reportMd/contact fields render as PLAIN TEXT ONLY — never
// dangerouslySetInnerHTML, mirroring the existing prospect-draft caution in
// ApprovalInbox above, since every field here was written by an agent from
// untrusted web content.
function ScoutRow({ scout, onDecide, deciding }) {
  const [expanded, setExpanded] = useState(false);
  const canDecide = scout.status === "researched";
  return (
    <div style={{ border: `1px solid ${P.borderMd}`, borderRadius: 7, padding: "12px 14px", background: P.card }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
        <div>
          <div style={{ fontWeight: 600, fontSize: 13 }}>
            {scout.org} · {scout.track}
          </div>
          <div style={{ fontSize: 11, color: P.slate3, marginTop: 2 }}>
            {[scout.institutionType, scout.country, scout.region].filter(Boolean).join(" · ") || "—"}
            {scout.confidence ? ` · ${scout.confidence} confidence` : ""}
          </div>
        </div>
        <span
          style={{
            fontSize: 10,
            fontWeight: 700,
            padding: "2px 7px",
            borderRadius: 4,
            background: P.borderLt || P.card,
            color: P.slate2,
            textTransform: "uppercase",
            letterSpacing: 0.4,
            whiteSpace: "nowrap",
          }}
        >
          {SCOUT_STATUS_LABEL[scout.status] || scout.status}
        </span>
      </div>

      <div style={{ fontSize: 12, color: P.slate2, marginTop: 8, whiteSpace: "pre-wrap" }}>
        {scout.electiveRationale}
      </div>

      {scout.status === "researched" && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{
            fontSize: 11,
            padding: "4px 8px",
            marginTop: 8,
            borderRadius: 4,
            border: `1px solid ${P.borderMd}`,
            background: "transparent",
            color: P.slate2,
            cursor: "pointer",
          }}
        >
          {expanded ? "Hide report" : "Show report + draft"}
        </button>
      )}

      {expanded && scout.status === "researched" && (
        <div style={{ marginTop: 10, borderTop: `1px solid ${P.borderMd}`, paddingTop: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: P.slate3, marginBottom: 4 }}>REPORT</div>
          <div style={{ fontSize: 12, color: P.slate2, whiteSpace: "pre-wrap", marginBottom: 10 }}>
            {scout.reportMd}
          </div>

          <div style={{ fontSize: 11, fontWeight: 600, color: P.slate3, marginBottom: 4 }}>CONTACT</div>
          <div style={{ fontSize: 12, color: P.slate2, marginBottom: 10 }}>
            {scout.contactName || "(no named contact found — generic mailbox)"}
            {scout.contactRole ? ` — ${scout.contactRole}` : ""}
            {scout.contactEmail ? ` — ${scout.contactEmail}` : ""}
            {scout.contactSourceUrl && (
              <div style={{ fontSize: 11, color: P.slate3, marginTop: 2 }}>Source: {scout.contactSourceUrl}</div>
            )}
          </div>

          <div style={{ fontSize: 11, fontWeight: 600, color: P.slate3, marginBottom: 4 }}>DRAFT EMAIL</div>
          {scout.emailDraftSubject && (
            <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 4 }}>{scout.emailDraftSubject}</div>
          )}
          <div style={{ fontSize: 12, color: P.slate2, whiteSpace: "pre-wrap", marginBottom: 10 }}>
            {scout.emailDraftBody}
          </div>

          {Array.isArray(scout.electiveEvidenceUrls) && scout.electiveEvidenceUrls.length > 0 && (
            <div style={{ fontSize: 11, color: P.slate3 }}>
              Sources (untrusted, not links): {scout.electiveEvidenceUrls.join(" · ")}
            </div>
          )}
        </div>
      )}

      {canDecide && (
        <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
          <button
            type="button"
            disabled={deciding}
            onClick={() => onDecide(scout.id, "approve")}
            style={{
              fontSize: 12,
              padding: "5px 10px",
              borderRadius: 5,
              border: "none",
              background: P.green,
              color: "#fff",
              cursor: deciding ? "not-allowed" : "pointer",
              fontWeight: 600,
              opacity: deciding ? 0.6 : 1,
            }}
          >
            Approve
          </button>
          <button
            type="button"
            disabled={deciding}
            onClick={() => onDecide(scout.id, "dismiss")}
            style={{
              fontSize: 12,
              padding: "5px 10px",
              borderRadius: 5,
              border: `1px solid ${P.borderMd}`,
              background: "transparent",
              color: P.slate2,
              cursor: deciding ? "not-allowed" : "pointer",
            }}
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}

export default function ProspectScouts({
  scouts,
  error,
  loading,
  onScoutScan,
  onScoutResearch,
  onDecide,
  scanning,
  researching,
  researchNote,
  deciding,
}) {
  return (
    <div>
      <div style={{ display: "flex", gap: 8, marginBottom: 6, alignItems: "center" }}>
        <button
          type="button"
          disabled={scanning}
          onClick={onScoutScan}
          style={{
            fontSize: 12,
            padding: "6px 12px",
            borderRadius: 5,
            border: "none",
            background: P.navy,
            color: "#fff",
            fontWeight: 600,
            cursor: scanning ? "not-allowed" : "pointer",
            opacity: scanning ? 0.6 : 1,
          }}
        >
          {scanning ? "Scanning…" : "Run Scout"}
        </button>
        <button
          type="button"
          disabled={researching}
          onClick={onScoutResearch}
          style={{
            fontSize: 12,
            padding: "6px 12px",
            borderRadius: 5,
            border: `1px solid ${P.borderMd}`,
            background: P.card,
            color: P.slate2,
            fontWeight: 600,
            cursor: researching ? "not-allowed" : "pointer",
            opacity: researching ? 0.6 : 1,
          }}
        >
          {researching ? "Researching…" : "Research spotted"}
        </button>
      </div>
      {researchNote && <div style={{ fontSize: 11, color: P.slate3, marginBottom: 8 }}>{researchNote}</div>}
      {error ? (
        <ErrorBanner message={error.message} />
      ) : loading ? (
        <Empty label="Loading…" />
      ) : !scouts.length ? (
        <Empty label="No spotted tracks yet — click Run Scout above" />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {scouts.map((s) => (
            <ScoutRow key={s.id} scout={s} onDecide={onDecide} deciding={deciding} />
          ))}
        </div>
      )}
    </div>
  );
}
