import { beforeEach, describe, expect, it, vi } from "vitest";

const mockNotify = vi.fn().mockResolvedValue(undefined);
vi.mock("./notify.js", () => ({
  notify: (...a) => mockNotify(...a),
}));

const mockCaptureServerError = vi.fn().mockResolvedValue(undefined);
vi.mock("./sentry.js", () => ({
  captureServerError: (...a) => mockCaptureServerError(...a),
}));

const mockLogServerEvent = vi.fn();
vi.mock("./logServerEvent.js", () => ({
  logServerEvent: (...a) => mockLogServerEvent(...a),
}));

// Upsert chain mock: captures .values() and resolves .returning() from a
// queue ([{id, count}] rows; a rejection entry makes the chain reject).
let capturedValues = [];
let returningQueue = [];
vi.mock("../../db/client.js", () => ({
  getDb: () => ({
    insert: () => ({
      values: (v) => {
        capturedValues.push(v);
        return {
          onConflictDoUpdate: () => ({
            returning: () => {
              const next = returningQueue.shift();
              return next instanceof Error ? Promise.reject(next) : Promise.resolve(next ?? []);
            },
          }),
        };
      },
    }),
  }),
  schema: {
    incidents: { id: "id", count: "count", fingerprint: "fingerprint" },
  },
}));

import { openIncident, reportIncident } from "./withErrorHandler.js";

beforeEach(() => {
  vi.clearAllMocks();
  capturedValues = [];
  returningQueue = [];
});

describe("openIncident", () => {
  it("notifies 'opened' exactly once on the first insert (count === 1)", async () => {
    returningQueue = [[{ id: "inc-1", count: 1 }]];
    const result = await openIncident({ scope: "frontend", route: "/planner", message: "boom" });
    expect(result.isFirstInsert).toBe(true);
    expect(result.incidentId).toBe("inc-1");
    expect(typeof result.fingerprint).toBe("string");
    expect(mockNotify).toHaveBeenCalledTimes(1);
    expect(mockNotify).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "opened", incident: expect.objectContaining({ id: "inc-1" }) })
    );
  });

  it("does not notify on a repeat occurrence (count > 1) but still logs the event", async () => {
    returningQueue = [[{ id: "inc-1", count: 2 }]];
    const result = await openIncident({ scope: "backend", route: "/api/x", message: "boom" });
    expect(result.isFirstInsert).toBe(false);
    expect(mockNotify).not.toHaveBeenCalled();
    expect(mockLogServerEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "incident_error", payload: expect.objectContaining({ scope: "backend" }) })
    );
  });

  it("resolves (never throws) when the upsert rejects, and does not notify", async () => {
    returningQueue = [new Error("db down")];
    const result = await openIncident({ scope: "backend", route: "/api/x", message: "boom" });
    expect(result.isFirstInsert).toBe(false);
    expect(result.incidentId).toBeNull();
    expect(mockNotify).not.toHaveBeenCalled();
    expect(mockLogServerEvent).toHaveBeenCalledTimes(1); // event still logged
  });

  it("lands an explicit severity in the insert values (and omits it otherwise)", async () => {
    returningQueue = [[{ id: "inc-1", count: 1 }], [{ id: "inc-2", count: 1 }]];
    await openIncident({ scope: "frontend", route: "/r", message: "m", severity: "medium" });
    await openIncident({ scope: "frontend", route: "/r", message: "m" });
    expect(capturedValues[0].severity).toBe("medium");
    expect("severity" in capturedValues[1]).toBe(false);
  });

  it("never stores, logs or emails drizzle's bound query values (OPEN-21)", async () => {
    returningQueue = [[{ id: "inc-1", count: 1 }]];
    const message = 'Failed query: select 1 where "user_id" = $1\nparams: user_2secret';
    await openIncident({ scope: "backend", route: "/api/plans", message });
    const everything = JSON.stringify([capturedValues, mockLogServerEvent.mock.calls, mockNotify.mock.calls]);
    expect(everything).not.toContain("user_2secret");
    expect(capturedValues[0].errorSignature).toContain("params: [redacted]");
  });

  it("propagates a non-default statusCode into the logged event payload", async () => {
    returningQueue = [[{ id: "inc-1", count: 2 }]];
    await openIncident({ scope: "frontend", route: "/r", message: "m", statusCode: 0 });
    expect(mockLogServerEvent).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ statusCode: 0 }) })
    );
  });
});

