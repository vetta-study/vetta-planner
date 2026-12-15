// @vitest-environment jsdom
// /<slug>/sso/complete (docs/plans/2026-10-04-university-login-spec.md §8.6, §9).
// Clerk mocked at the hook seam (useAuth/useSignIn); /api/sso/* at fetch. The
// ticket travels only in a response body and into signIn.create, never a URL.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  auth: null,
  session: null,
  create: null,
  setActive: null,
}));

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
import SsoComplete from "./SsoComplete.jsx";

let answers;
let calls;

beforeEach(() => {
  setLocale("en");
  h.auth = { isLoaded: true, isSignedIn: false, getToken: vi.fn(async () => "jwt-1"), signOut: vi.fn() };
  h.session = {
    createdAt: new Date(Date.now() + 1000),
    user: { primaryEmailAddress: { emailAddress: "anna@example.com" } },
  };
  h.create = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_1" }));
  h.setActive = vi.fn(async () => {});
  answers = { redeem: { status: 200, body: { status: "ok", ticket: "tkt_1", next: "/tum/guide/MW1" } } };
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const action = String(url).replace("/api/sso/", "");
      calls.push({ action, init });
      const a = answers[action] ?? { status: 410, body: { status: "error", error: "state_invalid" } };
      return { ok: a.status < 300, status: a.status, json: async () => a.body };
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  delete window.Clerk;
  setLocale("en");
});

function Where() {
  const l = useLocation();
  return <div data-testid="where">{l.pathname}</div>;
}

function open(path = "/tum/sso/complete") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/:slug/sso/complete" element={<SsoComplete />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>
  );
}

describe("signing in", () => {
  it("redeems once, signs in with the ticket strategy, and goes to the stored destination", async () => {
    open();
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/tum/guide/MW1"));
    expect(h.create).toHaveBeenCalledWith({ strategy: "ticket", ticket: "tkt_1" });
    expect(h.setActive).toHaveBeenCalledWith({ session: "sess_1" });
    expect(calls.map((c) => c.action)).toEqual(["redeem"]);
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.headers["Content-Type"]).toBe("application/json");
  });

  it("a destination outside this tenant falls back to the planner", async () => {
    answers.redeem.body.next = "//evil.example/x";
    open();
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/tum"));
  });

  it("signed in already: signs out back to this page first, without redeeming", async () => {
    h.auth.isSignedIn = true;
    open();
    await waitFor(() => expect(h.auth.signOut).toHaveBeenCalledWith({ redirectUrl: window.location.href }));
    expect(calls).toEqual([]);
  });

  it("an expired hand-off shows the expiry message and a way back", async () => {
    answers.redeem = { status: 410, body: { status: "error", error: "state_invalid" } };
    open();
    expect(await screen.findByText("This sign-in has expired. Please start again.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to sign-in" }).getAttribute("href")).toBe("/tum/login");
  });

  it("a platform owner: redeem refuses, the page sends them to sign in to Vetta directly (EN + DE)", async () => {
    answers.redeem = { status: 403, body: { status: "error", error: "vetta_sign_in_required" } };
    open();
    expect((await screen.findByRole("alert")).textContent).toBe("Sign in to Vetta directly with your account.");
    expect(h.create).not.toHaveBeenCalled();
    cleanup();
    setLocale("de");
    open();
    expect((await screen.findByRole("alert")).textContent).toBe("Melden Sie sich direkt mit Ihrem Konto bei Vetta an.");
  });

  it("account_gone from redeem", async () => {
    answers.redeem = { status: 410, body: { status: "error", error: "account_gone" } };
    open();
    expect(await screen.findByText("This account no longer exists.")).toBeTruthy();
  });
});

