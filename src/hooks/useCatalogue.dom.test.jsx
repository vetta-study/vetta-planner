// @vitest-environment jsdom
//
// The docblock is load-bearing: vitest.config.js still carries an
// `environmentMatchGlobs` entry for src/**/*.dom.test.{js,jsx}, but that option
// was removed in Vitest 3 and this repo is on 4.1.11, so it does nothing. Every
// one of the other 51 DOM tests declares the environment here instead.
//
// #125 — every tenant fails the same way when the catalogue does not arrive.
//
// There was no test file for this hook at all: every App DOM test mocks
// useCatalogue wholesale, so nothing exercised the real one. That is how TU
// Delft kept a silent fallback to the static src/data/courses.js seed bundle
// long after migrations 0028 and 0031-0034 had moved the live rows out from
// under it (8 courses' prereqs, 14 courses' type, 15 names, 11 profiles).
//
// TWO doors have to stay shut, and the second is the one that actually gets
// used in production:
//   - the `.catch()`, which only sees network-level failures, because
//   - apiFetch(...).catch(asNullOnHttpError) turns every HTTP error into a
//     resolved `null`, so a 429 from the /api/courses rate limit or any 5xx
//     lands in the `.then()` with coursesData === null instead.
// A test that only covers the rejection path would miss the real one.

import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

var mockApiFetch = vi.fn();

var mockGetClerkToken = vi.fn(async () => "tok");
var MockHTTPError = class HTTPError extends Error {
  constructor(status) {
    super(`HTTP ${status}`);
    this.status = status;
  }
};

vi.mock("../lib/apiFetch.js", () => ({
  apiFetch: (...args) => mockApiFetch(...args),
  getClerkToken: (...args) => mockGetClerkToken(...args),
  HTTPError: MockHTTPError,
}));

vi.mock("../lib/tenant.js", () => ({ getActiveTenantSlug: () => "tudelft" }));

vi.mock("../lib/tenantFlags.js", () => ({
  hydrateTenantConfig: vi.fn(),
}));

vi.mock("../lib/theme.js", () => ({
  applyBranding: vi.fn(),
  P: { cyan: "#00a3e0" },
}));

import { useCatalogue } from "./useCatalogue.js";

function renderCatalogue() {
  const applyCourses = vi.fn();
  const applyTracks = vi.fn();
  const hook = renderHook(() => useCatalogue({ applyCourses, applyTracks }));
  return { hook, applyCourses, applyTracks };
}

const OK_COURSES = { courses: [{ code: "AE4ASM001", name: "Lightweight Structures" }] };
const OK_TENANT = { tracks: [{ code: "ASM" }], name: "TU Delft" };

describe("useCatalogue — no tenant falls back to stale static data (#125)", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
  });

  it("errors instead of rendering when /api/courses rejects", async () => {
    mockApiFetch.mockRejectedValue(new Error("network down"));
    const { hook, applyCourses } = renderCatalogue();

    await waitFor(() => expect(hook.result.current.catalogueLoading).toBe(false));
    expect(hook.result.current.catalogueError).toBe(true);
    expect(hook.result.current.catalogueReady).toBe(false);
    expect(applyCourses).not.toHaveBeenCalled();
  });

  // The door that matters: an HTTP error is swallowed into a resolved null by
  // asNullOnHttpError, so this never reaches the .catch() above.
  it("errors when /api/courses resolves to null (rate limit, 5xx)", async () => {
    mockApiFetch.mockImplementation((url) => Promise.resolve(url.startsWith("/api/courses") ? null : OK_TENANT));
    const { hook, applyCourses } = renderCatalogue();

    await waitFor(() => expect(hook.result.current.catalogueLoading).toBe(false));
    expect(hook.result.current.catalogueError).toBe(true);
    expect(hook.result.current.catalogueReady).toBe(false);
    expect(applyCourses).not.toHaveBeenCalled();
  });

  it("errors when the courses array comes back empty", async () => {
    mockApiFetch.mockImplementation((url) =>
      Promise.resolve(url.startsWith("/api/courses") ? { courses: [] } : OK_TENANT)
    );
    const { hook } = renderCatalogue();

    await waitFor(() => expect(hook.result.current.catalogueLoading).toBe(false));
    expect(hook.result.current.catalogueError).toBe(true);
  });

  it("errors when tracks are missing", async () => {
    mockApiFetch.mockImplementation((url) =>
      Promise.resolve(url.startsWith("/api/courses") ? OK_COURSES : { name: "TU Delft" })
    );
    const { hook } = renderCatalogue();

    await waitFor(() => expect(hook.result.current.catalogueLoading).toBe(false));
    expect(hook.result.current.catalogueError).toBe(true);
  });

  it("applies the live catalogue on the happy path", async () => {
    mockApiFetch.mockImplementation((url) => Promise.resolve(url.startsWith("/api/courses") ? OK_COURSES : OK_TENANT));
    const { hook, applyCourses, applyTracks } = renderCatalogue();

    await waitFor(() => expect(hook.result.current.catalogueReady).toBe(true));
    expect(hook.result.current.catalogueError).toBe(false);
    expect(applyCourses).toHaveBeenCalledWith(OK_COURSES.courses);
    expect(applyTracks).toHaveBeenCalledWith(OK_TENANT.tracks);
    expect(hook.result.current.tenantName).toBe("TU Delft");
  });
});

// /api/courses is members-only (docs/studyguide/06-spec.md S-06).
describe("useCatalogue — the catalogue read carries the student's token", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
  });

  it("passes the Clerk token source to /api/courses", async () => {
    mockApiFetch.mockImplementation((url) => Promise.resolve(url.startsWith("/api/courses") ? OK_COURSES : OK_TENANT));
    const { hook } = renderCatalogue();
    await waitFor(() => expect(hook.result.current.catalogueReady).toBe(true));
    const coursesCall = mockApiFetch.mock.calls.find(([url]) => url.startsWith("/api/courses"));
    expect(typeof coursesCall[1]?.getToken).toBe("function");
    await coursesCall[1].getToken();
    expect(mockGetClerkToken).toHaveBeenCalled();
  });

  it("a 401 lands in the existing retry state, never a blank app", async () => {
    mockApiFetch.mockImplementation((url) =>
      url.startsWith("/api/courses") ? Promise.reject(new MockHTTPError(401)) : Promise.resolve(OK_TENANT)
    );
    const { hook, applyCourses } = renderCatalogue();
    await waitFor(() => expect(hook.result.current.catalogueLoading).toBe(false));
    expect(hook.result.current.catalogueError).toBe(true);
    expect(hook.result.current.catalogueReady).toBe(false);
    expect(applyCourses).not.toHaveBeenCalled();
  });
});
