import { beforeEach, expect, it, vi } from "vitest";

// ── Boundary mocks for api/ai-feedback.js ────────────────────────────────────
// Focus: auth is required (401 without a session, no DB write attempted),
// tenant resolution is required, action/courseCode validation, and dismiss/
// undismiss route to the right dismissedCourses.js call scoped to (tenant,
// user) — the DB query logic itself is dismissedCourses.test.js's job.

const mockHandleCors = vi.fn(() => false);
const mockGetOrCreateUser = vi.fn();
vi.mock("./_lib/auth.js", () => ({
  handleCorsAndMethod: (...a) => mockHandleCors(...a),
  getOrCreateUser: (...a) => mockGetOrCreateUser(...a),
}));

const mockResolveTenant = vi.fn();
vi.mock("./_lib/tenant.js", () => ({
  resolveTenant: (...a) => mockResolveTenant(...a),
}));

const mockDismissCourse = vi.fn();
const mockUndismissCourse = vi.fn();
const mockGetDismissedCourseCodes = vi.fn();
vi.mock("./_lib/dismissedCourses.js", () => ({
  dismissCourse: (...a) => mockDismissCourse(...a),
  undismissCourse: (...a) => mockUndismissCourse(...a),
  getDismissedCourseCodes: (...a) => mockGetDismissedCourseCodes(...a),
}));

// null → the handler uses its in-memory per-user fallback bucket (same
// convention as analytics.test.js). Tests below use distinct user ids so the
// module-level Map never trips across cases.
vi.mock("../db/redis.js", () => ({ getRateLimiter: () => null }));

vi.mock("./_lib/sentry.js", () => ({ captureServerError: vi.fn() }));
vi.mock("./_lib/withErrorHandler.js", () => ({ withErrorHandler: (h) => h }));

import handler from "./ai-feedback.js";

function makeRes() {
  const res = {
    statusCode: null,
    body: undefined,
    status(c) {
      res.statusCode = c;
      return res;
    },
    json(b) {
      res.body = b;
      return res;
    },
  };
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockHandleCors.mockReturnValue(false);
  mockDismissCourse.mockResolvedValue(undefined);
  mockUndismissCourse.mockResolvedValue(undefined);
  mockGetDismissedCourseCodes.mockResolvedValue([]);
});

it("401s an unauthenticated request without resolving a tenant or writing to the db", async () => {
  mockGetOrCreateUser.mockResolvedValueOnce(null);
  const res = makeRes();
  await handler({ method: "POST", body: { action: "dismiss", courseCode: "AE1234" } }, res);
  expect(res.statusCode).toBe(401);
  expect(res.body).toEqual({ error: "Sign-in required" });
  expect(mockResolveTenant).not.toHaveBeenCalled();
  expect(mockDismissCourse).not.toHaveBeenCalled();
});

it("400s when the tenant can't be resolved", async () => {
  mockGetOrCreateUser.mockResolvedValueOnce({ id: "user-1" });
  mockResolveTenant.mockResolvedValueOnce(null);
  const res = makeRes();
  await handler({ method: "POST", body: { action: "dismiss", courseCode: "AE1234" } }, res);
  expect(res.statusCode).toBe(400);
  expect(mockDismissCourse).not.toHaveBeenCalled();
});

it("400s on an unknown action", async () => {
  mockGetOrCreateUser.mockResolvedValueOnce({ id: "user-1" });
  mockResolveTenant.mockResolvedValueOnce({ id: 1 });
  const res = makeRes();
  await handler({ method: "POST", body: { action: "delete_everything", courseCode: "AE1234" } }, res);
  expect(res.statusCode).toBe(400);
  expect(mockDismissCourse).not.toHaveBeenCalled();
  expect(mockUndismissCourse).not.toHaveBeenCalled();
});

it("400s when courseCode is missing/blank", async () => {
  mockGetOrCreateUser.mockResolvedValueOnce({ id: "user-1" });
  mockResolveTenant.mockResolvedValueOnce({ id: 1 });
  const res = makeRes();
  await handler({ method: "POST", body: { action: "dismiss", courseCode: "  " } }, res);
  expect(res.statusCode).toBe(400);
  expect(mockDismissCourse).not.toHaveBeenCalled();
});

