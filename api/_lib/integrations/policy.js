// Field policies and the three-way merge (docs/integrations/02-data-model.md §3.1).
//
// Base   = external_ids.applied[field] = sha256 of the canonical value we last WROTE.
// Local  = the current table value, in canonical form.
// Remote = the incoming canonical value.
//
//   remote = local                          → unchanged (base := hash(remote))
//   field locked (field_sources manual)     → conflict ("admin edit kept")
//   local blank                             → write (any policy but never)
//   local = base, remote ≠ base             → overwrite: write · propose: propose · fill: stale
//   local ≠ base, or no base and local set  → conflict (admin edit wins)
//
// Amendment 3 (architecture review): course fields are PROPOSE-ONLY in I1 —
// a `write` on a course becomes a proposal, and nothing applies it, until the
// archive A3 applyCourseEdit writer exists.

import { createHash } from "node:crypto";

export const FIELD_POLICIES = {
  course: {
    name: "propose",
    nameDe: "propose",
    ec: "propose",
    quarters: "propose",
    span: "propose",
    desc: "fill",
    assessment: "fill",
    expectedKnowledge: "fill",
  },
  session: {
    kind: "overwrite",
    groupLabel: "overwrite",
    weekday: "overwrite",
    startMin: "overwrite",
    endMin: "overwrite",
    weeks: "overwrite",
    room: "overwrite",
  },
  exam: { date: "overwrite", startMin: "overwrite", endMin: "overwrite", room: "overwrite", label: "overwrite" },
  room: {
    name: "overwrite",
    buildingCode: "overwrite",
    buildingName: "overwrite",
    address: "overwrite",
    floor: "overwrite",
    lat: "overwrite",
    lng: "overwrite",
    seats: "overwrite",
    usage: "overwrite",
    navUrl: "overwrite",
    attribution: "overwrite",
  },
};

/** Entities whose writes are held as proposals in I1 (amendment 3). */
export const PROPOSE_ONLY_ENTITIES = new Set(["course"]);

/** The entities the I1 core can diff; anything else is counted `unsupported_target`. */
export const SUPPORTED_ENTITIES = Object.keys(FIELD_POLICIES);

/** The `blank()` rule of planFill: null, undefined, "", [], {}. */
export function isBlank(v) {
  if (v == null) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.keys(v).length === 0;
  return false;
}

// Stable JSON: object keys sorted, undefined → null, so equal values hash equal.
function stable(v) {
  if (v === undefined || v === null) return "null";
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

/** sha256 hex of a canonical value. */
export function hashValue(v) {
  return createHash("sha256").update(stable(v)).digest("hex");
}

/**
 * One field's outcome.
 * @param {{policy: string, local: unknown, remote: unknown, base?: string|null, locked?: boolean}} input
 * @returns {"unchanged"|"write"|"propose"|"stale"|"conflict"|"skip"}
 */
export function mergeField({ policy, local, remote, base = null, locked = false }) {
  if (policy === "never") return "skip";
  if (hashValue(local) === hashValue(remote)) return "unchanged";
  if (locked) return "conflict";
  if (isBlank(local)) return "write";
  if (base && hashValue(local) === base) {
    if (policy === "overwrite") return "write";
    if (policy === "propose") return "propose";
    return "stale";
  }
  return "conflict";
}
