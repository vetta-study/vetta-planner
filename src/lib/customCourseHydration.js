// A custom course (a module from another Master's programme, typed by the
// student) has no catalogue row, so the sign-in hydration in App.jsx cannot
// look it up in the catalogue map the way it does for every other saved
// course. Before this helper existed that lookup miss returned null, the entry
// was dropped, and the first debounced save then deleted it on the server too:
// a plan built on a laptop lost every custom course the moment it was opened
// on a phone (docs/qa/2026-10-22-student-friction-audit.md, finding 1).
//
// The server enriches a saved custom row from its own columns
// (api/_lib/enrichPlanCourses.js), so `row` already carries name/ec/span/link.
// This rebuilds the exact shape CustomCourseDialog.jsx hands to onAddCustom,
// so everything downstream (EC totals, the workload strip, the submission
// gate, the next save's customFields) treats it like a course added today.

export function customEntryFromServerRow(row) {
  if (!row?.customName || !row.courseCode) return null;
  var assignedQ = Number(row.assignedQ);
  if (!Number.isFinite(assignedQ)) return null;
  var ec = Number(row.customEc ?? row.ec);
  var span = Number(row.customSpan ?? row.span ?? 1);
  var link = String(row.customLink || "").trim();
  return {
    course: {
      code: row.courseCode,
      name: row.customName,
      ec: Number.isFinite(ec) && ec > 0 ? ec : 0,
      quarters: [assignedQ],
      span: Number.isFinite(span) && span >= 1 ? Math.trunc(span) : 1,
      tracks: [],
      type: "custom",
      category: "custom",
      tags: ["custom"],
      id: null,
      customLink: /^https?:\/\//i.test(link) ? link : "",
      prereqs: [],
      desc: "",
    },
    assignedQ: assignedQ,
    displayType: "custom",
    compulsory: false,
  };
}
