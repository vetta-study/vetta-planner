// @vitest-environment jsdom
// /<slug>/login — university login page (docs/plans/2026-10-04-university-login-spec.md §9, §12.2 "UI").
// Clerk is mocked at the hook seam; /api/sso/providers and /api/tenants at fetch.

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ auth: { isLoaded: true, isSignedIn: false } }));

vi.mock("@clerk/clerk-react", () => ({ useAuth: () => h.auth }));
vi.mock("../lib/env.js", async (importOriginal) => ({
  ...(await importOriginal()),
  CLERK_PUBLISHABLE_KEY: "pk_test_dummy",
}));
vi.mock("../lib/pseudonymous.js", async (importOriginal) => ({
  ...(await importOriginal()),
  isPseudonymousSlug: (slug) => slug === "pilot-x",
}));

import { setLocale } from "../lib/i18n.js";
import UniversityLogin from "./UniversityLogin.jsx";

let providers;
let calls;

beforeEach(() => {
  h.auth = { isLoaded: true, isSignedIn: false };
  providers = [];
  calls = [];
  setLocale("en");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => {
      calls.push(String(url));
      if (String(url).startsWith("/api/tenants")) {
        return { ok: true, status: 200, json: async () => ({ name: "MSc Aerospace" }) };
      }
      return { ok: true, status: 200, json: async () => providers };
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setLocale("en");
});

function open(path = "/tum/login") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/:slug/login" element={<UniversityLogin />} />
        <Route path="/:slug/*" element={<div>Planner here</div>} />
      </Routes>
    </MemoryRouter>
  );
}

describe("shipped dark", () => {
  it("no live provider: 'not available', no provider button, email sign-in still offered", async () => {
    open();
    await screen.findByText("University sign-in is not available for this programme.");
    expect(document.querySelector('a[href^="/api/sso/start"]')).toBeNull();
    expect(screen.getByRole("button", { name: "Sign in with email instead" })).toBeTruthy();
    expect(calls).toContain("/api/sso/providers?tenant=tum");
  });
});

describe("with a live provider", () => {
  beforeEach(() => {
    providers = [{ slug: "tum-login", label: { en: "TUM ID", de: "TUM-Kennung" } }];
  });

  it("one full-width link per provider to /api/sso/start — a GET navigation, never a form", async () => {
    open();
    const link = await screen.findByRole("link", { name: "Sign in with TUM ID" });
    expect(link.getAttribute("href")).toBe("/api/sso/start?tenant=tum&provider=tum-login");
    expect(document.querySelector("form")).toBeNull();
    expect(screen.getByText("MSc Aerospace")).toBeTruthy();
    expect(
      screen.getByText(
        "Signing out of Vetta does not sign you out of your university account. Close the browser to end that session."
      )
    ).toBeTruthy();
  });

  it("German: formal labels and the German provider name", async () => {
    setLocale("de");
    open();
    expect(await screen.findByRole("link", { name: "Mit TUM-Kennung anmelden" })).toBeTruthy();
    expect(screen.getByText("Mit Ihrem Hochschulkonto anmelden")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stattdessen mit E-Mail-Adresse anmelden" })).toBeTruthy();
  });

  it("carries a safe ?next= into the start URL and drops an unsafe one", async () => {
    open("/tum/login?next=%2Ftum%2Fguide%2FMW1234");
    const link = await screen.findByRole("link", { name: "Sign in with TUM ID" });
    expect(link.getAttribute("href")).toBe("/api/sso/start?tenant=tum&provider=tum-login&next=%2Ftum%2Fguide%2FMW1234");
    cleanup();
    open("/tum/login?next=https%3A%2F%2Fevil.example");
    const plain = await screen.findByRole("link", { name: "Sign in with TUM ID" });
    expect(plain.getAttribute("href")).toBe("/api/sso/start?tenant=tum&provider=tum-login");
  });

  it("phone width (390 px): one 480 px column with 16 px gutters, controls at least 44 px tall", async () => {
    window.innerWidth = 390;
    open();
    const link = await screen.findByRole("link", { name: "Sign in with TUM ID" });
    expect(link.style.width).toBe("100%");
    expect(Number.parseInt(link.style.minHeight, 10)).toBeGreaterThanOrEqual(44);
    const email = screen.getByRole("button", { name: "Sign in with email instead" });
    expect(Number.parseInt(email.style.minHeight, 10)).toBeGreaterThanOrEqual(44);
    const column = document.querySelector("main > div");
    expect(column.style.maxWidth).toBe("480px");
    expect(column.style.padding).toBe("32px 16px 48px");
  });
});

it("an ID-account tenant also offers the personal key", async () => {
  open("/pilot-x/login");
  const key = await screen.findByRole("link", { name: "Use your personal key" });
  expect(key.getAttribute("href")).toBe("/pilot-x/join");
});

it("signed in already: straight to the planner", async () => {
  h.auth = { isLoaded: true, isSignedIn: true };
  open();
  await waitFor(() => expect(screen.getByText("Planner here")).toBeTruthy());
});
