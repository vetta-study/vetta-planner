// @vitest-environment jsdom
//
// syncThemeAttribute() is the join between three things that must agree: the
// tenant's entitlement, the route you are on, and what the stylesheet sees.
// The pure route predicate is covered in tenant.themeVariant.test.js; this
// file covers the wiring — the attribute write, the palette swap, and the
// effective variant the JSX branches read. Deleting the call from
// RoutePageview, or getting the narrowing backwards, leaves every other test
// green while a student carries the student theme onto the admin console.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function at(pathname) {
  window.history.replaceState({}, "", pathname);
}

// Returns the module NAMESPACE, never a spread copy of it: _themeVariant and
// _isCorporate are live `var` bindings that syncThemeAttribute reassigns, and
// spreading freezes them at import time — the exact mistake the header comment
// in tenantFlags.js warns consumers about.
async function load(pathname) {
  at(pathname);
  vi.resetModules();
  return await import("./tenantFlags.js");
}

beforeEach(() => {
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.style.background = "";
});

afterEach(() => {
  vi.resetModules();
});

describe("the effective theme variant at module load", () => {
  it("is mist on a TU Delft student route", async () => {
    const m = await load("/tudelft");
    expect(m._themeVariant).toBe("mist");
    expect(m._isCorporate).toBe(false);
  });

  it("is mist at the bare root, which mounts the same planner", async () => {
    const m = await load("/");
    expect(m._themeVariant).toBe("mist");
  });

  // Reversed on 2026-09-11: TUM's student surface wears mist. `corporateTheme`
  // is still true in tum.config.json — softTheme winning over it is the whole
  // reason the two flags can never produce an invalid combination.
  it("is mist on TUM's student surface, and no longer corporate there", async () => {
    const m = await load("/tum");
    expect(m._themeVariant).toBe("mist");
    expect(m._isCorporate).toBe(false);
  });

  // The counterpart that keeps the above honest: tum-theme.css is guarded with
  // :not([data-theme="mist"]), so the flat treatment has to still reach the
  // routes where the attribute is absent.
  it("is NOT mist on a TUM page outside the student surface", async () => {
    for (const path of ["/legal", "/owner"]) {
      const m = await load(path);
      expect(m._themeVariant, path).not.toBe("mist");
    }
  });

  // The bug this guards: the tenant is entitled to mist, but the page is not.
  // Claiming "mist" here renders chips and glass under legacy-flat.css, which
  // forces every radius to 0 — a planner with no category signal at all.
  it("is NOT mist on a TU Delft page the stylesheet keeps frozen", async () => {
    for (const path of ["/legal", "/owner", "/changelog"]) {
      const m = await load(path);
      expect(m._themeVariant, path).toBe("default");
      expect(document.documentElement.getAttribute("data-theme"), path).toBeNull();
    }
  });
});

describe("syncThemeAttribute", () => {
  it("keeps mist on the admin console of a mist tenant (admin redesign)", async () => {
    const m = await load("/tum");
    for (const path of ["/admin/tum", "/admin/tum/settings/people"]) {
      at(path);
      m.syncThemeAttribute();
      expect(document.documentElement.getAttribute("data-theme"), path).toBe("mist");
    }
  });

  it("sets the attribute, paints the root and swaps the palette on a mist route", async () => {
    const m = await load("/tudelft");
    m.syncThemeAttribute();
    expect(document.documentElement.getAttribute("data-theme")).toBe("mist");
    // jsdom normalises the hex to rgb() on the way in.
    expect(document.documentElement.style.background).toBe("rgb(242, 244, 248)");
    const { P } = await import("./theme.js");
    expect(P.bg).toBe("#F2F4F8");
  });

  it("puts the phone's browser chrome back when the route leaves mist", async () => {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.content = "#072140";
    document.head.appendChild(meta);
    try {
      const m = await load("/tudelft");
      m.syncThemeAttribute();
      expect(meta.content.toUpperCase()).toBe("#FFFFFF");
      at("/legal");
      m.syncThemeAttribute();
      expect(meta.content).toBe("#072140");
    } finally {
      meta.remove();
    }
  });

  it("takes all three back off when the route leaves the student surface", async () => {
    const m = await load("/tudelft");
    m.syncThemeAttribute();
    at("/legal");
    m.syncThemeAttribute();
    expect(document.documentElement.getAttribute("data-theme")).toBeNull();
    // The inline root background has to be cleared too: it propagates to the
    // canvas, so it would otherwise follow the session and print behind the PDF.
    expect(document.documentElement.style.background).toBe("");
    const { P } = await import("./theme.js");
    expect(P.bg).not.toBe("#F2F4F8");
    expect(m._themeVariant).toBe("default");
  });

  it("puts it back on the way home", async () => {
    const m = await load("/tudelft");
    m.syncThemeAttribute();
    at("/owner");
    m.syncThemeAttribute();
    at("/tudelft/timetable");
    m.syncThemeAttribute();
    expect(document.documentElement.getAttribute("data-theme")).toBe("mist");
    expect(m._themeVariant).toBe("mist");
  });

  it("writes the attribute on TUM's student routes and nowhere else", async () => {
    const m = await load("/tum");
    for (const path of ["/tum", "/tum/timetable"]) {
      at(path);
      m.syncThemeAttribute();
      expect(document.documentElement.getAttribute("data-theme"), path).toBe("mist");
    }
    // Removing it — not merely failing to set it — is what stops mist
    // following the session onto the admin console or a neutral page.
    for (const path of ["/legal", "/owner"]) {
      at(path);
      m.syncThemeAttribute();
      expect(document.documentElement.getAttribute("data-theme"), path).toBeNull();
    }
  });
});

describe("hydrateTenantConfig — the softTheme kill switch", () => {
  const rows = [
    { flags: {}, slug: "/tudelft", variant: "mist", note: "no flags: the slug list decides" },
    { flags: { softTheme: true }, slug: "/tudelft", variant: "mist", note: "explicitly on" },
    { flags: { softTheme: false }, slug: "/tudelft", variant: "default", note: "the rollback path" },
    {
      flags: { softTheme: false, corporateTheme: true },
      slug: "/tudelft",
      variant: "flat",
      note: "falls back to the flat variant",
    },
    {
      flags: { softTheme: true, corporateTheme: true },
      slug: "/tudelft",
      variant: "mist",
      note: "soft wins, so no half-applied combination exists",
    },
  ];

  for (const row of rows) {
    it(`${JSON.stringify(row.flags)} → ${row.variant} (${row.note})`, async () => {
      const m = await load(row.slug);
      m.syncThemeAttribute();
      m.hydrateTenantConfig({ featureFlags: row.flags, rulesConfig: {}, displayConfig: {} });
      expect(m._themeVariant).toBe(row.variant);
      expect(m._isCorporate).toBe(row.variant === "flat");
      expect(document.documentElement.getAttribute("data-theme")).toBe(row.variant === "mist" ? "mist" : null);
    });
  }

  it("turning softTheme off takes the attribute back off an already-mist page", async () => {
    const m = await load("/tudelft");
    m.syncThemeAttribute();
    expect(document.documentElement.getAttribute("data-theme")).toBe("mist");
    m.hydrateTenantConfig({ featureFlags: { softTheme: false }, rulesConfig: {}, displayConfig: {} });
    expect(document.documentElement.getAttribute("data-theme")).toBeNull();
    expect(document.documentElement.style.background).toBe("");
  });
});
