// @vitest-environment jsdom
// ENG-3: AdminGuard/OwnerGuard (src/routeGuards.jsx) must reject a
// signed-in-but-wrong-role user BEFORE the admin/owner Outlet ever mounts —
// previously (main.jsx's old inline AdminGuard) they only checked
// `isSignedIn`, so any signed-in non-admin got the full admin console shell
// plus a 403 ErrorBanner rendered inside it. These tests assert: (1) a
// denied user is redirected and admin/owner markup never appears, even
// transiently while the check is in flight, and (2) an allowed user still
// reaches the Outlet.
//
// routeGuards.jsx reads CLERK_KEY from import.meta.env at module-evaluation
// time, and main.jsx (which this module was extracted from) unconditionally
// calls ReactDOM.createRoot(document.getElementById("root")).render(...) —
// so the module under test must be dynamically imported AFTER vi.stubEnv
// sets VITE_CLERK_PUBLISHABLE_KEY, not statically imported at the top of
// this file (a static import evaluates before any of this file's own
// top-level code runs).
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  authState: { isSignedIn: true, isLoaded: true, getToken: vi.fn(async () => "test-token") },
  // SignInGuard reads the signed-in email (no network: Clerk already holds it).
  userState: { user: null },
}));

vi.mock("@clerk/clerk-react", () => ({
  useAuth: () => h.authState,
  useUser: () => h.userState,
  // Real RedirectToSignIn calls Clerk's hosted redirect; stub with a marker
  // so tests can assert this branch was hit without a real Clerk instance.
  RedirectToSignIn: () => <div>Redirecting to sign-in</div>,
}));

// The pilot branch is exercised with a made-up slug, so these tests do not
// depend on which real tenant is on PSEUDONYMOUS_SLUGS.
vi.mock("./lib/pseudonymous.js", async (importOriginal) => ({
  ...(await importOriginal()),
  isPseudonymousSlug: (slug) => slug === "pilot-x" || slug === "both-x" || slug === "demo-pilot-x",
}));

// Public planner: "demo-x" is only public; "demo-pilot-x" is also an ID-account
// tenant, the shape tudelft-ide has.
vi.mock("./lib/publicPlanner.js", async (importOriginal) => ({
  ...(await importOriginal()),
  isPublicPlannerSlug: (slug) => slug === "demo-x" || slug === "demo-pilot-x",
}));

// University login (spec §9): a made-up slug stands for a go-live, since the
// real SSO_SLUGS is empty; "both-x" is on both lists (an ID-account tenant with SSO).
vi.mock("./lib/sso.js", async (importOriginal) => ({
  ...(await importOriginal()),
  isSsoSlug: (slug) => slug === "sso-x" || slug === "both-x",
}));

let AdminGuard;
let OwnerGuard;
let SignInGuard;

beforeAll(async () => {
  vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "pk_test_dummy");
  ({ AdminGuard, OwnerGuard, SignInGuard } = await import("./routeGuards.jsx"));
});

