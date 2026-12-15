import { ErrorBanner } from "../../../components/AdminShell.jsx";
import { Empty } from "../../../components/adminCharts.jsx";
import { formatRelativeTime } from "../../../lib/relativeTime.js";
import { P } from "../../../lib/theme.js";

// A datetime-local input speaks LOCAL wall-clock time, both when it renders and
// when it is parsed. Formatting the stored instant with toISOString() would show
// a Dutch owner 09:00 for a 11:00 CEST schedule, and re-saving would shift it by
// the UTC offset every time.
function toLocalInputValue(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Approved LinkedIn drafts and their publishing state. Scheduling is set here;
// publishing happens ONLY in scripts/social.mjs on the owner's machine — this
// app has no LinkedIn credential and no publish path, deliberately.
export default function ScheduledPosts({ drafts, error, loading, onSchedule, saving, onMarkPublished, marking }) {
  if (error) return <ErrorBanner message={error.message} />;
  if (loading) return <Empty label="Loading…" />;
  const posts = drafts.filter((d) => d.kind === "linkedin" && d.status === "approved");
  if (!posts.length) return <Empty label="No approved LinkedIn posts — approve one in the inbox above" />;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {posts.map((d) => (
        <div
          key={d.id}
          style={{ border: `1px solid ${P.borderMd}`, borderRadius: 7, padding: "12px 14px", background: P.card }}
        >
          {d.subject && <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>{d.subject}</div>}
          <div style={{ fontSize: 13, color: P.slate2, whiteSpace: "pre-wrap", marginBottom: 10 }}>{d.body}</div>
          {d.publishedAt ? (
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ fontSize: 11, color: P.slate3 }}>
                Published {formatRelativeTime(d.publishedAt)}
                {d.externalId ? ` · ${d.externalId}` : ""}
              </span>
              <button
                type="button"
                disabled={marking}
                onClick={() => onMarkPublished(d.id, false)}
                style={{
                  fontSize: 11,
                  padding: "3px 8px",
                  borderRadius: 5,
                  border: `1px solid ${P.borderMd}`,
                  background: "transparent",
                  color: P.slate3,
                  cursor: marking ? "default" : "pointer",
                }}
              >
                Undo
              </button>
            </div>
          ) : (
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <label style={{ fontSize: 11, color: P.slate3 }} htmlFor={`sched-${d.id}`}>
                Post at
              </label>
              <input
                id={`sched-${d.id}`}
                type="datetime-local"
                defaultValue={toLocalInputValue(d.scheduledFor)}
                disabled={saving}
                // onBlur, NOT onChange: a datetime-local emits a change event per
                // edited segment, so onChange would POST a half-typed date several
                // times and refetch the whole panel after each one. One completed
                // edit, one write.
                onBlur={(e) => {
                  const next = e.target.value ? new Date(e.target.value).toISOString() : null;
                  const current = d.scheduledFor ? new Date(d.scheduledFor).toISOString() : null;
                  if (next !== current) onSchedule(d.id, next);
                }}
                style={{
                  fontSize: 12,
                  padding: "4px 8px",
                  borderRadius: 5,
                  border: `1px solid ${P.borderMd}`,
                  background: P.card,
                  color: P.slate2,
                }}
              />
              <span style={{ fontSize: 11, color: P.slate3 }}>
                leave empty to go out on the next run · then <code>node scripts/social.mjs post --live</code> locally
              </span>
              {/* The publisher can only post as the member — a Company Page post
                  needs the Community Management API, which requires a registered
                  company. So the composer is the only route to the page, and
                  published_at then has to be recorded by hand. */}
              {d.composeUrl && (
                <a
                  href={d.composeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    fontSize: 11,
                    padding: "3px 8px",
                    borderRadius: 5,
                    border: `1px solid ${P.borderMd}`,
                    color: P.slate2,
                    textDecoration: "none",
                  }}
                >
                  Open in composer
                </a>
              )}
              <button
                type="button"
                disabled={marking}
                onClick={() => {
                  // Confirmed because the post leaves the queue on success, and
                  // the only way back is the Undo above.
                  if (window.confirm("Mark this post as published? It leaves the queue.")) {
                    onMarkPublished(d.id, true);
                  }
                }}
                style={{
                  fontSize: 11,
                  padding: "3px 8px",
                  borderRadius: 5,
                  border: `1px solid ${P.borderMd}`,
                  background: "transparent",
                  color: P.slate2,
                  cursor: marking ? "default" : "pointer",
                }}
              >
                Mark as published
              </button>
            </div>
          )}
          {d.publishError && (
            <div style={{ fontSize: 11, color: P.red, marginTop: 6 }}>Last publish failed: {d.publishError}</div>
          )}
        </div>
      ))}
    </div>
  );
}
