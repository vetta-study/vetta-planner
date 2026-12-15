// vercel.json rewrites for /api/v1: only the bare path is the service document.
// "service" is the handler's name for the bare /api/v1 (resource=service), so a
// request for the literal path /api/v1/service must not be rewritten to it —
// that would make a second, undocumented alias of the root.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveRoute } from "./resources.js";

const { rewrites } = JSON.parse(readFileSync(new URL("../../../vercel.json", import.meta.url), "utf8"));

/** The handler's query for a request path, by the first matching rewrite (as Vercel applies them), or null. */
function rewriteQuery(pathname, clientQuery = {}) {
  for (const { source, destination } of rewrites) {
    const names = [...source.matchAll(/:(\w+)/g)].map((m) => m[1]);
    const m = new RegExp(`^${source.replace(/:(\w+)/g, "([^/]+)")}$`).exec(pathname);
    if (!m) continue;
    const params = Object.fromEntries(names.map((n, i) => [n, m[i + 1]]));
    const [target, qs] = destination.split("?");
    if (target !== "/api/oeapi") return null;
    const query = Object.fromEntries(
      [...new URLSearchParams(qs).entries()].map(([k, v]) => [k, v.startsWith(":") ? params[v.slice(1)] : v])
    );
    // The client's own query string travels along. A key the rewrite also sets
    // arrives as both values (Node's query parser), a key it does not set as is.
    for (const [k, v] of Object.entries(clientQuery)) query[k] = k in query ? [query[k], v] : v;
    return query;
  }
  return null;
}

describe("/api/v1 rewrites", () => {
  it("routes the bare path to the service document", () => {
    expect(resolveRoute(rewriteQuery("/api/v1"))?.route.path).toBe("/");
  });

  it.each([
    "/api/v1/service",
    "/api/v1/service/x",
    "/api/v1/service/courses",
    "/api/v1/service/x/y",
  ])("%s is no alias of the service document or of a resource", (path) => {
    const query = rewriteQuery(path);
    expect(query && resolveRoute(query)).toBeFalsy();
  });

  // The rewrite's parameters share req.query with the client's: a path must not
  // be reachable under another one by adding ?id=…&sub=… to a shorter URL. Every
  // rewrite sets all three keys (empty when unused), so a client copy of one is a
  // second value, and the route resolver refuses it: 404, never another resource.
  it.each([
    ["/api/v1/courses", { id: "00000000-0000-5000-8000-000000000000", sub: "course-offerings" }],
    ["/api/v1/courses", { resource: "rooms" }],
    ["/api/v1", { resource: "courses" }],
    ["/api/v1", { id: "x" }],
    ["/api/v1/rooms/00000000-0000-5000-8000-000000000000", { sub: "x" }],
  ])("%s with client query %j reaches no other resource", (path, clientQuery) => {
    expect(resolveRoute(rewriteQuery(path, clientQuery))).toBeNull();
  });

  it("every rewrite sets resource, id and sub", () => {
    for (const { destination } of rewrites.filter((r) => r.destination.startsWith("/api/oeapi"))) {
      const keys = [...new URLSearchParams(destination.split("?")[1]).keys()].sort();
      expect(keys).toEqual(["id", "resource", "sub"]);
    }
  });

  it("an unrelated client parameter does not disturb routing", () => {
    expect(resolveRoute(rewriteQuery("/api/v1/courses", { pageSize: "5" }))?.route.path).toBe("/courses");
  });

  it("still maps real resources", () => {
    expect(resolveRoute(rewriteQuery("/api/v1/courses"))?.route.path).toBe("/courses");
  });
});
