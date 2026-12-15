import { ErrorBanner } from "../../../components/AdminShell.jsx";
import { Empty } from "../../../components/adminCharts.jsx";
import { P } from "../../../lib/theme.js";

const TIER_LABEL = {
  A: "A · owns curriculum",
  B: "B · runs it daily",
  C: "C · institutional",
  D: "D · governance",
};

// Stage 3 — the named humans behind a spotted track (prospect_people, written
// by scripts/people-write.mjs from the prospect-people agent). Every field here
// came from an agent reading untrusted web pages, so it renders as PLAIN TEXT
// and source URLs are shown as text, never as clickable links — same caution as
// ScoutRow and ApprovalInbox above.
function PersonRow({ person, onDecide, deciding }) {
  const canDecide = person.status === "found";
  return (
    <div style={{ border: `1px solid ${P.borderMd}`, borderRadius: 7, padding: "12px 14px", background: P.card }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
        <div>
          <div style={{ fontWeight: 600, fontSize: 13 }}>{person.fullName}</div>
          <div style={{ fontSize: 11, color: P.slate3, marginTop: 2 }}>
            {person.roleTitle}
            {person.roleCanonical && person.roleCanonical !== person.roleTitle ? ` (${person.roleCanonical})` : ""}
          </div>
          <div style={{ fontSize: 11, color: P.slate3, marginTop: 2 }}>
            {[person.orgName, person.department, person.orgCountry].filter(Boolean).join(" · ")}
          </div>
        </div>
        <span style={{ fontSize: 11, fontWeight: 600, color: P.slate, whiteSpace: "nowrap" }}>
          {TIER_LABEL[person.roleTier] || person.roleTier}
        </span>
      </div>

      <div style={{ fontSize: 12, color: P.slate2, marginTop: 8 }}>
        {person.email ? `${person.email} (${person.emailSource || "unsourced"})` : "No published email"}
        {person.confidence != null && ` · ${Number(person.confidence).toFixed(2)} confidence`}
      </div>
      {person.evidence && (
        <div style={{ fontSize: 12, color: P.slate2, whiteSpace: "pre-wrap", marginTop: 6 }}>“{person.evidence}”</div>
      )}
      <div style={{ fontSize: 11, color: P.slate3, marginTop: 6 }}>
        Source (untrusted, not a link): {person.sourceUrl}
      </div>
      {person.linkedinUrl && (
        <div style={{ fontSize: 11, color: P.slate3, marginTop: 2 }}>
          LinkedIn (from search index): {person.linkedinUrl}
        </div>
      )}

      {canDecide ? (
        <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
          <button
            type="button"
            disabled={deciding}
            onClick={() => onDecide(person.id, "approve")}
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
            onClick={() => onDecide(person.id, "reject")}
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
            Reject
          </button>
        </div>
      ) : (
        <div style={{ fontSize: 11, color: P.slate3, marginTop: 10 }}>{person.status}</div>
      )}
    </div>
  );
}

export default function ProspectPeople({ people, error, loading, onDecide, deciding }) {
  if (error) return <ErrorBanner message={error.message} />;
  if (loading) return <Empty label="Loading…" />;
  if (!people.length) {
    return (
      <Empty label="Nobody found yet — run the prospect-people agent, then: node scripts/people-write.mjs <file> --live" />
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {people.map((p) => (
        <PersonRow key={p.id} person={p} onDecide={onDecide} deciding={deciding} />
      ))}
    </div>
  );
}
