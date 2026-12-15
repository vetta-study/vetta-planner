// @vitest-environment jsdom
// /<slug>/join?next= — the return path back to the study guide (06-spec S-15,
// AC-17). Only this tenant's own /guide paths are honoured; every other value
// falls back to the planner. Same Clerk/fetch seams as PseudonymousJoin.dom.test.jsx.

import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  auth: { isLoaded: true, isSignedIn: false },
  create: null,
  setActive: null,
}));

vi.mock("@clerk/clerk-react", () => ({
  useAuth: () => h.auth,
  useSignIn: () => ({ isLoaded: true, signIn: { create: h.create }, setActive: h.setActive }),
}));
vi.mock("../lib/env.js", async (importOriginal) => ({
  ...(await importOriginal()),
  CLERK_PUBLISHABLE_KEY: "pk_test_dummy",
}));

import PseudonymousJoin from "./PseudonymousJoin.jsx";

const SLUG = "tudelft-ide";
const KEY = "ABCD-EFGH-JKMN-PQRS-TVWX";

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

beforeEach(() => {
  localStorage.clear();
  h.auth = { isLoaded: true, isSignedIn: false };
  h.create = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_1" }));
  h.setActive = vi.fn(async () => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => {
      if (String(url).startsWith("/api/tenants"))
        return jsonResponse(200, { slug: SLUG, name: "IDE", featureFlags: { pseudonymousStudents: true } });
      return jsonResponse(200, { ticket: "tkt_1" });
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Landed() {
  const loc = useLocation();
  return <div data-testid="landed">{loc.pathname + loc.search}</div>;
}

function mountAt(url) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/:slug/join" element={<PseudonymousJoin />} />
        <Route path="*" element={<Landed />} />
      </Routes>
    </MemoryRouter>
  );
}

const joinUrl = (next) => `/${SLUG}/join?next=${encodeURIComponent(next)}`;

describe("PseudonymousJoin ?next=", () => {
  it("a stored key signs in and lands on the guide course from next", async () => {
    localStorage.setItem(`aePlanner.pseudoKey.${SLUG}`, KEY);
    mountAt(joinUrl(`/${SLUG}/guide/course/IDEM305`));
    expect((await screen.findByTestId("landed")).textContent).toBe(`/${SLUG}/guide/course/IDEM305`);
    expect(h.setActive).toHaveBeenCalled();
  });

  it("already signed in: straight to next", async () => {
    h.auth = { isLoaded: true, isSignedIn: true };
    mountAt(joinUrl(`/${SLUG}/guide?q=colombo`));
    expect((await screen.findByTestId("landed")).textContent).toBe(`/${SLUG}/guide?q=colombo`);
  });

  it.each([
    "https://evil.example",
    "//evil",
    "/%2F%2Fevil",
    `/${SLUG}/guide/%2F%2Fevil`,
    "/tum/guide",
    `/${SLUG}/`,
    `/${SLUG}/join`,
    "javascript:alert(1)",
    `/${SLUG}/guide\\..\\admin`,
  ])("rejects next=%s and lands on the planner", async (bad) => {
    h.auth = { isLoaded: true, isSignedIn: true };
    mountAt(joinUrl(bad));
    expect((await screen.findByTestId("landed")).textContent).toBe(`/${SLUG}`);
  });

  it("no next: the planner, as before", async () => {
    h.auth = { isLoaded: true, isSignedIn: true };
    mountAt(`/${SLUG}/join`);
    expect((await screen.findByTestId("landed")).textContent).toBe(`/${SLUG}`);
  });
});
