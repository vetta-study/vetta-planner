// Labels and value formatting for the Integrations admin page
// (docs/integrations/03-spec.md §I1.6). Pure, no React.

import { P } from "../../lib/theme.js";

export const STATUS_LABEL = {
  off: "Off",
  dry_run: "Dry run only",
  active: "Active",
  paused: "Paused",
  error: "Error",
};

// Semantic inks only (DESIGN.md: no new colour).
export const statusInk = (status) =>
  ({ off: P.slate2, dry_run: P.link, active: P.green, paused: P.warn, error: P.red })[status] || P.slate2;

export const RUN_STATUS_LABEL = {
  queued: "Queued",
  running: "Running",
  paused: "Paused",
  succeeded: "Finished",
  failed: "Failed",
  aborted: "Stopped",
};
export const runStatusInk = (s) =>
  ({ succeeded: P.green, failed: P.red, aborted: P.slate2, paused: P.warn })[s] || P.link;
export const OPEN_RUN = new Set(["queued", "running", "paused"]);

export const POLICY_LABEL = {
  fill: "Fill empty",
  overwrite: "Update",
  propose: "Needs approval",
  never: "Never",
  delete: "Delete",
};

export const ENTITY_LABEL = { course: "Course", session: "Session", exam: "Exam", room: "Room" };

/** What happened (applying run) or would happen (dry run) to one field. */
export function outcomeLabel(outcome, { dryRun, retire }) {
  if (outcome === "conflict") return "Admin edit kept";
  if (outcome === "propose") return retire ? "Delete needs approval" : "Needs approval";
  if (retire) return dryRun ? "Would be deleted" : "Deleted";
  return dryRun ? "Would change" : "Changed";
}

/** Why a run button is disabled, or null when it may be pressed. */
export function runBlocker(connection, { applying }) {
  if (!connection.serverSafe) return "Runs from the command line only";
  if (connection.requiresSecret && !connection.hasSecret) return "Waiting for credentials";
  if (connection.status === "off") return STATUS_LABEL.off;
  if (connection.status === "paused" || connection.status === "error") return STATUS_LABEL[connection.status];
  if (applying && connection.status === "dry_run") return STATUS_LABEL.dry_run;
  return null;
}

const DAYS = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const TIME_FIELDS = new Set(["startMin", "endMin"]);

function rowSummary(v) {
  if (v.weekday)
    return `${DAYS[v.weekday] || v.weekday} ${hhmm(v.startMin)}–${hhmm(v.endMin)}${v.room ? ` · ${v.room}` : ""}`;
  if (v.date) return `${v.date} ${hhmm(v.startMin)}–${hhmm(v.endMin)}${v.room ? ` · ${v.room}` : ""}`;
  return JSON.stringify(v);
}

/** A preview value for display. */
export function formatValue(field, v) {
  if (v === null || v === undefined || v === "") return "—";
  if (TIME_FIELDS.has(field) && Number.isInteger(v)) return hhmm(v);
  if (field === "weekday" && Number.isInteger(v)) return DAYS[v] || String(v);
  if (field === "weeks" && Array.isArray(v)) return `Weeks ${v.join(", ")}`;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "object") return rowSummary(v);
  return String(v);
}

/** "3 min ago" / "in 2 h" / "—". */
export function relativeTime(iso, now = Date.now()) {
  if (!iso) return "—";
  const diff = Math.round((new Date(iso).getTime() - now) / 60000);
  const abs = Math.abs(diff);
  const text =
    abs < 1
      ? "now"
      : abs < 60
        ? `${abs} min`
        : abs < 48 * 60
          ? `${Math.round(abs / 60)} h`
          : `${Math.round(abs / 1440)} d`;
  if (text === "now") return "just now";
  return diff < 0 ? `${text} ago` : `in ${text}`;
}

/** Who started a run, without exposing a user id. */
export const actorLabel = (actor) =>
  actor === "cron" ? "Schedule" : actor === "cli" || String(actor || "").startsWith("cli:") ? "Command line" : "Admin";

/** One line of totals across entities: "2 new · 1 changed · 3 need approval". */
export function countsLine(counts) {
  const t = { created: 0, updated: 0, proposed: 0, conflicts: 0, retireCandidates: 0 };
  for (const c of Object.values(counts || {})) {
    if (!c || typeof c !== "object") continue;
    for (const k of Object.keys(t)) t[k] += Number(c[k]) || 0;
  }
  const parts = [];
  if (t.created) parts.push(`${t.created} new`);
  if (t.updated) parts.push(`${t.updated} changed`);
  if (t.proposed) parts.push(`${t.proposed} need approval`);
  if (t.retireCandidates) parts.push(`${t.retireCandidates} gone upstream`);
  if (t.conflicts) parts.push(`${t.conflicts} admin edits kept`);
  return parts.length ? parts.join(" · ") : "No changes";
}
