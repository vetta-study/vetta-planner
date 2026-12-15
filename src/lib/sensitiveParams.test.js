import { describe, expect, it } from "vitest";
import { scrubProperties } from "./posthog.js";
import { stripSensitiveParams } from "./sensitiveParams.js";
import { sentryBeforeBreadcrumb, sentryBeforeSend, sentryBeforeSendTransaction } from "./sentry.js";

// The coordinator link's 30-day token must never reach PostHog or Sentry
// (security register OPEN-39).
describe("stripSensitiveParams", () => {
  it("drops capability params from a full URL, a path+query and a bare query", () => {
    expect(stripSensitiveParams("https://www.vetta.study/coordinator/tum?token=abc&x=1#h")).toBe(
      "https://www.vetta.study/coordinator/tum?x=1#h"
    );
    expect(stripSensitiveParams("/coordinator/tum?token=abc")).toBe("/coordinator/tum");
    expect(stripSensitiveParams("?Token=abc&key=k&code=c&ticket=t&keep=1")).toBe("?keep=1");
    expect(stripSensitiveParams("/sign-up?__clerk_ticket=t")).toBe("/sign-up");
  });

  it("leaves everything else untouched", () => {
    expect(stripSensitiveParams("/tum?tab=plan")).toBe("/tum?tab=plan");
    expect(stripSensitiveParams("/tum")).toBe("/tum");
    expect(stripSensitiveParams(undefined)).toBe(undefined);
  });
});

describe("telemetry sinks", () => {
  it("PostHog: $current_url and $referrer lose the token", () => {
    const props = scrubProperties({
      $current_url: "https://www.vetta.study/coordinator/tum?token=abc",
      $referrer: "https://www.vetta.study/coordinator/tum?token=abc",
      $set: { $initial_current_url: "https://www.vetta.study/coordinator/tum?token=abc" },
    });
    expect(JSON.stringify(props)).not.toMatch(/token=abc/);
  });

  it("Sentry (browser): request URL, query string and breadcrumbs lose the token", () => {
    const event = sentryBeforeSend({
      request: { url: "https://www.vetta.study/coordinator/tum?token=abc", query_string: "token=abc&x=1" },
      breadcrumbs: [{ category: "navigation", data: { from: "/", to: "/coordinator/tum?token=abc" } }],
    });
    expect(JSON.stringify(event)).not.toMatch(/token=abc/);
    expect(event.request.query_string).toBe("x=1");
    expect(sentryBeforeBreadcrumb({ data: { url: "/api/coordinator?tenant=tum&token=abc" } }).data.url).toBe(
      "/api/coordinator?tenant=tum"
    );
  });

  it("Sentry (browser): transactions and their spans lose the token", () => {
    const event = sentryBeforeSendTransaction({
      request: { url: "https://www.vetta.study/coordinator/tum?token=abc" },
      spans: [
        {
          description: "GET /api/coordinator?tenant=tum&token=abc",
          data: { url: "/api/coordinator?tenant=tum&token=abc", "http.query": "?tenant=tum&token=abc" },
        },
      ],
    });
    expect(JSON.stringify(event)).not.toMatch(/token=abc/);
  });
});
