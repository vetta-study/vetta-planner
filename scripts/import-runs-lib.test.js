// scripts/lib/importRuns.mjs: the import_runs row an importer writes, with the
// table present (insert running → update final) and absent (print, record
// nothing). The database is a fake that records SQL text and parameters.

import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  finishImportRun,
  gitActor,
  manifestPathFor,
  readManifest,
  runSource,
  startImportRun,
} from "./lib/importRuns.mjs";

// drizzle `sql` chunks: string parts carry `.value` arrays, parameters are raw.
function render(q) {
  const params = [];
  const text = (q.queryChunks ?? [])
    .map((c) => {
      if (c && typeof c === "object" && Array.isArray(c.value)) return c.value.join("");
      params.push(c);
      return "$";
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  return { text, params };
}

function makeDb({ tableExists }) {
  const log = [];
  return {
    log,
    execute: vi.fn(async (q) => {
      const r = render(q);
      log.push(r);
      if (r.text.startsWith("select to_regclass")) return { rows: [{ reg: tableExists ? "import_runs" : null }] };
      if (r.text.startsWith("insert into import_runs")) return { rows: [{ id: 17 }] };
      return { rows: [] };
    }),
  };
}

const ROW = {
  tenantId: 42,
  kind: "exams",
  source: "csv:abc",
  dryRun: true,
  counts: { params: { timetableTermId: 3, kind: "exams", preset: null }, actor: "cli:Founder" },
};

describe("import_runs present", () => {
  it("inserts one running row with the tenant, then updates it once to its final status", async () => {
    const db = makeDb({ tableExists: true });
    const out = vi.fn();
    const run = await startImportRun(db, ROW);
    expect(run.id).toBe(17);
    const insert = db.log[1];
    expect(insert.text).toBe(
      "insert into import_runs (tenant_id, kind, source, dry_run, status, counts) values ($, $, $, $, 'running', $::jsonb) returning id"
    );
    expect(insert.params).toEqual([42, "exams", "csv:abc", true, JSON.stringify(ROW.counts)]);

    const counts = { ...ROW.counts, import: { courses: 1, inserted: 1, updated: 0, deleted: 0, errors: 0 } };
    await finishImportRun(db, run, { status: "succeeded", counts }, out);
    const update = db.log[2];
    expect(update.text).toBe(
      "update import_runs set status = $, counts = $::jsonb, finished_at = now() where id = $ and tenant_id = $"
    );
    expect(update.params).toEqual(["succeeded", JSON.stringify(counts), 17, 42]);
    expect(db.execute).toHaveBeenCalledTimes(3);
    expect(out).toHaveBeenCalledWith("[import-runs] recorded import_runs id 17: succeeded");
  });
});

describe("import_runs absent (0047 not pushed)", () => {
  it("writes nothing and prints the row it would have written", async () => {
    const db = makeDb({ tableExists: false });
    const out = vi.fn();
    const run = await startImportRun(db, ROW);
    expect(run.id).toBeNull();
    const counts = { ...ROW.counts, error: "X: not in the catalogue, skipped" };
    await finishImportRun(db, run, { status: "aborted", counts }, out);

    expect(db.execute).toHaveBeenCalledTimes(1); // only the to_regclass probe
    expect(db.log.some((q) => /insert|update/.test(q.text))).toBe(false);
    expect(out.mock.calls[0][0]).toMatch(/does not exist .*nothing recorded/);
    const printed = JSON.parse(out.mock.calls[1][0].replace(/^.*would have written: /, ""));
    expect(printed).toMatchObject({
      tenant_id: 42,
      kind: "exams",
      source: "csv:abc",
      dry_run: true,
      status: "aborted",
      counts,
    });
    expect(printed.started_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(printed.finished_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

describe("runSource / manifest", () => {
  it("a hand-made CSV is csv:<sha256 of its bytes>", () => {
    const bytes = Buffer.from("module_code,date,start,end,room,label\n");
    expect(runSource(bytes, null)).toBe(`csv:${createHash("sha256").update(bytes).digest("hex")}`);
  });

  it("fetched data uses the manifest's provenance", () => {
    expect(runSource(Buffer.from(""), { curricula: [5344, 5345], termId: 207 })).toBe(
      "tumonline:curriculum=5344,5345,term=207"
    );
  });

  it("the manifest sits next to the CSV as <out>.manifest.json", () => {
    expect(manifestPathFor("docs/timetable/tum-wise-2026-27-exams.csv")).toBe(
      "docs/timetable/tum-wise-2026-27-exams.manifest.json"
    );
  });

  it("reads a valid manifest, returns null without one, and an error for a broken one", () => {
    const dir = mkdtempSync(join(tmpdir(), "import-runs-"));
    const csv = join(dir, "x.csv");
    expect(readManifest(csv)).toEqual({ manifest: null });

    writeFileSync(join(dir, "x.manifest.json"), JSON.stringify({ termId: 207, curricula: [5344], preset: "p" }));
    expect(readManifest(csv).manifest).toMatchObject({ termId: 207, curricula: [5344] });

    writeFileSync(join(dir, "x.manifest.json"), JSON.stringify({ termId: "207", curricula: [] }));
    expect(readManifest(csv).error).toMatch(/needs an integer termId/);

    writeFileSync(join(dir, "x.manifest.json"), "{");
    expect(readManifest(csv).error).toMatch(/not valid JSON/);
  });

  it("gitActor is cli:<something>", () => {
    expect(gitActor()).toMatch(/^cli:.+/);
  });
});