it("dismisses a course scoped to the resolved tenant + authed user", async () => {
  mockGetOrCreateUser.mockResolvedValueOnce({ id: "user-1" });
  mockResolveTenant.mockResolvedValueOnce({ id: 7 });
  const res = makeRes();
  await handler({ method: "POST", body: { action: "dismiss", courseCode: "AE1234" } }, res);
  expect(res.statusCode).toBe(200);
  expect(res.body).toEqual({ ok: true });
  expect(mockDismissCourse).toHaveBeenCalledWith(7, "user-1", "AE1234");
  expect(mockUndismissCourse).not.toHaveBeenCalled();
});

it("undismisses a course scoped to the resolved tenant + authed user", async () => {
  mockGetOrCreateUser.mockResolvedValueOnce({ id: "user-1" });
  mockResolveTenant.mockResolvedValueOnce({ id: 7 });
  const res = makeRes();
  await handler({ method: "POST", body: { action: "undismiss", courseCode: "AE1234" } }, res);
  expect(res.statusCode).toBe(200);
  expect(res.body).toEqual({ ok: true });
  expect(mockUndismissCourse).toHaveBeenCalledWith(7, "user-1", "AE1234");
  expect(mockDismissCourse).not.toHaveBeenCalled();
});

it("500s when the DB write throws", async () => {
  mockGetOrCreateUser.mockResolvedValueOnce({ id: "user-1" });
  mockResolveTenant.mockResolvedValueOnce({ id: 7 });
  mockDismissCourse.mockRejectedValueOnce(new Error("db down"));
  const res = makeRes();
  await handler({ method: "POST", body: { action: "dismiss", courseCode: "AE1234" } }, res);
  expect(res.statusCode).toBe(500);
});

it.each([
  ["over 64 chars", "A".repeat(65)],
  ["disallowed characters", "AE1234; DROP TABLE users"],
  ["single char", "A"],
  ["non-string", 42],
])("400s a courseCode with %s instead of reaching the DB", async (_label, courseCode) => {
  mockGetOrCreateUser.mockResolvedValueOnce({ id: "user-validate" });
  mockResolveTenant.mockResolvedValueOnce({ id: 7 });
  const res = makeRes();
  await handler({ method: "POST", body: { action: "dismiss", courseCode } }, res);
  expect(res.statusCode).toBe(400);
  expect(mockDismissCourse).not.toHaveBeenCalled();
});

it("accepts a 64-char courseCode (boundary)", async () => {
  mockGetOrCreateUser.mockResolvedValueOnce({ id: "user-boundary" });
  mockResolveTenant.mockResolvedValueOnce({ id: 7 });
  const res = makeRes();
  await handler({ method: "POST", body: { action: "dismiss", courseCode: "A".repeat(64) } }, res);
  expect(res.statusCode).toBe(200);
});

it("429s a dismiss once the per-(tenant,user) stored-row cap of 200 is reached", async () => {
  mockGetOrCreateUser.mockResolvedValueOnce({ id: "user-capped" });
  mockResolveTenant.mockResolvedValueOnce({ id: 7 });
  mockGetDismissedCourseCodes.mockResolvedValueOnce(Array.from({ length: 200 }, (_, i) => `C${i}`));
  const res = makeRes();
  await handler({ method: "POST", body: { action: "dismiss", courseCode: "AE1234" } }, res);
  expect(res.statusCode).toBe(429);
  expect(mockDismissCourse).not.toHaveBeenCalled();
});

it("undismiss is not blocked by the stored-row cap", async () => {
  mockGetOrCreateUser.mockResolvedValueOnce({ id: "user-capped-undo" });
  mockResolveTenant.mockResolvedValueOnce({ id: 7 });
  mockGetDismissedCourseCodes.mockResolvedValue(Array.from({ length: 200 }, (_, i) => `C${i}`));
  const res = makeRes();
  await handler({ method: "POST", body: { action: "undismiss", courseCode: "AE1234" } }, res);
  expect(res.statusCode).toBe(200);
  expect(mockUndismissCourse).toHaveBeenCalledWith(7, "user-capped-undo", "AE1234");
});

it("429s the 61st request in an hour for the same user (in-memory fallback bucket)", async () => {
  mockGetOrCreateUser.mockResolvedValue({ id: "user-rate" });
  mockResolveTenant.mockResolvedValue({ id: 7 });
  for (let i = 0; i < 60; i++) {
    const res = makeRes();
    await handler({ method: "POST", body: { action: "dismiss", courseCode: "AE1234" } }, res);
    expect(res.statusCode).toBe(200);
  }
  const res = makeRes();
  await handler({ method: "POST", body: { action: "dismiss", courseCode: "AE1234" } }, res);
  expect(res.statusCode).toBe(429);
  expect(mockDismissCourse).toHaveBeenCalledTimes(60);
});
