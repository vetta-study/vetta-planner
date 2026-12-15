// Thin client wrapper — endpoint map over lib/apiFetch.js (the single HTTP
// client). Adds the Clerk Bearer token (via getClerkToken) on every
// request; error capture lives in apiFetch itself.
// When VITE_BACKEND_ENABLED is false, falls back to no-op / localStorage.

import { apiFetch, getClerkToken } from "./apiFetch.js";
import { BACKEND_ENABLED } from "./env.js";

function request(path, { method, body } = {}) {
  return apiFetch(path, { method, body, getToken: getClerkToken });
}

export const api = {
  backendEnabled: BACKEND_ENABLED,

  listPlans(slug) {
    return request(`/api/plans?tenant=${encodeURIComponent(slug)}`);
  },
  getPlan(slug, id) {
    return request(`/api/plans?tenant=${encodeURIComponent(slug)}&id=${encodeURIComponent(id)}`);
  },
  upsertPlan(payload) {
    return request("/api/plans", { method: "POST", body: payload });
  },
  deletePlan(slug, id) {
    return request(`/api/plans?tenant=${encodeURIComponent(slug)}&id=${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  // "Start over": every plan this user has in the tenant (submitted ones are
  // emptied server-side rather than deleted — see api/plans.js).
  deleteAllPlans(slug) {
    return request(`/api/plans?tenant=${encodeURIComponent(slug)}&all=1`, { method: "DELETE" });
  },
  // Timetable (api/timetable.js) — published terms/sessions/exams + this
  // plan's anchor/group settings. 404s when the tenant hasn't enabled it.
  getTimetable(slug, planId) {
    const plan = planId ? `&planId=${encodeURIComponent(planId)}` : "";
    return request(`/api/timetable?tenant=${encodeURIComponent(slug)}${plan}`);
  },
  saveTimetableSettings(payload) {
    return request("/api/timetable", { method: "POST", body: payload });
  },
  // Calendar subscription link: { action: "feed-create", planId, lang } returns
  // { feed, path } (the path, which holds the token, only this once);
  // { action: "feed-revoke", planId } returns { feed }. 404 unless the
  // tenant's calendarFeed flag is on.
  timetableFeed(payload) {
    return request("/api/timetable", { method: "POST", body: payload });
  },
  // Personal TUMonline calendar (api/personal-calendar.js, integrations spec
  // §I3). 404 unless the tenant's personalCalendarImport flag is on. The
  // pasted link travels only in the connect POST body and never comes back.
  personalCalendarStatus(slug) {
    return request(`/api/personal-calendar?tenant=${encodeURIComponent(slug)}`);
  },
  personalCalendarCourses(slug) {
    return request(`/api/personal-calendar?tenant=${encodeURIComponent(slug)}&view=courses`);
  },
  personalCalendarEvents(slug, from, to) {
    const p = new URLSearchParams({ tenant: slug, view: "events", from, to });
    return request(`/api/personal-calendar?${p}`);
  },
  // { action: "connect", url } | { action: "refresh" } | { action: "disconnect" }
  personalCalendarAction(slug, payload) {
    return request(`/api/personal-calendar?tenant=${encodeURIComponent(slug)}`, { method: "POST", body: payload });
  },
  // Autumn/spring intake (api/intake.js). GET is safe to call on every load.
  // POST is repeatable — a student may switch as often as they like, and each
  // write re-places their saved plans onto the columns the new start term
  // makes legal. It 409s only on a lost race or a flag-off tenant, never
  // because an answer already exists (it was set-once until 2026-09-08).
  getIntake(slug) {
    return request(`/api/intake?tenant=${encodeURIComponent(slug)}`);
  },
  setIntake(slug, intake) {
    return request(`/api/intake?tenant=${encodeURIComponent(slug)}`, { method: "POST", body: { intake } });
  },
  createSubmission(slug, planId) {
    return request(`/api/submissions/create?tenant=${encodeURIComponent(slug)}`, {
      method: "POST",
      body: { planId },
    });
  },
  submissionStatus(slug) {
    return request(`/api/submissions/status?tenant=${encodeURIComponent(slug)}`);
  },
  mySubmissions(slug) {
    return request(`/api/submissions/list?tenant=${encodeURIComponent(slug)}`);
  },
  inbox(slug) {
    return request(`/api/submissions/inbox?tenant=${encodeURIComponent(slug)}`);
  },
  markRead(slug, ids) {
    return request(`/api/submissions/read?tenant=${encodeURIComponent(slug)}`, {
      method: "POST",
      body: { ids },
    });
  },
  logEvent(tenant, type, payload) {
    if (
      typeof window !== "undefined" &&
      (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
    )
      return;
    return request("/api/analytics", {
      method: "POST",
      body: { tenant, type, payload },
    }).catch(() => {});
  },
  fetchPeerStats(slug, track, profile) {
    const p = new URLSearchParams({ tenant: slug, track });
    if (profile) p.set("profile", profile);
    return request(`/api/peer-stats?${p}`);
  },
  lookupProfession(slug, name) {
    return request("/api/professions-lookup", {
      method: "POST",
      body: { tenant: slug, name },
    });
  },
  // Cache-only read (GET) — no AI call, no quota. Used to re-hydrate a custom
  // profession by code when a fresh device only has ambitionCode synced
  // (customProfession itself lives in localStorage, see src/App.jsx).
  getProfessionByCode(slug, code) {
    const p = new URLSearchParams({ tenant: slug, code });
    return request(`/api/professions-lookup?${p}`).catch(() => null);
  },
};