beforeEach(() => {
  h.authState.isSignedIn = true;
  h.authState.isLoaded = true;
  h.authState.getToken = vi.fn(async () => "test-token");
  h.userState = { user: null };
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// A promise the test controls, so it can assert the render that happens
// *before* the fetch resolves (must be spinner-only, never admin/owner chrome).
function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("AdminGuard", () => {
  function renderAdminTree(initialEntry = "/admin/tum") {
    return render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route element={<AdminGuard />}>
            <Route path="/admin/:slug" element={<div>Admin Console</div>} />
          </Route>
          <Route path="/tum" element={<div>Planner Home</div>} />
          <Route path="/" element={<div>Safe Fallback</div>} />
        </Routes>
      </MemoryRouter>
    );
  }

  it("redirects a signed-in non-admin to the tenant planner, never rendering admin markup", async () => {
    fetch.mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "Admin access required" }) });

    renderAdminTree();

    // Immediately after mount (fetch not yet resolved): no admin chrome.
    expect(screen.queryByText("Admin Console")).toBeNull();

    await waitFor(() => expect(screen.getByText("Planner Home")).toBeTruthy());
    expect(screen.queryByText("Admin Console")).toBeNull();

    // Asked the server's actual admin gate — not a client-invented role source.
    expect(fetch).toHaveBeenCalledWith(
      "/api/admin/whoami?tenant=tum",
      expect.objectContaining({ headers: { Authorization: "Bearer test-token" } })
    );
  });

  it("denies a malformed slug to a fixed fallback, never interpolating it into Navigate (OPEN-12)", async () => {
    fetch.mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "Admin access required" }) });

    // A backslash-prefixed segment is what CVE-2025-68470/GHSA-wrjc-x8rr-h8h6
    // exploits — react-router's <Navigate> can treat it as protocol-relative.
    renderAdminTree("/admin/%5Cevil.example");

    await waitFor(() => expect(screen.getByText("Safe Fallback")).toBeTruthy());
    expect(screen.queryByText("Admin Console")).toBeNull();
  });

  it("never shows admin markup while the role check is still in flight", async () => {
    const { promise, resolve } = deferred();
    fetch.mockReturnValue(promise);

    renderAdminTree();

    expect(screen.queryByText("Admin Console")).toBeNull();
    expect(screen.getByText("Loading…")).toBeTruthy();

    resolve({ ok: true, status: 200, json: async () => ({ role: "admin", isOwner: false, tenant: "tum" }) });
    await waitFor(() => expect(screen.getByText("Admin Console")).toBeTruthy());
  });

  it("renders the admin route for a signed-in admin", async () => {
    fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ tenant: { slug: "tum" } }) });

    renderAdminTree();

    await waitFor(() => expect(screen.getByText("Admin Console")).toBeTruthy());
    expect(screen.queryByText("Planner Home")).toBeNull();
  });

  it("redirects to sign-in without calling the admin API when not signed in", async () => {
    h.authState.isSignedIn = false;

    renderAdminTree();

    await waitFor(() => expect(screen.getByText("Redirecting to sign-in")).toBeTruthy());
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("OwnerGuard", () => {
  function renderOwnerTree() {
    return render(
      <MemoryRouter initialEntries={["/owner"]}>
        <Routes>
          <Route element={<OwnerGuard />}>
            <Route path="/owner" element={<div>Owner Command Center</div>} />
          </Route>
          <Route path="/" element={<div>Planner Home</div>} />
        </Routes>
      </MemoryRouter>
    );
  }

  it("redirects a signed-in non-owner to the planner, never rendering owner markup", async () => {
    fetch.mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "Owner access required" }) });

    renderOwnerTree();

    expect(screen.queryByText("Owner Command Center")).toBeNull();
    await waitFor(() => expect(screen.getByText("Planner Home")).toBeTruthy());
    expect(screen.queryByText("Owner Command Center")).toBeNull();

    expect(fetch).toHaveBeenCalledWith(
      "/api/owner/overview",
      expect.objectContaining({ headers: { Authorization: "Bearer test-token" } })
    );
  });

  it("renders the owner route for a signed-in platform owner", async () => {
    fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });

    renderOwnerTree();

    await waitFor(() => expect(screen.getByText("Owner Command Center")).toBeTruthy());
    expect(screen.queryByText("Planner Home")).toBeNull();
  });
});

