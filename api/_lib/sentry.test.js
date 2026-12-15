import { DrizzleQueryError } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  dropFeedTransaction,
  dropPersonalCalendarBody,
  redactFeedPaths,
  redactOutboundUrls,
  serverBeforeBreadcrumb,
  serverBeforeSend,
  serverBeforeSendTransaction,
} from "./sentry.js";

describe("dropPersonalCalendarBody (integrations spec §I3.6)", () => {
  it("drops the request body of a personal-calendar event — the connect POST carries the feed link", () => {
    const event = {
      request: {
        url: "https://www.vetta.study/api/personal-calendar?tenant=tum",
        data: '{"action":"connect","url":"https://campus.tum.de/x?pToken=SECRET"}',
      },
    };
    const out = dropPersonalCalendarBody(event);
    expect(JSON.stringify(out)).not.toContain("SECRET");
    expect(out.request.url).toBe("https://www.vetta.study/api/personal-calendar?tenant=tum");
  });
  it("leaves other routes' bodies alone", () => {
    const event = { request: { url: "https://www.vetta.study/api/plans", data: "{}" } };
    expect(dropPersonalCalendarBody(event).request.data).toBe("{}");
    expect(dropPersonalCalendarBody(null)).toBeNull();
  });
});

const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde";

describe("redactFeedPaths (timetable-next spec §6.2 step 12)", () => {
  it("rewrites every URL-bearing field that names a calendar feed path", () => {
    const event = {
      request: { url: `https://www.vetta.study/api/calendar/${TOKEN}.ics?lang=de`, query_string: "lang=de" },
      transaction: `GET /api/calendar/${TOKEN}.ics`,
      message: `failed for /api/calendar/${TOKEN}.ics`,
      exception: { values: [{ value: `at /api/calendar/${TOKEN}.ics?lang=en` }] },
      breadcrumbs: [{ message: `GET /api/calendar/${TOKEN}.ics`, data: { url: `/api/calendar/${TOKEN}.ics` } }],
    };
    const out = redactFeedPaths(event);
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    expect(out.request.url).toBe("https://www.vetta.study/api/calendar/:token");
    expect(out.request.query_string).toBeUndefined();
    expect(out.transaction).toBe("GET /api/calendar/:token");
  });
  it("leaves other routes alone", () => {
    const event = { request: { url: "https://www.vetta.study/api/timetable?tenant=tum", query_string: "tenant=tum" } };
    expect(redactFeedPaths(event)).toEqual({
      request: { url: "https://www.vetta.study/api/timetable?tenant=tum", query_string: "tenant=tum" },
    });
  });
});

describe("dropFeedTransaction (transactions skip beforeSend)", () => {
  const TOKEN = "A".repeat(43);
  it("drops a transaction whose name, URL, trace data or span carries the feed path", () => {
    expect(dropFeedTransaction({ transaction: `GET /api/calendar/${TOKEN}.ics` })).toBeNull();
    expect(dropFeedTransaction({ request: { url: `https://x/api/calendar/${TOKEN}.ics` } })).toBeNull();
    expect(
      dropFeedTransaction({ contexts: { trace: { data: { "url.full": `https://x/api/calendar/${TOKEN}.ics` } } } })
    ).toBeNull();
    expect(
      dropFeedTransaction({
        transaction: "GET /api/x",
        spans: [{ data: { "http.target": `/api/calendar/${TOKEN}.ics` } }],
      })
    ).toBeNull();
  });
  it("drops every /api/lti/ transaction too: login_hint / lti_message_hint ride in its query (CTL-46)", () => {
    const hint = "login_hint=platform-user-42&lti_message_hint=abc";
    expect(
      dropFeedTransaction({ transaction: "GET /api/lti/[action]", request: { url: `https://x/api/lti/login?${hint}` } })
    ).toBeNull();
    expect(
      dropFeedTransaction({ contexts: { trace: { data: { "url.full": `https://x/api/lti/login?${hint}` } } } })
    ).toBeNull();
    expect(
      dropFeedTransaction({ transaction: "GET /api/x", spans: [{ description: `GET /api/lti/login?${hint}` }] })
    ).toBeNull();
  });

  it("passes every other transaction through unchanged", () => {
    const ev = { transaction: "GET /api/timetable", contexts: { trace: { data: {} } } };
    expect(dropFeedTransaction(ev)).toBe(ev);
  });
});

