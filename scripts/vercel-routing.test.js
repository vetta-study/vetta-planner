// The marketing site owns "/" and a few page paths; everything else is the app.
// Rewrites match in order and the first hit wins, so the proxy rules must sit ahead of the SPA catch-all.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const vercel = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
const MARKETING = "https://studyplanner-marketing-steel.vercel.app";

// Same shape as the rewrite sources: plain regex groups, no :params.
const matches = (source, path) => new RegExp(`^${source}$`).test(path);
const firstRewrite = (path) => vercel.rewrites.find((r) => matches(r.source, path));

describe("vercel.json marketing routing", () => {
  it.each([
    "/",
    "/contact",
    "/imprint",
    "/site-privacy",
    "/sitemap.xml",
    "/favicon.ico",
    "/og.png",
    "/_astro/Footer.abc.css",
  ])("%s is proxied to the marketing site", (path) => {
    expect(firstRewrite(path)?.destination.startsWith(MARKETING)).toBe(true);
  });

  it.each([
    "/tum",
    "/tudelft",
    "/tum/timetable",
    "/privacy",
    "/admin/tum",
    "/owner",
    "/index.html",
  ])("%s falls through to the app shell", (path) => {
    expect(firstRewrite(path)?.destination).toBe("/app.html");
  });

  it.each([
    "/robots.txt",
    "/favicon.svg",
    "/apple-touch-icon.png",
  ])("%s is not proxied: the app serves its own copy", (path) => {
    expect(firstRewrite(path)).toBeUndefined();
  });

  it("the app build entry is staged as app.html, never index.html", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(pkg.scripts.build).toContain("stage-app-shell");
    expect(readFileSync(new URL("./stage-app-shell.mjs", import.meta.url), "utf8")).toContain(
      'renameSync("dist/index.html", "dist/app.html")'
    );
  });

  it("no rewrite serves /index.html, which the build no longer emits", () => {
    expect(vercel.rewrites.some((r) => r.destination === "/index.html")).toBe(false);
  });

  it("old /marketing URLs redirect to the root site", () => {
    const hit = (path) =>
      vercel.redirects.find((r) => !r.has && new RegExp(`^${r.source.replace(":path*", "(.*)")}$`).test(path));
    expect(hit("/marketing")?.destination).toBe("/");
    expect(hit("/marketing/privacy")?.destination).toBe("/site-privacy");
    expect(hit("/marketing/contact")?.destination).toBe("/:path*");
  });
});
