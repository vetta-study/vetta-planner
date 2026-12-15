// @vitest-environment jsdom
//
// Route precedence and guarding for the study guide (06-spec §4.1, §10.2;
// AC-30/31). main.jsx renders on import, so — like routeGuards.dom.test.jsx —
// this mounts a MemoryRouter copy of its route table around the REAL
// SignInGuard, and separately pins the table in main.jsx's source so the
// copy cannot drift from what ships.

import { readFileSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  authState: { isSignedIn: false, isLoaded: true, getToken: vi.fn(async () => "t") },
  userState: { user: null },
}));

vi.mock("@clerk/clerk-react", () => ({
  useAuth: () => h.authState,
  useUser: () => h.userState,
  RedirectToSignIn: () => <div>Redirecting to sign-in</div>,
}));

let SignInGuard;

beforeAll(async () => {
  vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "pk_test_dummy");
  ({ SignInGuard } = await import("./routeGuards.jsx"));
});

beforeEach(() => {
  h.authState.isSignedIn = false;
  h.userState = { user: null };
});

afterEach(cleanup);

function Where() {
  const l = useLocation();
  return <div data-testid="where">{l.pathname + l.search}</div>;
}

const Stub = (name) => () => <div>{name}</div>;

// Mirrors the relevant slice of src/main.jsx's <Routes> (pinned below).
function open(path) {
  window.history.pushState({}, "", path);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/coordinator/:slug" element={Stub("COORDINATOR")()} />
        <Route path="/:slug/join" element={Stub("JOIN")()} />
        <Route element={<SignInGuard />}>
          <Route path="/" element={Stub("APP")()} />
          <Route path="/:tenant/guide/*" element={Stub("GUIDE")()} />
          <Route path="/:tenant/*" element={Stub("APP")()} />
        </Route>
      </Routes>
      <Where />
    </MemoryRouter>
  );
}

describe("study guide routes, signed out", () => {
  it("/tum/guide redirects to Clerk exactly like /tum", () => {
    open("/tum/guide");
    expect(screen.getByText("Redirecting to sign-in")).toBeTruthy();
    cleanup();
    open("/tum");
    expect(screen.getByText("Redirecting to sign-in")).toBeTruthy();
  });

  it("a pseudonymous tenant's guide goes to its join page, never the guide", () => {
    open("/tudelft-ide/guide/course/IDEM305");
    expect(screen.getByTestId("where").textContent).toMatch(/^\/tudelft-ide\/join/);
    expect(screen.queryByText("GUIDE")).toBeNull();
  });

  it("unaffected: join pages and the Coordinator keep their routes", () => {
    open("/tudelft-ide/join");
    expect(screen.getByText("JOIN")).toBeTruthy();
    cleanup();
    open("/tum/join");
    expect(screen.getByText("JOIN")).toBeTruthy();
    cleanup();
    open("/coordinator/guide");
    expect(screen.getByText("COORDINATOR")).toBeTruthy();
  });
});

describe("study guide routes, signed in", () => {
  beforeEach(() => {
    h.authState.isSignedIn = true;
    h.userState = { user: { id: "user_1", primaryEmailAddress: { emailAddress: "a@b.nl" } } };
  });

  it("/tum/guide and /tudelft-ide/guide/course/X render the guide; /tum renders the planner", () => {
    open("/tum/guide");
    expect(screen.getByText("GUIDE")).toBeTruthy();
    cleanup();
    open("/tudelft-ide/guide/course/X");
    expect(screen.getByText("GUIDE")).toBeTruthy();
    cleanup();
    open("/tum");
    expect(screen.getByText("APP")).toBeTruthy();
    cleanup();
    open("/tum/guidelines");
    expect(screen.getByText("APP")).toBeTruthy();
  });
});

describe("src/main.jsx route table", () => {
  const src = readFileSync("src/main.jsx", "utf8");

  it("lazy-loads the guide as its own chunk (no static import)", () => {
    expect(src).toContain('const Studyguide = lazy(() => import("./pages/Studyguide.jsx"));');
    expect(src).not.toMatch(/^import .*Studyguide/m);
    expect(src).not.toMatch(/^import .*components\/studyguide/m);
  });

  it("registers /:tenant/guide/* inside SignInGuard, before the /:tenant/* splat", () => {
    const guard = src.indexOf("<Route element={<SignInGuard />}>");
    const guide = src.indexOf('<Route path="/:tenant/guide/*" element={<Studyguide />} />');
    const splat = src.indexOf('<Route path="/:tenant/*" element={<App />} />');
    expect(guard).toBeGreaterThan(-1);
    expect(guide).toBeGreaterThan(guard);
    expect(splat).toBeGreaterThan(guide);
    // Still inside the same guard block: no closing </Route> between them.
    expect(src.slice(guard, guide)).not.toContain("</Route>");
  });

  it("registers the university-login pages lazily and outside every SignInGuard (login spec §9)", () => {
    expect(src).toContain('const UniversityLogin = lazy(() => import("./pages/UniversityLogin.jsx"));');
    expect(src).toContain('const SsoComplete = lazy(() => import("./pages/SsoComplete.jsx"));');
    const guard = src.indexOf("<Route element={<SignInGuard />}>");
    const login = src.indexOf('<Route path="/:slug/login" element={<UniversityLogin />} />');
    const complete = src.indexOf('<Route path="/:slug/sso/complete" element={<SsoComplete />} />');
    expect(login).toBeGreaterThan(-1);
    expect(complete).toBeGreaterThan(-1);
    expect(login).toBeLessThan(guard);
    expect(complete).toBeLessThan(guard);
  });
});
