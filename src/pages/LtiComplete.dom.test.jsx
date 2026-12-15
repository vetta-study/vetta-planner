// @vitest-environment jsdom
// /<slug>/lti/complete (docs/integrations/03-spec.md §I5.4 step 5, §I5.7).
// Clerk mocked at the hook seam; /api/lti/* at fetch. Same flow as the SSO
// completion page, against the LTI router, with a confirmation before a
// different session is signed out, an explicit "Link accounts" click before
// any identity is attached, and no account creation.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ auth: null, session: null, create: null, setActive: null }));

vi.mock("@clerk/clerk-react", () => ({
  useAuth: () => h.auth,
  useSession: () => ({ isLoaded: true, session: h.session }),
  useSignIn: () => ({ isLoaded: true, signIn: { create: h.create }, setActive: h.setActive }),
}));
vi.mock("../lib/env.js", async (importOriginal) => ({
  ...(await importOriginal()),
  CLERK_PUBLISHABLE_KEY: "pk_test_dummy",
}));

import { setLocale } from "../lib/i18n.js";
import LtiComplete from "./LtiComplete.jsx";

let answers;
let calls;

beforeEach(() => {
  setLocale("en");
  window.innerWidth = 390;
  h.auth = { isLoaded: true, isSignedIn: false, getToken: vi.fn(async () => "jwt-1"), signOut: vi.fn() };
  h.session = {
    createdAt: new Date(Date.now() + 1000),
    user: { primaryEmailAddress: { emailAddress: "anna@example.com" } },
  };
  h.create = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_1" }));
  h.setActive = vi.fn(async () => {});
  answers = {
    redeem: { status: 200, body: { status: "ok", ticket: "tkt_1", next: "/tum/guide/course/MW0007" } },
    peek: { status: 200, body: { status: "handoff", provider: { en: "TUM Moodle", de: "TUM-Moodle" } } },
  };
  calls = [];
  sessionStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      calls.push({ url: String(url), init });
      let action = String(url).replace("/api/lti/", "");
      if (action === "redeem" && JSON.parse(init.body).peek === true) action = "peek";
      const a = answers[action] ?? { status: 401, body: { status: "error", error: "state_invalid" } };
      return { ok: a.status < 300, status: a.status, json: async () => a.body };
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete window.Clerk;
  setLocale("en");
});

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

function open(path = "/tum/lti/complete") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/:slug/lti/complete" element={<LtiComplete />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>
  );
}

