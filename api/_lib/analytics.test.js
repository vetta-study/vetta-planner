import { describe, expect, it } from "vitest";
import { ALLOWED_CLIENT_EVENTS } from "../analytics.js";

// Guards the client→server analytics contract: the frontend funnel emits these
// exact event types (App.jsx track() calls). If a type is dropped from the
// whitelist, those events would 400 and silently vanish from the funnel — this
// test fails loudly instead.
describe("ALLOWED_CLIENT_EVENTS — funnel contract", () => {
  const FUNNEL_EVENTS = [
    "page_view",
    "track_selected",
    "profile_completed",
    "planner_opened",
    "browse_opened",
    "ai_suggested",
    "ai_accepted",
    "plan_validation",
  ];

  it("whitelists every funnel event the client emits", () => {
    for (const type of FUNNEL_EVENTS) {
      expect(ALLOWED_CLIENT_EVENTS.has(type)).toBe(true);
    }
  });

  it("rejects unknown/server-only event types", () => {
    expect(ALLOWED_CLIENT_EVENTS.has("ai_call")).toBe(false); // server-written
    expect(ALLOWED_CLIENT_EVENTS.has("plan_created")).toBe(false); // server-written
    expect(ALLOWED_CLIENT_EVENTS.has("")).toBe(false);
    expect(ALLOWED_CLIENT_EVENTS.has("drop_table")).toBe(false);
  });

  it("whitelists university_requested (PLG university CTA event)", () => {
    expect(ALLOWED_CLIENT_EVENTS.has("university_requested")).toBe(true);
  });

  // Both were allowlisted and emitted by nobody, and neither can acquire an
  // honest source, so a row of either type could only ever be forged.
  it("no longer whitelists share_link_viewed — the share subsystem was deleted in 34540a1", () => {
    // This list used to name it as a funnel event "emitted by the SharedPlan
    // view". That view is gone: no route in src/main.jsx serves one and no
    // component builds one, so the type outlived its feature by a whole
    // cleanup commit. "Share-link reach" was never going to be answerable.
    expect(ALLOWED_CLIENT_EVENTS.has("share_link_viewed")).toBe(false);
  });

  it("no longer whitelists ai_refine_requested — ai_suggested reports the same click", () => {
    // ai_suggested carries refined:true and prompt_len for the identical
    // refine click. Keeping both would double-count AI adoption.
    expect(ALLOWED_CLIENT_EVENTS.has("ai_refine_requested")).toBe(false);
    expect(ALLOWED_CLIENT_EVENTS.has("ai_suggested")).toBe(true);
  });

  it("keeps the two AI types that DO have a client emit site", () => {
    // Retiring neighbours in the same list is the easy mistake here.
    expect(ALLOWED_CLIENT_EVENTS.has("ai_interest_search")).toBe(true);
    expect(ALLOWED_CLIENT_EVENTS.has("quality_ai_error")).toBe(true);
  });
});
