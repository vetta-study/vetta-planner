import { beforeEach, describe, expect, it, vi } from "vitest";
import { LINK_BY_EMAIL_WARNING, parseArgs, refusesTestPlatform, run, validateRegistration } from "./lti-platform.mjs";

const REGISTER = [
  "register",
  "--tenant",
  "tum",
  "--slug",
  "tum-moodle",
  "--issuer",
  "https://moodle.tum.de",
  "--client-id",
  "abc",
  "--deployment",
  "1",
  "--auth-url",
  "https://moodle.tum.de/mod/lti/auth.php",
  "--jwks-url",
  "https://moodle.tum.de/mod/lti/certs.php",
  "--frame-origin",
  "https://moodle.tum.de",
  "--email-domain",
  "tum.de",
  "--email-domain",
  "mytum.de",
  "--link-by-email",
];

let store;
let out;
let err;
const deps = (env = {}) => ({
  store,
  env,
  print: (m) => out.push(m),
  printError: (m) => err.push(m),
});

beforeEach(() => {
  out = [];
  err = [];
  store = {
    currentDatabase: vi.fn(async () => "neondb"),
    tenantBySlug: vi.fn(async (slug) =>
      slug === "tudelft-ide"
        ? { id: 5, slug, featureFlags: { pseudonymousStudents: true } }
        : slug === "tum"
          ? { id: 3, slug, featureFlags: {} }
          : null
    ),
    insertPlatform: vi.fn(async () => 9),
    setStatus: vi.fn(async () => 1),
    listPlatforms: vi.fn(async () => []),
  };
});

describe("lti-platform", () => {
  it("parses repeatable flags", () => {
    const { flags } = parseArgs(REGISTER);
    expect(flags["email-domain"]).toEqual(["tum.de", "mytum.de"]);
    expect(flags["link-by-email"]).toBe(true);
    expect(parseArgs(["register", "--bogus"]).error).toMatch(/unknown argument/);
  });

  it("validates https URLs, bare origins and domains", () => {
    const { flags } = parseArgs(REGISTER);
    expect(validateRegistration(flags)).toEqual([]);
    const bad = {
      ...flags,
      issuer: "http://moodle.tum.de",
      "frame-origin": ["https://moodle.tum.de/path"],
      deployment: [],
    };
    const errors = validateRegistration(bad).join("\n");
    expect(errors).toMatch(/--issuer must be an https URL/);
    expect(errors).toMatch(/--frame-origin/);
    expect(errors).toMatch(/--deployment is required/);
  });

  it("refuses a keyset URL with a port or userinfo at registration", () => {
    const { flags } = parseArgs(REGISTER);
    for (const url of ["https://moodle.tum.de:8443/mod/lti/certs.php", "https://u:p@moodle.tum.de/mod/lti/certs.php"]) {
      expect(validateRegistration({ ...flags, "jwks-url": url }).join(" ")).toMatch(/--jwks-url must not carry/);
    }
  });

  it("dry run by default: prints the row, writes nothing, never touches the database name", async () => {
    expect(await run(REGISTER, deps())).toBe(0);
    expect(store.insertPlatform).not.toHaveBeenCalled();
    expect(store.currentDatabase).not.toHaveBeenCalled();
    expect(out.join("\n")).toContain("DRY RUN");
  });

  it("--link-by-email prints the email-trust warning; without it, no warning", async () => {
    expect(await run(REGISTER, deps())).toBe(0);
    expect(out).toContain(LINK_BY_EMAIL_WARNING);
    out = [];
    expect(
      await run(
        REGISTER.filter((a) => a !== "--link-by-email"),
        deps()
      )
    ).toBe(0);
    expect(out).not.toContain(LINK_BY_EMAIL_WARNING);
  });

  it("--live prints current_database() first, then inserts the platform off", async () => {
    expect(await run([...REGISTER, "--live"], deps())).toBe(0);
    expect(store.currentDatabase.mock.invocationCallOrder[0]).toBeLessThan(
      store.insertPlatform.mock.invocationCallOrder[0]
    );
    expect(store.insertPlatform).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 3,
        slug: "tum-moodle",
        linkByEmail: true,
        allowedEmailDomains: ["tum.de", "mytum.de"],
      })
    );
  });

  it("refuses a pseudonymous tenant and a conflicting registration", async () => {
    const ide = REGISTER.map((a) => (a === "tum" ? "tudelft-ide" : a));
    expect(await run([...ide, "--live"], deps())).toBe(1);
    expect(err.join()).toMatch(/pseudonymous/);
    store.insertPlatform.mockResolvedValueOnce(null);
    expect(await run([...REGISTER, "--live"], deps())).toBe(1);
  });

  it("refuses --test against production", async () => {
    const flags = { test: true };
    expect(refusesTestPlatform({ flags, env: { VERCEL_ENV: "production" } })).toBe(true);
    expect(refusesTestPlatform({ flags, env: { DATABASE_URL: "postgres://x@ep-prod-example.eu/neondb" } })).toBe(true);
    expect(refusesTestPlatform({ flags, env: { DATABASE_URL: "postgres://x@ep-preview.eu/neondb" } })).toBe(false);
    expect(await run([...REGISTER, "--test", "--live"], deps({ VERCEL_ENV: "production" }))).toBe(1);
    expect(store.insertPlatform).not.toHaveBeenCalled();
  });

  it("status needs --to live|off and notes a tenant whose lti flag is off", async () => {
    expect(await run(["status", "--tenant", "tum", "--slug", "tum-moodle", "--to", "on"], deps())).toBe(1);
    expect(await run(["status", "--tenant", "tum", "--slug", "tum-moodle", "--to", "live", "--live"], deps())).toBe(0);
    expect(store.setStatus).toHaveBeenCalledWith(3, "tum-moodle", "live");
    expect(out.join("\n")).toMatch(/featureFlags\.lti is not true/);
  });
});