describe("LtiComplete", () => {
  it("redeems at /api/lti/redeem once and signs in with the ticket", async () => {
    open();
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/tum/guide/course/MW0007"));
    expect(calls.map((c) => c.url)).toEqual(["/api/lti/redeem"]);
    expect(h.create).toHaveBeenCalledWith({ strategy: "ticket", ticket: "tkt_1" });
  });

  it("another session signed in: asks first (naming the platform), signs out only on Continue, stays on Cancel", async () => {
    h.auth.isSignedIn = true;
    open();
    expect(await screen.findByText("Continue as the TUM Moodle account?")).toBeTruthy();
    expect(h.auth.signOut).not.toHaveBeenCalled();
    // Only the non-consuming peek: the hand-off is redeemed after the sign-out.
    expect(calls.map((c) => [c.url, JSON.parse(c.init.body)])).toEqual([["/api/lti/redeem", { peek: true }]]);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(h.auth.signOut).toHaveBeenCalledWith({ redirectUrl: window.location.href });

    cleanup();
    h.auth.signOut.mockClear();
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/tum"));
    expect(h.auth.signOut).not.toHaveBeenCalled();
  });

  it("the platform's own name, never a hard-coded 'Moodle' (Brightspace); a neutral word if the peek names none", async () => {
    h.auth.isSignedIn = true;
    answers.peek = { status: 200, body: { status: "handoff", provider: { en: "TU Delft Brightspace" } } };
    open();
    expect(await screen.findByText("Continue as the TU Delft Brightspace account?")).toBeTruthy();
    cleanup();
    answers.peek = { status: 200, body: { status: "handoff" } };
    open();
    expect(await screen.findByText("Continue as the learning platform account?")).toBeTruthy();
  });

  it("a hand-off that is already gone: the expired message, not a pointless sign-out question", async () => {
    h.auth.isSignedIn = true;
    answers.peek = { status: 401, body: { status: "error", error: "state_invalid" } };
    open();
    expect(await screen.findByText("This sign-in has expired. Please start again.")).toBeTruthy();
    expect(h.auth.signOut).not.toHaveBeenCalled();
  });

  const NEEDS_LINK = {
    status: 200,
    body: { status: "needs_link", provider: { en: "TUM Moodle", de: "TUM-Moodle" }, canCreate: false },
  };
  const CONFIRM = "Link your TUM Moodle account to anna@example.com?";
  const MARK = "vetta_lti_linking";
  const page = (
    <MemoryRouter initialEntries={["/tum/lti/complete"]}>
      <Routes>
        <Route path="/:slug/lti/complete" element={<LtiComplete />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>
  );

  it("back from a redirect-based sign-in: keeps the new session, asks to link, links only on the click", async () => {
    answers.redeem = NEEDS_LINK;
    answers["complete-link"] = { status: 200, body: { status: "ok", next: "/tum" } };
    open();
    expect(await screen.findByText("Sign in once to connect your TUM Moodle account with Vetta.")).toBeTruthy();
    window.Clerk = { openSignIn: vi.fn() };
    fireEvent.click(screen.getByRole("button", { name: "Sign in with email" }));
    expect(window.Clerk.openSignIn).toHaveBeenCalledWith({ forceRedirectUrl: window.location.href });
    // Clerk's OAuth sign-in leaves the page and comes back: a fresh mount, now signed in.
    cleanup();
    calls = [];
    h.auth.isSignedIn = true;
    open();
    expect(await screen.findByText(CONFIRM)).toBeTruthy();
    expect(calls.map((c) => c.url)).toEqual(["/api/lti/redeem"]);
    expect(sessionStorage.getItem(MARK)).toBeNull(); // read once
    expect(h.auth.signOut).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Link accounts" }));
    fireEvent.click(screen.getByRole("button", { name: "Link accounts" })); // a double click sends one request
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/tum"));
    expect(calls.filter((c) => c.url === "/api/lti/complete-link")).toHaveLength(1);
    // Done: a later visit signed in asks to switch as usual, never links.
    cleanup();
    calls = [];
    open();
    expect(await screen.findByText("Continue as the TUM Moodle account?")).toBeTruthy();
    expect(calls.map((c) => c.url)).not.toContain("/api/lti/complete-link");
  });

  it("a pending link and whatever session is signed in: never linked, the switch question instead", async () => {
    // Student A's launch left a pending cookie; student B is signed in, no mark.
    answers.redeem = NEEDS_LINK;
    answers.peek = NEEDS_LINK;
    answers["complete-link"] = { status: 200, body: { status: "ok", next: "/tum" } };
    h.auth.isSignedIn = true;
    open();
    expect(await screen.findByText("Continue as the TUM Moodle account?")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Link accounts" })).toBeNull();
    expect(calls.map((c) => c.url)).toEqual(["/api/lti/redeem"]);
    // A mark from before this session was created does not count either.
    cleanup();
    calls = [];
    sessionStorage.setItem(MARK, JSON.stringify({ slug: "tum", at: Date.now() }));
    h.session = { ...h.session, createdAt: new Date(Date.now() - 60_000) };
    open();
    expect(await screen.findByText("Continue as the TUM Moodle account?")).toBeTruthy();
    expect(calls.map((c) => c.url)).not.toContain("/api/lti/complete-link");
    // The SSO page's mark is not the LTI page's.
    cleanup();
    calls = [];
    h.session = { ...h.session, createdAt: new Date(Date.now() + 1000) };
    sessionStorage.setItem("vetta_sso_linking", JSON.stringify({ slug: "tum", at: Date.now() }));
    open();
    expect(await screen.findByText("Continue as the TUM Moodle account?")).toBeTruthy();
  });

  it("needs_link: platform name, the platform's copy, never an account-creation button; a session that appears asks first", async () => {
    answers.redeem = NEEDS_LINK;
    answers["complete-link"] = { status: 200, body: { status: "ok", next: "/tum" } };
    const view = open();
    expect(await screen.findByText("Sign in once to connect your TUM Moodle account with Vetta.")).toBeTruthy();
    expect(screen.getByText("TUM Moodle")).toBeTruthy();
    expect(screen.queryByText(/create my account/)).toBeNull();
    h.auth = { ...h.auth, isSignedIn: true };
    view.rerender(page);
    expect(await screen.findByText(CONFIRM)).toBeTruthy();
    expect(
      screen.getByText("Continue only if both the TUM Moodle account and this Vetta account are yours.")
    ).toBeTruthy();
    expect(calls.map((c) => c.url)).toEqual(["/api/lti/redeem"]);
    fireEvent.click(screen.getByRole("button", { name: "Link accounts" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/lti/complete-link")).toBe(true));
    const link = calls.find((c) => c.url === "/api/lti/complete-link");
    expect(link.init.headers.Authorization).toBe("Bearer jwt-1");
  });

  it("wrong_account: the sign-out-and-retry card, nothing linked, the mark cleared", async () => {
    answers.redeem = NEEDS_LINK;
    answers["complete-link"] = { status: 409, body: { status: "error", error: "wrong_account" } };
    const view = open();
    window.Clerk = { openSignIn: vi.fn() };
    fireEvent.click(await screen.findByRole("button", { name: "Sign in with email" }));
    h.auth = { ...h.auth, isSignedIn: true };
    view.rerender(page);
    fireEvent.click(await screen.findByRole("button", { name: "Link accounts" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Sign in with the Vetta account that uses the email address of your TUM Moodle account."
    );
    expect(sessionStorage.getItem(MARK)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign out and try again" }));
    expect(h.auth.signOut).toHaveBeenCalledWith({ redirectUrl: window.location.href });
    cleanup();
    setLocale("de");
    h.auth = { ...h.auth, isSignedIn: false };
    const again = open();
    await screen.findByText("Melden Sie sich einmal an, um Ihr TUM-Moodle-Konto mit Vetta zu verbinden.");
    h.auth = { ...h.auth, isSignedIn: true };
    again.rerender(page);
    fireEvent.click(await screen.findByRole("button", { name: "Konten verknüpfen" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Melden Sie sich mit dem Vetta-Konto an, das die E-Mail-Adresse Ihres TUM-Moodle-Kontos verwendet."
    );
    expect(screen.getByRole("button", { name: "Abmelden und erneut versuchen" })).toBeTruthy();
  });

  it("Not you? Sign out: links nothing", async () => {
    answers.redeem = NEEDS_LINK;
    const view = open();
    await screen.findByText("Sign in once to connect your TUM Moodle account with Vetta.");
    h.auth = { ...h.auth, isSignedIn: true };
    view.rerender(page);
    fireEvent.click(await screen.findByRole("button", { name: "Not you? Sign out" }));
    expect(h.auth.signOut).toHaveBeenCalledWith({ redirectUrl: window.location.href });
    expect(calls.map((c) => c.url)).not.toContain("/api/lti/complete-link");
  });

  it("signed in with a mark but the server hands back a ticket: the LTI other-account card", async () => {
    sessionStorage.setItem(MARK, JSON.stringify({ slug: "tum", at: Date.now() }));
    h.auth.isSignedIn = true;
    open();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Another account is signed in on this browser. Sign out, then open Vetta from your course again."
    );
    expect(h.create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Sign out and start again" }));
    expect(h.auth.signOut).toHaveBeenCalledWith({ redirectUrl: "/tum" });
  });

  it.each([
    ["state_invalid", "This sign-in has expired. Please start again."],
    ["already_linked", "This learning platform account is already connected to another Vetta account."],
    ["not_member", "This Vetta account is not part of this programme."],
    ["user_has_identity", "Your Vetta account is already connected to another learning platform account."],
    ["not_available", "Vetta is not available from this course right now."],
    ["vetta_sign_in_required", "Sign in to Vetta directly with your account."],
    [
      "email_required",
      "Your learning platform account did not share an email address, so it cannot be connected here. Ask your teacher to check the Vetta tool settings.",
    ],
    ["something_else", "Something went wrong. Please try again in a moment."],
  ])("error %s shows its text and links back to the planner", async (code, text) => {
    answers.redeem = { status: 401, body: { status: "error", error: code } };
    open();
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to sign-in" }).getAttribute("href")).toBe("/tum");
  });

  it("German strings", async () => {
    setLocale("de");
    h.auth.isSignedIn = true;
    open();
    expect(await screen.findByText("Mit dem TUM-Moodle-Konto fortfahren?")).toBeTruthy();
    cleanup();
    h.auth.isSignedIn = false;
    answers.redeem = { status: 200, body: { status: "needs_link", provider: { de: "TUM-Moodle" }, canCreate: false } };
    const view = open();
    expect(
      await screen.findByText("Melden Sie sich einmal an, um Ihr TUM-Moodle-Konto mit Vetta zu verbinden.")
    ).toBeTruthy();
    h.auth = { ...h.auth, isSignedIn: true };
    view.rerender(page);
    expect(await screen.findByText("TUM-Moodle-Konto mit anna@example.com verknüpfen?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Konten verknüpfen" })).toBeTruthy();
    cleanup();
    h.auth = { ...h.auth, isSignedIn: false };
    sessionStorage.clear();
    answers.redeem = { status: 409, body: { status: "error", error: "already_linked" } };
    open();
    expect(
      await screen.findByText("Dieses Lernplattform-Konto ist bereits mit einem anderen Vetta-Konto verknüpft.")
    ).toBeTruthy();
    cleanup();
    answers.redeem = { status: 403, body: { status: "error", error: "vetta_sign_in_required" } };
    open();
    expect(await screen.findByText("Melden Sie sich direkt mit Ihrem Konto bei Vetta an.")).toBeTruthy();
  });
});
