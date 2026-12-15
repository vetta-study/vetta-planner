// Every serverless route must wrap its handler in `withErrorHandler(handler,
// { scope })`. The second argument is NOT optional: withErrorHandler
// destructures `{ scope }` in its parameter list, so omitting it throws
//
//   Cannot destructure property 'scope' of 'undefined' as it is undefined
//
// at MODULE-EVALUATION time — the route 500s on cold start for every request
// and every method, before any of its own code runs.
//
// This is a source-level check on purpose. Each route's own test suite mocks
// `withErrorHandler` (`vi.mock(".../withErrorHandler.js", () => ({
// withErrorHandler: (h) => h }))`) so the handler can be called directly, which
// means a green per-route suite proves nothing about the real wrapper. That is
// exactly how `api/intake.js` shipped this branch with a route that could not
// load at all. Importing the routes for real is not an option either — they
// open DB clients and read env at module scope.
//
// Run with: npx vitest run api/_lib/routeErrorScope.test.js

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const API_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const VALID_SCOPES = ["ai", "backend", "frontend", "deploy"];

function routeFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "_lib" || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...routeFiles(full));
    else if (entry.name.endsWith(".js") && !entry.name.endsWith(".test.js")) out.push(full);
  }
  return out;
}

const routes = routeFiles(API_DIR)
  .map((path) => ({ path, src: readFileSync(path, "utf8") }))
  .filter(({ src }) => src.includes("withErrorHandler("));

describe("every route passes a scope to withErrorHandler", () => {
  it("finds the routes to check", () => {
    // Guards the guard: if the glob silently stops matching, this fails rather
    // than vacuously passing over an empty list.
    expect(routes.length).toBeGreaterThanOrEqual(10);
  });

  it.each(routes.map((r) => [r.path.slice(API_DIR.length + 1), r]))("%s", (_name, route) => {
    const call = route.src.match(/withErrorHandler\(\s*handler\s*(,[\s\S]*?)?\)\s*;/);
    expect(call, `no 'withErrorHandler(handler ...)' call found in ${_name}`).not.toBeNull();

    const secondArg = (call[1] || "").trim();
    expect(
      secondArg,
      `${_name} calls withErrorHandler(handler) with no { scope } — this throws at module load`
    ).not.toBe("");

    const scope = secondArg.match(/scope\s*:\s*["']([^"']+)["']/);
    expect(scope, `${_name} passes a second argument but no string 'scope' key`).not.toBeNull();
    expect(VALID_SCOPES).toContain(scope[1]);
  });
});
