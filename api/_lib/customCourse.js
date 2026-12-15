// Custom courses (displayType "custom") — a module from another Master's
// programme, typed by the student. It has no row in the tenant `courses`
// table, so unlike every other plan entry its name and EC arrive from the
// CLIENT. That makes this the one place in the app where the payload is the
// source of truth rather than something to look up, and therefore the one
// place that has to bound it.
//
// Shared by the save path (api/plans.js) and the AI path
// (api/_lib/hydratePlan.js) so a custom course is bounded identically
// wherever it enters the server. Before this module existed only the save
// path knew about custom courses, and the AI path rejected them as "unknown
// codes" — every student who added one got "Your course catalogue changed"
// on every AI call, with no way to clear it but deleting the course.

const MAX_CUSTOM_EC = 60; // one full ECTS year; mirrors CustomCourseDialog.jsx
const MAX_CUSTOM_SPAN = 12; // planStructure's customMax — no plan has more periods

/** Sanitize the custom-course fields off a payload entry.
 *
 * Returns null for anything that is not a well-formed custom course, which
 * the save path stores as four nulls — a malformed custom entry degrades to a
 * plain catalogue-code row rather than failing the whole save and wiping the
 * plan.
 *
 * `custom_ec` is the field that matters: it is summed into the EC total the
 * submission gate reads, so an unbounded value here would let a crafted
 * payload (or a fat-fingered "500") satisfy the degree requirements outright.
 * The dialog applies the same ceiling client-side; this copy is the
 * enforcement. */
export function sanitizeCustomFields(c) {
  if (c?.displayType !== "custom") return null;
  const name = String(c.customName || c.course?.name || "").trim();
  if (!name) return null;

  const ec = Number(c.customEc ?? c.course?.ec);
  if (!Number.isFinite(ec) || ec <= 0 || ec > MAX_CUSTOM_EC) return null;

  const rawSpan = Number(c.customSpan ?? c.course?.span ?? 1);
  const span = Number.isFinite(rawSpan) ? Math.min(Math.max(Math.trunc(rawSpan), 1), MAX_CUSTOM_SPAN) : 1;

  // http(s) only, and this is the enforcement rather than a second opinion:
  // SgBtn (src/components/cards/PlanCard.jsx) drops customLink straight into an
  // href, and React does NOT block a `javascript:` href. Every render site is
  // behind Clerk today — the student's own plan, or a coordinator's via
  // hydratePlanForAdvisor — so the blast radius of a stored `javascript:`/`data:`
  // URL is currently the author plus any admin who opens their plan, not the
  // public. That is a reason to keep the filter here rather than at the render
  // site's mercy: defence in depth — custom-course URLs are rendered by admin
  // and student views, so the filter stays server-side regardless of which
  // routes are public.
  const rawLink = String(c.customLink || c.course?.customLink || "").trim();
  const link = /^https?:\/\//i.test(rawLink) ? rawLink.slice(0, 500) : null;

  return { customName: name.slice(0, 128), customEc: ec, customLink: link, customSpan: span };
}

/** Build the catalogue-shaped course object a custom entry stands in for.
 *
 * Same shape enrichPlanCourses.js produces for a SAVED custom row, so the AI
 * sees one plan entry shape whether it came from the browser (Mode A) or the
 * database (Mode B). `quarters` is the single period the student placed it in:
 * a custom course is offered exactly where its owner says it is, so there is
 * no catalogue slot to check the placement against.
 *
 * Deliberately carries no tracks/profiles: isCompulsory() must never treat a
 * student-typed module as a degree requirement.
 */
export function customCourseFrom(code, custom, assignedQ) {
  return {
    code,
    name: custom.customName,
    ec: custom.customEc,
    quarters: [assignedQ],
    span: custom.customSpan,
    tracks: [],
    profiles: [],
    type: "custom",
    category: "custom",
    tags: ["custom"],
    prereqs: [],
    desc: null,
    customLink: custom.customLink,
  };
}