describe("reportIncident", () => {
  it("rescopes an AuthServiceUnavailableError to 'backend' even from an ai-scoped route", async () => {
    returningQueue = [[{ id: "inc-1", count: 2 }]];
    const err = Object.assign(new Error("auth dependency unavailable"), {
      name: "AuthServiceUnavailableError",
      statusCode: 503,
    });
    await reportIncident(err, { url: "/api/chat" }, "ai");
    expect(mockLogServerEvent).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ scope: "backend" }) })
    );
  });

  it("rescopes an OwnerAuthUnavailableError to 'backend' too — the Clerk re-link path throws it", async () => {
    // getOrCreateUser's re-link path (api/_lib/auth.js) raises this one, and
    // chat/agent/professions-lookup run under scope:"ai". Without the rescue a
    // Clerk outage would be filed as an AI incident and pick up monitor-scan's
    // AI-distress severity bumps.
    returningQueue = [[{ id: "inc-2", count: 1 }]];
    const err = Object.assign(new Error("owner auth dependency unavailable"), {
      name: "OwnerAuthUnavailableError",
      statusCode: 503,
    });
    await reportIncident(err, { url: "/api/chat" }, "ai");
    expect(mockLogServerEvent).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ scope: "backend" }) })
    );
  });

  it("captures to Sentry first, then opens the incident with the error's statusCode", async () => {
    returningQueue = [[{ id: "inc-1", count: 1 }]];
    const err = Object.assign(new Error("service exploded"), { statusCode: 503 });
    await reportIncident(err, { url: "/api/plans?tenant=tudelft" }, "backend");
    expect(mockCaptureServerError).toHaveBeenCalledWith(err, { route: "/api/plans" });
    expect(mockLogServerEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ scope: "backend", route: "/api/plans", statusCode: 503 }),
      })
    );
    expect(mockNotify).toHaveBeenCalledWith(expect.objectContaining({ kind: "opened" }));
  });
});

// Timetable spec §6.2 step 12: a route whose PATH is a bearer secret (the
// calendar feed's token) reports a fixed label, never the raw path.
describe("route label override", () => {
  const TOKEN_PATH = "/api/calendar/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde.ics?lang=de";

  it("reportIncident uses the given route instead of the request path", async () => {
    returningQueue = [[{ id: "inc-3", count: 1 }]];
    await reportIncident(new Error("boom"), { url: TOKEN_PATH }, "backend", "/api/calendar/:token");
    expect(mockCaptureServerError).toHaveBeenCalledWith(expect.any(Error), { route: "/api/calendar/:token" });
    const stored = JSON.stringify([capturedValues, mockLogServerEvent.mock.calls, mockNotify.mock.calls]);
    expect(stored).toContain("/api/calendar/:token");
    expect(stored).not.toContain("AbCdEfGh");
  });

  it("withErrorHandler passes its route option through and still answers 500", async () => {
    returningQueue = [[{ id: "inc-4", count: 1 }]];
    const { withErrorHandler } = await import("./withErrorHandler.js");
    const wrapped = withErrorHandler(
      async () => {
        throw new Error("boom");
      },
      { scope: "backend", route: "/api/calendar/:token" }
    );
    const res = { headersSent: false, status: vi.fn(() => res), json: vi.fn(() => res) };
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await wrapped({ url: TOKEN_PATH }, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(mockCaptureServerError).toHaveBeenCalledWith(expect.any(Error), { route: "/api/calendar/:token" });
    expect(JSON.stringify([capturedValues, mockLogServerEvent.mock.calls, spy.mock.calls])).not.toContain("AbCdEfGh");
    spy.mockRestore();
  });
});
