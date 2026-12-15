// Report blocks fed by GET /api/admin/report (api/_lib/admin/report.js):
// activity by type, review turnaround and ID-account cohort codes. The server
// has already floored every group at 5 students; a null here is a withheld
// figure and prints as "<5". A whole block that is null failed to load.

import { eventLabel } from "../adminActivity/eventMeta.jsx";
import { Empty } from "./sections.jsx";

const UNAVAILABLE = "Not available in this report (error logged).";
const show = (n) => (n == null ? "<5" : n);
const fmtHours = (h) => (h == null ? "—" : h < 48 ? `${h} h` : `${Math.round(h / 24)} days`);

export function ActivityByType({ rows }) {
  if (rows == null) return <Empty>{UNAVAILABLE}</Empty>;
  if (!rows.length) return <Empty />;
  return (
    <>
      <table className="rp-table">
        <thead>
          <tr>
            <th>Activity</th>
            <th className="rp-num">Times</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.type}>
              <td>{eventLabel(r.type)}</td>
              <td className="rp-num">{r.actions}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="rp-note">
        Counts are actions, not people. Only activities used by at least 5 different people are listed.
      </p>
    </>
  );
}

export function ReviewTurnaround({ turnaround }) {
  if (turnaround == null) return <Empty>{UNAVAILABLE}</Empty>;
  // The review figures always cover the last 90 days (getReviewTurnaround),
  // whatever window the report was generated for, so the labels say so.
  const rows = [
    [
      "Average time to a decision, last 90 days",
      turnaround.studentsReviewed == null ? "<5" : fmtHours(turnaround.avgHours),
    ],
    ["Students whose plan was reviewed, last 90 days", show(turnaround.studentsReviewed)],
    ["Students waiting for a review", show(turnaround.pendingStudents)],
    ["Longest wait so far", turnaround.pendingStudents == null ? "<5" : fmtHours(turnaround.oldestPendingHours)],
  ];
  return (
    <>
      <table className="rp-table rp-kv">
        <tbody>
          {rows.map(([label, value]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td className="rp-num">{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="rp-note">
        Reviews always cover the last 90 days, whatever window this report uses. The waiting figures describe the queue
        today.
      </p>
    </>
  );
}

export function CohortCodes({ data, rangePhrase }) {
  if (data == null) return <Empty>{UNAVAILABLE}</Empty>;
  const { codes, total } = data;
  return (
    <>
      <table className="rp-table">
        <thead>
          <tr>
            <th>Cohort code</th>
            <th>Status</th>
            <th className="rp-num">Places</th>
            <th className="rp-num">Joined</th>
            <th className="rp-num">With a plan</th>
            <th className="rp-num">Active</th>
          </tr>
        </thead>
        <tbody>
          {codes.map((c) => (
            <tr key={`${c.label}|${c.startsOn}|${c.maxUses}`}>
              <td>
                {c.label}
                {c.startsOn && <span className="rp-note"> · starts {c.startsOn}</span>}
              </td>
              <td>{c.closed ? "Closed" : "Open"}</td>
              <td className="rp-num">{c.maxUses ?? "—"}</td>
              <td className="rp-num">{show(c.joined)}</td>
              <td className="rp-num">{show(c.withPlan)}</td>
              <td className="rp-num">{show(c.active)}</td>
            </tr>
          ))}
          {total && codes.length > 1 && (
            <tr>
              <th scope="row">All codes</th>
              <td />
              <td />
              <td className="rp-num">{show(total.joined)}</td>
              <td className="rp-num">{show(total.withPlan)}</td>
              <td className="rp-num">{show(total.active)}</td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="rp-note">
        Students who joined with each code. "Active" means at least one action in the planner, {rangePhrase}. A figure
        that is, or would reveal, a group of fewer than 5 students prints as "&lt;5".
      </p>
    </>
  );
}
