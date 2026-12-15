// Outbound ids of the public API (docs/integrations/02-data-model.md §1.8):
// UUIDv5 (RFC 9562 §5.5) over "<tenant slug>:<entity>:<stable local key>" in
// the fixed namespace VETTA_OEAPI_NS. No column stores them; they are
// recomputed on every request, so they survive a course rename (the key is
// courses.id, not the code) and two tenants can never share one (the slug is
// part of the name).
//
// NEVER change VETTA_OEAPI_NS or a key format: every id a university system
// has stored would silently point nowhere.

import { createHash } from "node:crypto";

export const VETTA_OEAPI_NS = "dcb1f44e-2089-4379-ab8e-1f0887a3ab7e"; // gitleaks:allow (public UUID namespace, not a secret)

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** True for a canonical lowercase UUID string (the only form we emit). */
export const isUuid = (s) => typeof s === "string" && UUID_RE.test(s);

export function uuidv5(name, namespace = VETTA_OEAPI_NS) {
  const ns = Buffer.from(namespace.replace(/-/g, ""), "hex");
  const b = createHash("sha1").update(ns).update(name, "utf8").digest().subarray(0, 16);
  b[6] = (b[6] & 0x0f) | 0x50;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const id = (slug, entity, key) => uuidv5(`${slug}:${entity}:${key}`);

// One function per entity; the key formats are those of the data model §1.8.
// The academic year (a synthesised parent session) is not listed there and
// uses "academic_year:<year>".
export const ids = {
  course: (slug, courseId) => id(slug, "course", courseId),
  term: (slug, year, slot) => id(slug, "term", `${year}:${slot}`),
  academicYear: (slug, year) => id(slug, "academic_year", year),
  offering: (slug, courseId, year, slot) => id(slug, "offering", `${courseId}:${year}:${slot}`),
  room: (slug, code) => id(slug, "room", code),
  org: (slug, externalId) => id(slug, "org", externalId),
};
