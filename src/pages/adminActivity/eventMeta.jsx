// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Event type labels + badge for the activity log (AdminActivity.jsx). Lives
// here, not in the AdminShell layout.

import { Pill } from "../../components/AdminShell.jsx";
import { P } from "../../lib/theme.js";

// Getter so the inks are read at render time: P is mutated by the mist palette
// and tenant branding after this module loads.
const eventMeta = () => ({
  plan_created: { ink: P.green, label: "Plan created" },
  plan_updated: { ink: P.link, label: "Plan updated" },
  ai_call: { ink: P.cyanDk, label: "AI call" },
  share_link_opened: { ink: P.purple, label: "Link opened" },
  courses_imported: { ink: P.warn, label: "Courses imported" },
  course_deleted: { ink: P.red, label: "Course deleted" },
  user_role_changed: { ink: P.link, label: "Role changed" },
  plan_validation: { ink: P.warn, label: "Plan checked" },
  admin_logged_in: { ink: P.slate2, label: "Admin signed in" },
  ai_accepted: { ink: P.cyanDk, label: "AI suggestion accepted" },
  ai_block_collapsed: { ink: P.slate2, label: "AI panel closed" },
  ai_block_expanded: { ink: P.slate2, label: "AI panel opened" },
  ai_cache_hit: { ink: P.cyanDk, label: "AI answer reused" },
  ai_completed: { ink: P.cyanDk, label: "AI finished" },
  ai_degraded_served: { ink: P.warn, label: "AI fallback used" },
  ai_estimate: { ink: P.cyanDk, label: "AI estimate" },
  ai_fix_conflicts_run: { ink: P.cyanDk, label: "AI conflict fix" },
  ai_interest_search: { ink: P.cyanDk, label: "AI interest search" },
  ai_retry: { ink: P.warn, label: "AI retry" },
  auth_relink: { ink: P.link, label: "Account relinked" },
  auth_sign_up: { ink: P.green, label: "Sign-up" },
  browse_course_inspected: { ink: P.slate2, label: "Course viewed" },
  browse_filtered: { ink: P.slate2, label: "Courses filtered" },
  browse_opened: { ink: P.slate2, label: "Course browser opened" },
  browse_searched: { ink: P.slate2, label: "Courses searched" },
  category_low: { ink: P.warn, label: "Category below minimum" },
  client_crash: { ink: P.red, label: "App crash" },
  client_meltdown: { ink: P.red, label: "App error loop" },
  column_high: { ink: P.warn, label: "Column over capacity" },
  coordinator_cohort_access: { ink: P.purple, label: "Coordinator opened cohort" },
  coordinator_token_rotated: { ink: P.purple, label: "Coordinator link renewed" },
  coordinator_viewed: { ink: P.purple, label: "Coordinator viewed" },
  course_added: { ink: P.green, label: "Course added to plan" },
  course_moved: { ink: P.link, label: "Course moved" },
  course_suggestion: { ink: P.cyanDk, label: "Course suggested" },
  course_updated: { ink: P.link, label: "Course edited" },
  custom_ambition_added: { ink: P.link, label: "Own goal added" },
  friction_encountered: { ink: P.warn, label: "Student hit a snag" },
  growth_lead_inbound: { ink: P.slate2, label: "Inbound enquiry" },
  incident_error: { ink: P.red, label: "Server error" },
  notify_failed: { ink: P.red, label: "Email failed" },
  notify_skipped: { ink: P.slate2, label: "Email skipped" },
  page_view: { ink: P.slate2, label: "Page viewed" },
  plan_b_compared: { ink: P.link, label: "Plans compared" },
  plan_exported_pdf: { ink: P.green, label: "Plan exported (PDF)" },
  plan_reviewed: { ink: P.green, label: "Plan reviewed" },
  plan_submitted: { ink: P.green, label: "Plan submitted" },
  planner_opened: { ink: P.slate2, label: "Planner opened" },
  pseudonymous_join: { ink: P.green, label: "Joined with a code" },
  pseudonymous_signin: { ink: P.link, label: "Signed in with a code" },
  quality_ai_error: { ink: P.red, label: "AI quality error" },
  quality_api_error: { ink: P.red, label: "API quality error" },
  rate_limited: { ink: P.warn, label: "Rate limited" },
  session_ended: { ink: P.slate2, label: "Session ended" },
  session_started: { ink: P.slate2, label: "Session started" },
  student_nudged: { ink: P.purple, label: "Student nudged" },
  total_ec_low: { ink: P.warn, label: "Total EC below minimum" },
  user_deleted: { ink: P.red, label: "User removed" },
  user_intake_changed: { ink: P.link, label: "Intake changed" },
  validate_plan: { ink: P.warn, label: "Plan checked" },
  verify_plan: { ink: P.warn, label: "Plan checked" },
  growth_nudge_digest: { ink: P.slate2, label: "Nudge digest sent" },
  theme_ipd: { ink: P.slate2, label: "Theme chosen" },
});

// Never show a raw snake_case id: unknown types fall back to sentence case.
const humanizeEvent = (t) => {
  const w = String(t).replace(/_/g, " ").trim();
  return w.charAt(0).toUpperCase() + w.slice(1);
};

export const eventLabel = (type) => eventMeta()[type]?.label || humanizeEvent(type);

export function TypeBadge({ type }) {
  const m = eventMeta()[type] || { ink: P.slate2 };
  return <Pill ink={m.ink}>{eventLabel(type)}</Pill>;
}
