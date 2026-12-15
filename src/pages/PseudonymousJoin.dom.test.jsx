// @vitest-environment jsdom
// /<slug>/join — the ID-account join page
// (docs/plans/2026-09-23-pseudonymous-pilot-accounts.md S6, S9).
//
// Clerk is mocked at the hook seam (useAuth/useSignIn); api/pseudonymous.js and
// /api/tenants are mocked at fetch. Every request body is inspected, so a
// double click or a key in the URL would show up here.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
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
const STORED = `aePlanner.pseudoKey.${SLUG}`;

let tenantBody;
let answers; // action → { status, body }
let calls;

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

beforeEach(() => {
  localStorage.clear();
  h.auth = { isLoaded: true, isSignedIn: false };
  h.create = vi.fn(async () => ({ status: "complete", createdSessionId: "sess_1" }));
  h.setActive = vi.fn(async () => {});
  tenantBody = { slug: SLUG, name: "MSc Design for Interaction", featureFlags: { pseudonymousStudents: true } };
  answers = {
    join: { status: 201, body: { key: KEY, pseudonym: "s-7kq4m9xp" } },
    signin: { status: 200, body: { ticket: "tkt_1" } },
  };
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : undefined });
      if (String(url).startsWith("/api/tenants")) return jsonResponse(200, tenantBody);
      const action = new URL(String(url), "http://x").searchParams.get("action");
      return jsonResponse(answers[action].status, answers[action].body);
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const pseudoCalls = () => calls.filter((c) => c.url.startsWith("/api/pseudonymous"));

function tree() {
  return (
    <MemoryRouter initialEntries={[`/${SLUG}/join`]}>
      <Routes>
        <Route path="/:slug/join" element={<PseudonymousJoin />} />
        <Route path="/:slug" element={<div>Planner here</div>} />
      </Routes>
    </MemoryRouter>
  );
}

function mount() {
  return render(tree());
}

async function joinWithCode() {
  const view = mount();
  fireEvent.change(await screen.findByLabelText("Cohort code"), { target: { value: "abcde-fghjk" } });
  fireEvent.click(screen.getByRole("button", { name: "Create my account" }));
  await screen.findByRole("heading", { name: "Save your personal key" });
  return view;
}

describe("PseudonymousJoin", () => {
  it("renders both panels with 'Keep me signed in' ticked, titled after the programme", async () => {
    mount();
    expect(await screen.findByRole("heading", { name: "Vetta for MSc Design for Interaction" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "New here?" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Already have a key?" })).toBeTruthy();
    const boxes = screen.getAllByRole("checkbox", { name: /Keep me signed in on this device/ });
    expect(boxes).toHaveLength(2);
    expect(boxes.every((b) => b.checked)).toBe(true);
  });

  it("join shows the key, blocks Continue until 'saved' is ticked, then signs in with the key", async () => {
    await joinWithCode();
    expect(pseudoCalls()[0]).toEqual({
      url: `/api/pseudonymous?action=join&tenant=${SLUG}`,
      body: { code: "ABCDEFGHJK" },
    });
    // Ticked by default → stored at once, before any sign-in.
    expect(localStorage.getItem(STORED)).toBe(KEY);
    const cont = screen.getByRole("button", { name: "Continue to the planner" });
    expect(cont.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "I have saved my key" }));
    expect(cont.disabled).toBe(false);
    fireEvent.click(cont);
    await screen.findByText("Planner here");
    expect(pseudoCalls()[1].url).toBe(`/api/pseudonymous?action=signin&tenant=${SLUG}`);
    expect(h.create).toHaveBeenCalledWith({ strategy: "ticket", ticket: "tkt_1" });
    expect(h.setActive).toHaveBeenCalledWith({ session: "sess_1" });
    // No secret ever travels in a URL.
    expect(calls.some((c) => c.url.includes("ABCD") || c.url.includes("ABCDE"))).toBe(false);
  });

  it("keeps the key on screen when useAuth flips to signed-in during the key phase", async () => {
    const view = await joinWithCode();
    h.auth = { isLoaded: true, isSignedIn: true };
    view.rerender(tree());
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByRole("heading", { name: "Save your personal key" })).toBeTruthy();
    expect(screen.queryByText("Planner here")).toBeNull();
    expect(screen.getByDisplayValue(KEY)).toBeTruthy();
  });

  it("a stored key signs in automatically, without the form", async () => {
    localStorage.setItem(STORED, KEY);
    mount();
    await screen.findByText("Planner here");
    expect(pseudoCalls()).toEqual([{ url: `/api/pseudonymous?action=signin&tenant=${SLUG}`, body: { key: KEY } }]);
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it("a stored key our server rejects (401) is removed and the form shown", async () => {
    localStorage.setItem(STORED, KEY);
    answers.signin = { status: 401, body: { error: "key_invalid" } };
    mount();
    await screen.findByRole("heading", { name: "New here?" });
    expect(localStorage.getItem(STORED)).toBeNull();
    expect(h.create).not.toHaveBeenCalled();
  });

  it("Clerk 429 → retries after 2, 4 and 8 s, then the busy-network message, key still on screen", async () => {
    const tooMany = Object.assign(new Error("rate"), { status: 429 });
    h.create = vi.fn(async () => {
      throw tooMany;
    });
    await joinWithCode();
    fireEvent.click(screen.getByRole("checkbox", { name: "I have saved my key" }));
    // Fake timers only from here: testing-library polling needs the real ones.
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    fireEvent.click(screen.getByRole("button", { name: "Continue to the planner" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("Signing you in…")).toBeTruthy();
    for (const ms of [2000, 4000, 8000]) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    }
    expect(
      screen.getByText("Many people are signing in from this network. Wait a minute, then press Continue again.")
    ).toBeTruthy();
    expect(h.create).toHaveBeenCalledTimes(4);
    expect(screen.getByRole("heading", { name: "Save your personal key" })).toBeTruthy();
  });

  it("an unflagged tenant shows the disabled message and never offers the form", async () => {
    tenantBody = { slug: SLUG, name: "TU Delft", featureFlags: {} };
    mount();
    expect(await screen.findByText("ID accounts aren't enabled for this programme")).toBeTruthy();
    expect(screen.queryByLabelText("Cohort code")).toBeNull();
    expect(pseudoCalls()).toHaveLength(0);
  });

  it("a double click on 'Create my account' sends one request", async () => {
    mount();
    fireEvent.change(await screen.findByLabelText("Cohort code"), { target: { value: "ABCDE-FGHJK" } });
    const btn = screen.getByRole("button", { name: "Create my account" });
    fireEvent.click(btn);
    fireEvent.click(btn);
    await screen.findByRole("heading", { name: "Save your personal key" });
    expect(pseudoCalls()).toHaveLength(1);
  });
});

describe("PseudonymousJoin — wrong code", () => {
  it("shows the code error and stays on the form", async () => {
    answers.join = { status: 403, body: { error: "code_invalid" } };
    mount();
    fireEvent.change(await screen.findByLabelText("Cohort code"), { target: { value: "ABCDE-FGHJK" } });
    fireEvent.click(screen.getByRole("button", { name: "Create my account" }));
    await waitFor(() => expect(screen.getByText("That code doesn't work. Check it on your course page.")).toBeTruthy());
    expect(localStorage.getItem(STORED)).toBeNull();
  });
});