describe("error codes from the ACS redirect", () => {
  const cases = [
    [
      "state_invalid",
      "This sign-in has expired. Please start again.",
      "Dieser Anmeldevorgang ist abgelaufen. Bitte beginnen Sie erneut.",
    ],
    [
      "attribute_missing",
      "Your university did not send the information Vetta needs to sign you in.",
      "Ihre Hochschule hat die für die Anmeldung erforderlichen Angaben nicht übermittelt.",
    ],
    [
      "already_linked",
      "This university login is already connected to another Vetta account.",
      "Dieses Hochschulkonto ist bereits mit einem anderen Vetta-Konto verknüpft.",
    ],
    [
      "not_available",
      "University sign-in is not available for this programme.",
      "Die Anmeldung über die Hochschule ist für diesen Studiengang nicht verfügbar.",
    ],
    ["account_gone", "This account no longer exists.", "Dieses Konto existiert nicht mehr."],
    [
      "response_invalid",
      "Something went wrong. Please try again in a moment.",
      "Etwas ist schiefgelaufen. Bitte versuchen Sie es in Kürze erneut.",
    ],
    [
      "<script>",
      "Something went wrong. Please try again in a moment.",
      "Etwas ist schiefgelaufen. Bitte versuchen Sie es in Kürze erneut.",
    ],
  ];
  for (const [code, en, de] of cases) {
    it(`${code}: English and German, no request, never the raw code`, async () => {
      open(`/tum/sso/complete?error=${encodeURIComponent(code)}`);
      expect(screen.getByRole("alert").textContent).toBe(en);
      cleanup();
      setLocale("de");
      open(`/tum/sso/complete?error=${encodeURIComponent(code)}`);
      expect(screen.getByRole("alert").textContent).toBe(de);
      expect(calls).toEqual([]);
    });
  }
});

