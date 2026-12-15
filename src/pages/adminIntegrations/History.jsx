// Last 20 runs of one connection (docs/integrations/03-spec.md §I1.6):
// time, who, dry/applying, result, counts. A row opens that run's panel.

import { useAdminFetch } from "../../hooks/useAdminFetch.js";
import { bd, P, T } from "../../lib/theme.js";
import { actorLabel, countsLine, RUN_STATUS_LABEL, relativeTime } from "./labels.js";

export default function History({ slug, connection, getToken, onOpenRun, reloadKey }) {
  const { data, loading, error } = useAdminFetch(
    `/api/admin/integrations-runs?tenant=${slug}&connection=${encodeURIComponent(connection.slug)}&limit=20`,
    { getToken },
    [reloadKey]
  );
  const runs = data?.runs || [];
  return (
    <section aria-label={`History of ${connection.label}`} style={{ marginTop: 24 }}>
      <h2 style={{ fontSize: 15, fontWeight: 700, color: P.ink, margin: "0 0 8px", fontFamily: bd }}>
        History · {connection.label}
      </h2>
      {loading && <p style={{ fontSize: 13, color: P.slate3 }}>Loading…</p>}
      {error && <p style={{ fontSize: 13, color: P.redDk }}>{error}</p>}
      {!loading && !error && !runs.length && <p style={{ fontSize: 13, color: P.slate2 }}>No runs yet.</p>}
      <ul style={{ margin: 0, padding: 0 }}>
        {runs.map((r) => (
          <li key={r.id} style={{ listStyle: "none", borderBottom: `1px solid ${P.borderLt}` }}>
            <button
              type="button"
              onClick={() => onOpenRun(r.id)}
              style={{
                width: "100%",
                minHeight: 44,
                textAlign: "left",
                background: "transparent",
                border: "none",
                borderRadius: T.rMd,
                padding: "8px 4px",
                fontSize: 13,
                fontFamily: bd,
                color: P.slate,
                cursor: "pointer",
              }}
            >
              {relativeTime(r.startedAt)} · {actorLabel(r.actor)} · {r.dryRun ? "Dry run" : "Applying"} ·{" "}
              {RUN_STATUS_LABEL[r.status] || r.status} — {countsLine(r.counts)}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
