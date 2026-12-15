import { describe, expect, it } from "vitest";
import { diffEntity, diffItem, previewItem, staleCount } from "./diff.js";
import { hashValue } from "./policy.js";

const session = (over = {}) => ({
  externalId: "LV1|A|lecture|1",
  kind: "lecture",
  groupLabel: "A",
  weekday: 1,
  startMin: 600,
  endMin: 690,
  weeks: null,
  room: "MW 0001",
  ...over,
});
const { externalId: _x, ...local0 } = session();
const appliedOf = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, hashValue(v)]));
const ref = { table: "timetable_sessions", id: 7, code: "MW1420" };

describe("diffItem", () => {
  it("creates a session that has no local row, with a base for every field", () => {
    const it = diffItem("session", { record: session(), local: null, link: null });
    expect(it.action).toBe("create");
    expect(it.writes.room).toBe("MW 0001");
    expect(it.applied.room).toBe(hashValue("MW 0001"));
  });

  it("never creates a course: a new code is a proposal (02 §1.4, amendment 3)", () => {
    const it = diffItem("course", { record: { externalId: "c1", code: "MW9999", name: "New" }, local: null });
    expect(it.action).toBe("propose");
    expect(it.writes).toEqual({});
    expect(it.held.name.outcome).toBe("propose");
  });

  it("is unchanged when every provided field matches, and refreshes the base", () => {
    const it = diffItem("session", { record: session(), local: local0, link: { applied: {} } });
    expect(it.action).toBe("unchanged");
    expect(it.applied.weekday).toBe(hashValue(1));
  });

  it("updates a field we wrote last time and keeps an admin-edited one (conflict)", () => {
    const base = appliedOf(local0);
    const local = { ...local0, room: "ADMIN ROOM" }; // admin edited room after our write
    const it = diffItem("session", {
      record: session({ startMin: 615, room: "MW 0002" }),
      local,
      link: { applied: base },
    });
    expect(it.action).toBe("update");
    expect(it.writes).toEqual({ startMin: 615 });
    expect(it.held.room).toMatchObject({ local: "ADMIN ROOM", remote: "MW 0002", outcome: "conflict" });
    expect(it.applied.room).toBe(base.room); // base kept for the held field
    expect(it.applied.startMin).toBe(hashValue(615));
  });

  it("turns every course write into a proposal", () => {
    const local = { name: "Old", ec: 5 };
    const it = diffItem("course", {
      record: { externalId: "c", name: "New", ec: 5 },
      local,
      link: { applied: appliedOf(local) },
    });
    expect(it.action).toBe("propose");
    expect(it.writes).toEqual({});
    expect(it.held.name.outcome).toBe("propose");
  });

  it("ignores fields the record does not carry (absent ≠ blank)", () => {
    const it = diffItem("session", {
      record: { externalId: "x", weekday: 2 },
      local: local0,
      link: { applied: appliedOf(local0) },
    });
    expect(it.writes).toEqual({ weekday: 2 });
    expect(Object.keys(it.held)).toEqual([]);
  });

  it("flags a reappearing retired record", () => {
    const it = diffItem("session", { record: session(), local: null, link: { retiredAt: "2026-10-01" } });
    expect(it.undoRetire).toBe(true);
  });

  it("honours a manual lock", () => {
    const local = { desc: "Admin text" };
    const it = diffItem("course", {
      record: { externalId: "c", desc: "Theirs" },
      local,
      link: { applied: appliedOf(local) },
      locked: new Set(["desc"]),
    });
    expect(it.held.desc.outcome).toBe("conflict");
  });

  it("counts a fill field we already own as stale, never writes it", () => {
    const local = { desc: "Ours v1" };
    const it = diffItem("course", {
      record: { externalId: "c", desc: "Theirs v2" },
      local,
      link: { applied: appliedOf(local) },
    });
    expect(it.action).toBe("unchanged");
    expect(staleCount([it])).toBe(1);
  });
});

describe("diffEntity + previewItem", () => {
  it("buckets items and previews only what changed or was held back", () => {
    const base = appliedOf(local0);
    const pairs = [
      { record: session({ externalId: "a" }), local: null, ref: null, link: null },
      { record: session({ externalId: "b" }), local: local0, ref, link: { applied: base } },
      { record: session({ externalId: "c", room: "X" }), local: local0, ref, link: { applied: base } },
      {
        record: session({ externalId: "d", room: "Y" }),
        local: { ...local0, room: "Z" },
        ref,
        link: { applied: base },
      },
    ];
    const out = diffEntity("session", pairs);
    expect(out.creates).toHaveLength(1);
    expect(out.unchanged).toHaveLength(1);
    expect(out.updates).toHaveLength(1);
    expect(out.conflicts).toHaveLength(1);
    const previews = [...out.creates, ...out.unchanged, ...out.updates, ...out.conflicts].map((i) =>
      previewItem("session", i)
    );
    expect(previews[1]).toBeNull();
    expect(previews[2]).toMatchObject({
      externalId: "c",
      action: "update",
      local: ref,
      fields: { room: { local: "MW 0001", remote: "X", policy: "overwrite", outcome: "write" } },
    });
    expect(previews[3].fields.room).toMatchObject({ outcome: "conflict", localHash: hashValue("Z") });
  });

  it("clips long text in the preview", () => {
    const item = diffItem("course", { record: { externalId: "c", desc: "x".repeat(900) }, local: null });
    const p = previewItem("course", { ...item, record: { externalId: "c" } });
    expect(p.fields.desc.remote.length).toBe(501);
  });
});
