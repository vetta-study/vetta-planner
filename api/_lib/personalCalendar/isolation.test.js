// Personal calendar events are student personal data (C3): they are never
// joined into an admin, owner, coordinator or aggregate query (integrations
// spec §I3.6). Source-level guard: only the files listed here may name the
// tables at all.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const ALLOWED = new Set([
  "api/personal-calendar.js", // the student's own route
  "api/my-data.js", // the student's own export
  "api/delete-account.js", // erasure (the users FK cascade; named in its header)
  "api/_lib/personalCalendar/store.js", // every query, keyed by (tenant, user)
  "api/_lib/admin/integrations.js", // the cron's retention delete (by age, no read-out)
  "api/_lib/admin/reports.js", // removing a student from one of several tenants (delete only, no read-out)
]);
const PATTERN = /personal_calendar_|personalCalendar(Sources|Events)\b|purgeUnusedSources/;

function sources(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(full));
    else if (/\.m?js$/.test(e.name) && !/\.test\.m?js$/.test(e.name)) out.push(full);
  }
  return out;
}

describe("personal calendar isolation", () => {
  const files = sources(join(ROOT, "api")).map((f) => relative(ROOT, f).split("\\").join("/"));

  it("scans the api tree", () => {
    expect(files.length).toBeGreaterThan(50);
    for (const f of ["api/_lib/ownerStats.js", "api/_lib/coordinatorStats.js"]) expect(files).toContain(f);
    expect(files.some((f) => /api\/_lib\/admin\/institution.*\.js$/.test(f))).toBe(true);
  });

  it("no file outside the allowlist names the tables", () => {
    const offenders = files.filter((f) => !ALLOWED.has(f) && PATTERN.test(readFileSync(join(ROOT, f), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("the admin student removal only deletes from the tables, never reads them", () => {
    const src = readFileSync(join(ROOT, "api/_lib/admin/reports.js"), "utf8");
    expect(src.match(/\.delete\(schema\.personalCalendar(Events|Sources)\)/g)).toHaveLength(2);
    expect(src).not.toMatch(/(from|join|select|update|insert)\(\s*schema\.personalCalendar/i);
    expect(src).not.toMatch(/personal_calendar_/);
  });

  it("the cron touches the tables only through purgeUnusedSources", () => {
    const src = readFileSync(join(ROOT, "api/_lib/admin/integrations.js"), "utf8");
    expect(src).not.toMatch(/personal_calendar_|personalCalendar(Sources|Events)\b/);
  });
});