// SignInGuard (moved from main.jsx, ID-account routing added — spec S6). The
// TUM cases are the zero-change proof: no network request before the
// signed-out redirect, the same RedirectToSignIn as before, and a signed-in
// normal account reaches the planner without anything read or signed out.
describe("SignInGuard", () => {
  const ID_EMAIL = "s-7kq4m9xp@anon.vetta.study";

  function renderPlannerTree(path) {
    // getActiveTenantSlug reads window.location, the router reads its entries.
    window.history.pushState({}, "", path);
    return render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<SignInGuard />}>
            <Route path="/:tenant/*" element={<div>Planner Home</div>} />
          </Route>
          <Route path="/:slug/join" element={<div>Join Page</div>} />
        </Routes>
      </MemoryRouter>
    );
  }

  afterEach(() => {
    localStorage.clear();
    // biome-ignore lint/suspicious/noDocumentCookie: test clean-up of the session cookie the guard reads.
    document.cookie = "ae_pseudo_alive=; Path=/; Max-Age=0";
    delete window.Clerk;
    window.history.pushState({}, "", "/");
  });

  it("signed out on /tum: RedirectToSignIn exactly as before, with no network request", () => {
    h.authState.isSignedIn = false;
    renderPlannerTree("/tum");
    expect(screen.getByText("Redirecting to sign-in")).toBeTruthy();
    expect(screen.queryByText("Planner Home")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("signed out on a listed pilot slug: straight to /<slug>/join, with no network request", () => {
    h.authState.isSignedIn = false;
    renderPlannerTree("/pilot-x");
    expect(screen.getByText("Join Page")).toBeTruthy();
    expect(screen.queryByText("Redirecting to sign-in")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  // 06-spec S-15 / AC-30: a guide link keeps its destination through the join
  // page; a planner URL gets none, so that redirect is byte-identical.
  function renderWithJoinLocation(path) {
    window.history.pushState({}, "", path);
    function JoinProbe() {
      const loc = useLocation();
      return <div data-testid="join-at">{loc.pathname + loc.search}</div>;
    }
    return render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<SignInGuard />}>
            <Route path="/:tenant/guide/*" element={<div>Guide Home</div>} />
            <Route path="/:tenant/*" element={<div>Planner Home</div>} />
          </Route>
          <Route path="/:slug/join" element={<JoinProbe />} />
        </Routes>
      </MemoryRouter>
    );
  }

  function renderWithLoginLocation(path) {
    window.history.pushState({}, "", path);
    function Probe() {
      const loc = useLocation();
      return <div data-testid="at">{loc.pathname + loc.search}</div>;
    }
    return render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<SignInGuard />}>
            <Route path="/:tenant/guide/*" element={<div>Guide Home</div>} />
            <Route path="/:tenant/*" element={<div>Planner Home</div>} />
          </Route>
          <Route path="/:slug/login" element={<Probe />} />
          <Route path="/:slug/join" element={<Probe />} />
        </Routes>
      </MemoryRouter>
    );
  }

  it("signed out on an SSO slug: its login page, with no network request", () => {
    h.authState.isSignedIn = false;
    renderWithLoginLocation("/sso-x");
    expect(screen.getByTestId("at").textContent).toBe("/sso-x/login");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("signed out on an SSO slug's guide course: login page carries ?next= back to it", () => {
    h.authState.isSignedIn = false;
    renderWithLoginLocation("/sso-x/guide/course/MW1234");
    expect(screen.getByTestId("at").textContent).toBe("/sso-x/login?next=%2Fsso-x%2Fguide%2Fcourse%2FMW1234");
  });

  it("a slug on both lists goes to the login page (the join page is one link away there)", () => {
    h.authState.isSignedIn = false;
    renderWithLoginLocation("/both-x");
    expect(screen.getByTestId("at").textContent).toBe("/both-x/login");
  });

  it("the shipped SSO_SLUGS list is empty: nobody is routed to a login page yet", async () => {
    const { isSsoSlug } = await vi.importActual("./lib/sso.js");
    for (const slug of ["tum", "tum-sandbox", "tudelft", "tudelft-ide"]) expect(isSsoSlug(slug)).toBe(false);
  });

  it("signed out on a pilot guide course: join page carries ?next= back to it", () => {
    h.authState.isSignedIn = false;
    renderWithJoinLocation("/pilot-x/guide/course/IDEM305");
    expect(screen.getByTestId("join-at").textContent).toBe("/pilot-x/join?next=%2Fpilot-x%2Fguide%2Fcourse%2FIDEM305");
  });

  it("signed out on the pilot planner: join page with no next", () => {
    h.authState.isSignedIn = false;
    renderWithJoinLocation("/pilot-x");
    expect(screen.getByTestId("join-at").textContent).toBe("/pilot-x/join");
  });

  it("signed out on a pilot non-guide deep path: join page with no next", () => {
    h.authState.isSignedIn = false;
    renderWithJoinLocation("/pilot-x/timetable?x=1");
    expect(screen.getByTestId("join-at").textContent).toBe("/pilot-x/join");
  });

  it("signed out on a public demo slug: the planner renders, with no network request", () => {
    h.authState.isSignedIn = false;
    renderPlannerTree("/demo-x");
    expect(screen.getByText("Planner Home")).toBeTruthy();
    expect(screen.queryByText("Redirecting to sign-in")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("signed out on a public demo that is also an ID-account tenant: planner, not the join page", () => {
    h.authState.isSignedIn = false;
    renderPlannerTree("/demo-pilot-x?demo=1");
    expect(screen.getByText("Planner Home")).toBeTruthy();
    expect(screen.queryByText("Join Page")).toBeNull();
  });

  it("signed out on a public demo's study guide: still sent to sign-in or join", () => {
    h.authState.isSignedIn = false;
    renderPlannerTree("/demo-x/guide");
    expect(screen.getByText("Redirecting to sign-in")).toBeTruthy();
    window.history.pushState({}, "", "/");
    cleanup();
    renderWithJoinLocation("/demo-pilot-x/guide/course/IDEM305");
    expect(screen.getByTestId("join-at").textContent).toBe(
      "/demo-pilot-x/join?next=%2Fdemo-pilot-x%2Fguide%2Fcourse%2FIDEM305"
    );
  });

  it("the shipped public planner list holds tudelft-ide and no live tenant", async () => {
    const { isPublicPlannerSlug } = await vi.importActual("./lib/publicPlanner.js");
    expect(isPublicPlannerSlug("tudelft-ide")).toBe(true);
    for (const slug of ["tum", "tum-sandbox", "tudelft"]) expect(isPublicPlannerSlug(slug)).toBe(false);
  });

  it("signed in with a normal account on a public demo: the planner, as a local-only public visitor", async () => {
    const { isPublicVisitor } = await import("./lib/publicPlanner.js");
    h.userState = { user: { id: "user_1", primaryEmailAddress: { emailAddress: "alice@tum.de" } } };
    renderPlannerTree("/demo-pilot-x");
    expect(screen.getByText("Planner Home")).toBeTruthy();
    expect(isPublicVisitor()).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("signed in with an ID account on a public demo: the normal signed-in path, not a public visitor", async () => {
    const { isPublicVisitor } = await import("./lib/publicPlanner.js");
    h.userState = { user: { id: "user_1", primaryEmailAddress: { emailAddress: ID_EMAIL } } };
    renderPlannerTree("/demo-pilot-x");
    expect(screen.getByText("Planner Home")).toBeTruthy();
    expect(isPublicVisitor()).toBe(false);
  });

  it("signed in with a normal account on /tum: not a public visitor", async () => {
    const { isPublicVisitor } = await import("./lib/publicPlanner.js");
    h.userState = { user: { id: "user_1", primaryEmailAddress: { emailAddress: "alice@tum.de" } } };
    renderPlannerTree("/tum");
    expect(isPublicVisitor()).toBe(false);
  });

  it("signed out on /tum/guide: the same RedirectToSignIn as /tum", () => {
    h.authState.isSignedIn = false;
    renderWithJoinLocation("/tum/guide/course/X");
    expect(screen.getByText("Redirecting to sign-in")).toBeTruthy();
    expect(screen.queryByTestId("join-at")).toBeNull();
  });

  it("signed in on /tum: the planner, no request, no sign-out", () => {
    const signOut = vi.fn();
    window.Clerk = { signOut };
    h.userState = { user: { id: "user_1", primaryEmailAddress: { emailAddress: "alice@tum.de" } } };
    // Even a stray ephemeral marker is ignored for a normal account.
    localStorage.setItem("aePlanner.pseudoEphemeral.tum", "1");
    renderPlannerTree("/tum");
    expect(screen.getByText("Planner Home")).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("signed in but the Clerk user not loaded yet: loading, never the planner", () => {
    h.userState = { user: null };
    renderPlannerTree("/tum");
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByText("Planner Home")).toBeNull();
  });

  it("ID account, 'Keep me signed in' unticked, browser restarted (no cookie): signed out to the join page", async () => {
    const signOut = vi.fn(async () => {});
    window.Clerk = { signOut };
    h.userState = { user: { id: "user_1", primaryEmailAddress: { emailAddress: ID_EMAIL } } };
    localStorage.setItem("aePlanner.pseudoEphemeral.pilot-x", "1");
    localStorage.setItem("aePlanner.pseudoKey.pilot-x", "ABCD-EFGH-JKMN-PQRS-TVWX");
    renderPlannerTree("/pilot-x");
    expect(screen.queryByText("Planner Home")).toBeNull();
    await waitFor(() => expect(signOut).toHaveBeenCalledWith({ redirectUrl: "/pilot-x/join" }));
    expect(localStorage.getItem("aePlanner.pseudoEphemeral.pilot-x")).toBeNull();
    expect(localStorage.getItem("aePlanner.pseudoKey.pilot-x")).toBeNull();
  });

  it("ID account sign-out also removes the plan left on the device", async () => {
    const signOut = vi.fn(async () => {});
    window.Clerk = { signOut };
    h.userState = { user: { id: "user_1", primaryEmailAddress: { emailAddress: ID_EMAIL } } };
    localStorage.setItem("aePlanner.pseudoEphemeral.pilot-x", "1");
    localStorage.setItem("aePlanner.pilot-x.v1", JSON.stringify({ planA: [{ code: "X" }] }));
    renderPlannerTree("/pilot-x");
    await waitFor(() => expect(signOut).toHaveBeenCalled());
    expect(localStorage.getItem("aePlanner.pilot-x.v1")).toBeNull();
  });

  // The IDE acceptance bug (docs/plans/2026-09-27-signout-clears-planner.md):
  // the planner must never mount on a plan another account left on the device.
  it("signed in as B on a device holding A's plan: the planner mounts on an empty plan", async () => {
    localStorage.setItem("aePlanner.tudelft-ide.v1", JSON.stringify({ ownerId: "user_A", planA: [{ code: "X" }] }));
    window.history.pushState({}, "", "/tudelft-ide");
    vi.resetModules();
    const { SignInGuard: Guard } = await import("./routeGuards.jsx");
    const { _g } = await import("./lib/plannerStorage.js");
    function Planner() {
      return <div>Planner holds {_g("planA", []).length} courses</div>;
    }
    h.userState = { user: { id: "user_B", primaryEmailAddress: { emailAddress: ID_EMAIL } } };
    render(
      <MemoryRouter initialEntries={["/tudelft-ide"]}>
        <Routes>
          <Route element={<Guard />}>
            <Route path="/:tenant/*" element={<Planner />} />
          </Route>
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByText("Planner holds 0 courses")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("aePlanner.tudelft-ide.v1") || "{}").planA).toBeUndefined();
  });

  it("ID account, unticked, same browser session (cookie present): stays signed in", () => {
    const signOut = vi.fn();
    window.Clerk = { signOut };
    h.userState = { user: { id: "user_1", primaryEmailAddress: { emailAddress: ID_EMAIL } } };
    localStorage.setItem("aePlanner.pseudoEphemeral.pilot-x", "1");
    // biome-ignore lint/suspicious/noDocumentCookie: the session cookie the join page sets.
    document.cookie = "ae_pseudo_alive=1; Path=/";
    renderPlannerTree("/pilot-x");
    expect(screen.getByText("Planner Home")).toBeTruthy();
    expect(signOut).not.toHaveBeenCalled();
  });
});