describe("redactOutboundUrls (integrations spec, shared pieces)", () => {
  it("keeps only the origin of http.client breadcrumbs and spans", () => {
    const event = {
      breadcrumbs: [
        { category: "http", data: { url: "https://campus.tum.de/x?pToken=abc", method: "GET" } },
        { category: "console", message: "https://keep.example/path" },
      ],
      spans: [
        {
          op: "http.client",
          description: "GET https://campus.tum.de/x?pToken=abc",
          data: {
            "http.url": "https://campus.tum.de/x?pToken=abc",
            "url.full": "https://campus.tum.de/x",
            "http.query": "pToken=abc",
          },
        },
        { op: "db", description: "select https://not-a-request/x" },
      ],
    };
    const out = redactOutboundUrls(event);
    expect(out.breadcrumbs[0].data).toEqual({ url: "https://campus.tum.de", method: "GET" });
    expect(out.breadcrumbs[1].message).toBe("https://keep.example/path");
    expect(out.spans[0].description).toBe("GET https://campus.tum.de");
    expect(out.spans[0].data).toEqual({ "http.url": "https://campus.tum.de", "url.full": "https://campus.tum.de" });
    expect(out.spans[1].description).toBe("select https://not-a-request/x");
    expect(redactOutboundUrls(null)).toBeNull();
  });
});

describe("serverBeforeSend / serverBeforeBreadcrumb", () => {
  it("drops the query string and body of a coordinator request (OPEN-39)", () => {
    const out = serverBeforeSend({
      request: { url: "https://www.vetta.study/api/coordinator?tenant=tum&token=abc", query_string: "token=abc" },
    });
    expect(out.request.url).toBe("https://www.vetta.study/api/coordinator");
    expect(out.request.query_string).toBeUndefined();
  });

  it("strips drizzle params from console breadcrumbs (CTL-50)", () => {
    const leak = "Failed query: select 1 where id = $1\nparams: user-123";
    const out = serverBeforeSend({
      breadcrumbs: [{ category: "console", message: `[x] ${leak}`, data: { arguments: ["[x]", { message: leak }] } }],
    });
    expect(JSON.stringify(out)).not.toMatch(/user-123/);
    expect(serverBeforeBreadcrumb({ message: leak }).message).toMatch(/params: \[redacted\]/);
  });

  it("strips a real DrizzleQueryError argument — its params are own fields, not just the message", () => {
    const err = new DrizzleQueryError("select 1 where id = $1", ["user_2abcSECRET"], new Error("boom"));
    const crumb = serverBeforeBreadcrumb({ category: "console", data: { arguments: ["[x]", err] } });
    expect(JSON.stringify(crumb)).not.toMatch(/SECRET/);
  });

  it("drops the query from the http server span data of a coordinator transaction (OPEN-39)", () => {
    const data = {
      "url.full": "https://www.vetta.study/api/coordinator?tenant=tum&token=abc",
      "http.target": "/api/coordinator?tenant=tum&token=abc",
      "url.query": "tenant=tum&token=abc",
    };
    const out = serverBeforeSendTransaction({
      contexts: { trace: { data: { ...data } } },
      spans: [{ data: { ...data } }],
    });
    expect(JSON.stringify(out)).not.toMatch(/token=abc/);
    expect(out.contexts.trace.data["http.target"]).toBe("/api/coordinator");
  });

  it("leaves span data of ordinary routes alone", () => {
    const out = serverBeforeSendTransaction({
      contexts: { trace: { data: { "http.target": "/api/plans?tenant=tum" } } },
    });
    expect(out.contexts.trace.data["http.target"]).toBe("/api/plans?tenant=tum");
  });

  it("drops the query string of a coordinator transaction (OPEN-39)", () => {
    const out = serverBeforeSendTransaction({
      request: { url: "https://www.vetta.study/api/coordinator?tenant=tum&token=abc", query_string: "token=abc" },
    });
    expect(JSON.stringify(out)).not.toMatch(/token=abc/);
  });
});
