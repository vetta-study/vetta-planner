// HTTP validators shared by the token-authenticated GET routes (the calendar
// feed, the public API). A strong ETag is the quoted sha256 of the body.

import { createHash } from "node:crypto";

export const strongEtag = (body) => `"${createHash("sha256").update(body).digest("hex")}"`;

/** If-None-Match matching (weak comparison, RFC 9110 §13.1.2): `*` or any listed tag. */
export function etagMatches(header, etag) {
  if (typeof header !== "string" || !header) return false;
  return header
    .split(",")
    .map((s) => s.trim().replace(/^W\//, ""))
    .some((s) => s === "*" || s === etag);
}