describe("needs_link", () => {
  beforeEach(() => {
    answers.redeem = {
      status: 200,
      body: { status: "needs_link", provider: { en: "TUM ID", de: "TUM-Kennung" }, canCreate: false },
    };
  });

  it("asks to sign in by email once; no create option unless the server allows it", async () => {
    open();
    expect(await screen.findByText("Do you already have a Vetta account?")).toBeTruthy();
    expect(screen.getByText("Sign in with email once to connect it. Your plans stay where they are.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "I'm new to Vetta — create my account" })).toBeNull();
    window.Clerk = { openSignIn: vi.fn() };
    fireEvent.click(screen.getByRole("button", { name: "Sign in with email" }));
    // A redirect-based sign-in comes back to this page, not the app's default.
    expect(window.Clerk.openSignIn).toHaveBeenCalledWith({ forceRedirectUrl: window.location.href });
  });

  const MARK = "vetta_sso_linking";
  const rerender = (view) =>
    view.rerender(
      <MemoryRouter initialEntries={["/tum/sso/complete"]}>
        <Routes>
          <Route path="/:slug/sso/complete" element={<SsoComplete />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    );
  // Names both sides: which university login, which Vetta account.
  const CONFIRM = "Link TUM ID to anna@example.com?";
  const CAUTION = "Continue only if both the university login and this Vetta account are yours.";

  it("a session that appears (Clerk's dialog, or another tab) never links by itself: it asks first", async () => {
    answers["complete-link"] = { status: 200, body: { status: "ok", next: "/tum/guide" } };
    const view = open();
    await screen.findByText("Do you already have a Vetta account?");
    h.auth = { ...h.auth, isSignedIn: true };
    rerender(view);
    expect(await screen.findByText(CONFIRM)).toBeTruthy();
    expect(screen.getByText(CAUTION)).toBeTruthy();
    expect(calls.map((c) => c.action)).toEqual(["redeem"]);

    fireEvent.click(screen.getByRole("button", { name: "Link accounts" }));
    fireEvent.click(screen.getByRole("button", { name: "Link accounts" })); // a double click sends one request
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/tum/guide"));
    expect(calls.filter((c) => c.action === "complete-link")).toHaveLength(1);
    expect(calls.find((c) => c.action === "complete-link").init.headers.Authorization).toBe("Bearer jwt-1");
  });

  it("without a provider label the confirmation still names the account", async () => {
    answers.redeem.body.provider = {};
    const view = open();
    await screen.findByText("Do you already have a Vetta account?");
    h.auth = { ...h.auth, isSignedIn: true };
    rerender(view);
    expect(await screen.findByText("Link your university login to anna@example.com?")).toBeTruthy();
  });

  it("Not you? Sign out: signs out back to this page, links nothing, clears the mark", async () => {
    const view = open();
    window.Clerk = { openSignIn: vi.fn() };
    fireEvent.click(await screen.findByRole("button", { name: "Sign in with email" }));
    expect(window.sessionStorage.getItem(MARK)).not.toBeNull();
    h.auth = { ...h.auth, isSignedIn: true };
    rerender(view);
    fireEvent.click(await screen.findByRole("button", { name: "Not you? Sign out" }));
    expect(h.auth.signOut).toHaveBeenCalledWith({ redirectUrl: window.location.href });
    expect(calls.map((c) => c.action)).not.toContain("complete-link");
    expect(window.sessionStorage.getItem(MARK)).toBeNull();
  });

  it("back from Clerk's sign-in after a full reload: keeps the new session, consumes the mark, asks first", async () => {
    answers["complete-link"] = { status: 200, body: { status: "ok", next: "/tum/guide" } };
    open();
    window.Clerk = { openSignIn: vi.fn() };
    fireEvent.click(await screen.findByRole("button", { name: "Sign in with email" }));
    cleanup(); // the reload

    h.auth = { ...h.auth, isSignedIn: true };
    open();
    expect(await screen.findByText(CONFIRM)).toBeTruthy();
    expect(h.auth.signOut).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(MARK)).toBeNull(); // read once
    expect(calls.map((c) => c.action)).toEqual(["redeem", "redeem"]);
    fireEvent.click(screen.getByRole("button", { name: "Link accounts" }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/tum/guide"));
  });

  it("a session created before the mark is not the one the student just made: signs out first", async () => {
    window.sessionStorage.setItem(MARK, JSON.stringify({ slug: "tum", at: Date.now() }));
    h.session = { ...h.session, createdAt: new Date(Date.now() - 60_000) };
    h.auth.isSignedIn = true;
    open();
    await waitFor(() => expect(h.auth.signOut).toHaveBeenCalledWith({ redirectUrl: window.location.href }));
    expect(calls).toEqual([]);
    expect(window.sessionStorage.getItem(MARK)).toBeNull();
  });

  it("a linking mark from another programme or past the pending lifetime still signs out first", async () => {
    h.auth.isSignedIn = true;
    window.sessionStorage.setItem(MARK, JSON.stringify({ slug: "other", at: Date.now() }));
    open();
    await waitFor(() => expect(h.auth.signOut).toHaveBeenCalledTimes(1));
    cleanup();
    window.sessionStorage.setItem(MARK, JSON.stringify({ slug: "tum", at: Date.now() - 16 * 60_000 }));
    open();
    await waitFor(() => expect(h.auth.signOut).toHaveBeenCalledTimes(2));
    expect(calls).toEqual([]);
  });

  it("signed in with a mark but the server hands back a ticket: asks to sign out and start again", async () => {
    window.sessionStorage.setItem(MARK, JSON.stringify({ slug: "tum", at: Date.now() }));
    h.auth.isSignedIn = true;
    answers.redeem = { status: 200, body: { status: "ok", ticket: "tkt_1", next: "/tum" } };
    open();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Another account is signed in on this browser. Sign out, then sign in with your university again."
    );
    expect(h.create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Sign out and start again" }));
    expect(h.auth.signOut).toHaveBeenCalledWith({ redirectUrl: "/tum/login" });
  });

  it("the mark is cleared when linking fails and when the student creates an account instead", async () => {
    answers["complete-link"] = { status: 409, body: { status: "error", error: "already_linked" } };
    const view = open();
    window.Clerk = { openSignIn: vi.fn() };
    fireEvent.click(await screen.findByRole("button", { name: "Sign in with email" }));
    h.auth = { ...h.auth, isSignedIn: true };
    rerender(view);
    fireEvent.click(await screen.findByRole("button", { name: "Link accounts" }));
    expect(
      await screen.findByText("This university login is already connected to another Vetta account.")
    ).toBeTruthy();
    expect(window.sessionStorage.getItem(MARK)).toBeNull();
    cleanup();

    h.auth = { ...h.auth, isSignedIn: false };
    answers.redeem.body.canCreate = true;
    answers["create-from-pending"] = { status: 200, body: { status: "ok", ticket: "tkt_new", next: "/tum" } };
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Sign in with email" }));
    fireEvent.click(screen.getByRole("button", { name: "I'm new to Vetta — create my account" }));
    expect(window.sessionStorage.getItem(MARK)).toBeNull();
  });

  it("signed in with the wrong Vetta account: asks to sign out and retry with the right one, keeps nothing stale", async () => {
    answers["complete-link"] = { status: 409, body: { status: "error", error: "wrong_account" } };
    const view = open();
    window.Clerk = { openSignIn: vi.fn() };
    fireEvent.click(await screen.findByRole("button", { name: "Sign in with email" }));
    h.auth = { ...h.auth, isSignedIn: true };
    rerender(view);
    fireEvent.click(await screen.findByRole("button", { name: "Link accounts" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Sign in with the Vetta account that uses your university address."
    );
    expect(window.sessionStorage.getItem(MARK)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign out and try again" }));
    // Back to this page: the pending cookie was not consumed, so the card offers email sign-in again.
    expect(h.auth.signOut).toHaveBeenCalledWith({ redirectUrl: window.location.href });
  });

  it("German: the confirmation and the other-account card", async () => {
    setLocale("de");
    const view = open();
    await screen.findByText("Haben Sie bereits ein Vetta-Konto?");
    h.auth = { ...h.auth, isSignedIn: true };
    rerender(view);
    expect(await screen.findByText("TUM-Kennung mit anna@example.com verknüpfen?")).toBeTruthy();
    expect(
      screen.getByText("Fahren Sie nur fort, wenn sowohl das Hochschulkonto als auch dieses Vetta-Konto Ihnen gehören.")
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Konten verknüpfen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Nicht Sie? Abmelden" })).toBeTruthy();
    cleanup();
    window.sessionStorage.setItem(MARK, JSON.stringify({ slug: "tum", at: Date.now() }));
    answers.redeem = { status: 200, body: { status: "ok", ticket: "tkt_1", next: "/tum" } };
    open();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "In diesem Browser ist ein anderes Konto angemeldet. Melden Sie sich ab und danach erneut über Ihre Hochschule an."
    );
    expect(screen.getByRole("button", { name: "Abmelden und neu beginnen" })).toBeTruthy();
    cleanup();
    window.sessionStorage.clear();
    answers.redeem = {
      status: 200,
      body: { status: "needs_link", provider: { en: "TUM ID", de: "TUM-Kennung" }, canCreate: false },
    };
    answers["complete-link"] = { status: 409, body: { status: "error", error: "wrong_account" } };
    h.auth = { ...h.auth, isSignedIn: false };
    const v2 = open();
    await screen.findByText("Haben Sie bereits ein Vetta-Konto?");
    h.auth = { ...h.auth, isSignedIn: true };
    rerender(v2);
    fireEvent.click(await screen.findByRole("button", { name: "Konten verknüpfen" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Melden Sie sich mit dem Vetta-Konto an, das Ihre Hochschul-E-Mail-Adresse verwendet."
    );
    expect(screen.getByRole("button", { name: "Abmelden und erneut versuchen" })).toBeTruthy();
  });

  it("canCreate: creates the account and signs in with the returned ticket", async () => {
    answers.redeem.body.canCreate = true;
    answers["create-from-pending"] = { status: 200, body: { status: "ok", ticket: "tkt_new", next: "/tum" } };
    open();
    fireEvent.click(await screen.findByRole("button", { name: "I'm new to Vetta — create my account" }));
    await waitFor(() => expect(h.create).toHaveBeenCalledWith({ strategy: "ticket", ticket: "tkt_new" }));
    expect(calls.filter((c) => c.action === "create-from-pending")).toHaveLength(1);
  });

  it("German", async () => {
    setLocale("de");
    open();
    expect(await screen.findByText("Haben Sie bereits ein Vetta-Konto?")).toBeTruthy();
    expect(screen.getByText("TUM-Kennung")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mit E-Mail-Adresse anmelden" })).toBeTruthy();
  });
});
