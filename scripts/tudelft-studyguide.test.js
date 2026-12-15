import { describe, expect, it } from "vitest";
import { EMAIL_RE } from "../api/_lib/studyguide/richText.js";
import { MAX_LECTURER_NAME_CHARS, MAX_LECTURERS, parseLecturers } from "./lib/tudelft-studyguide.mjs";

// Covers parseLecturers in scripts/lib/tudelft-studyguide.mjs
// (docs/studyguide/06-spec.md §3.7, §10.1). Top-level so the vitest include
// glob (scripts/*.test.js) picks it up.

// The 01-sqill-teardown.md §3.2 sample, address changed to a reserved domain.
const SAMPLE = '<a href="mailto:s.colombo@example.nl">Dr. S. Colombo  ✉</a>';
const anchor = (name, email = "someone@example.nl") => `<a href="mailto:${email}">${name} ✉</a>`;

describe("parseLecturers", () => {
  it("turns the sqill sample into a name with no address", () => {
    expect(parseLecturers(["", "", SAMPLE, ""])).toEqual([{ name: "Dr. S. Colombo", role: null }]);
  });

  it("strips the envelope glyph, its variation selectors, and entity-encoded forms", () => {
    expect(parseLecturers(["<a href='mailto:x@example.nl'>Prof. A. Bee \u2709\uFE0F</a>"])).toEqual([
      { name: "Prof. A. Bee", role: null },
    ]);
    expect(parseLecturers(["<a href='mailto:x@example.nl'>Ir. C. Dee&nbsp;&#9993;&#xFE0E;</a>"])).toEqual([
      { name: "Ir. C. Dee", role: null },
    ]);
    expect(parseLecturers(["Dr. E. Eff \u2709\uFE0E"])).toEqual([{ name: "Dr. E. Eff", role: null }]);
  });

  it("reads string and string[] slots in slot order", () => {
    expect(
      parseLecturers([anchor("Dr. One"), [anchor("Dr. Two"), anchor("Dr. Three")], "", [anchor("Dr. Four")]])
    ).toEqual([
      { name: "Dr. One", role: null },
      { name: "Dr. Two", role: null },
      { name: "Dr. Three", role: null },
      { name: "Dr. Four", role: null },
    ]);
  });

  it("uses a string without an anchor as-is and decodes its entities", () => {
    expect(parseLecturers(["  Dr. F.   Gee &amp; Co  "])).toEqual([{ name: "Dr. F. Gee & Co", role: null }]);
  });

  it("returns [] for empty slots and junk input", () => {
    expect(parseLecturers(["", "", "", ""])).toEqual([]);
    expect(parseLecturers([[], ["", "  "], null, undefined])).toEqual([]);
    expect(parseLecturers([42, { name: "x" }, [7]])).toEqual([]);
    expect(parseLecturers(undefined)).toEqual([]);
    expect(parseLecturers("Dr. S. Colombo")).toEqual([]);
  });

  it("dedupes across slots case- and whitespace-insensitively; the first spelling wins", () => {
    expect(
      parseLecturers([SAMPLE, "", ["<a href='mailto:y@example.nl'>dr.  s. COLOMBO ✉</a>"], anchor("Dr. S. Colombo")])
    ).toEqual([{ name: "Dr. S. Colombo", role: null }]);
  });

  it(`caps the list at ${MAX_LECTURERS}`, () => {
    const many = Array.from({ length: 20 }, (_, i) => anchor(`Dr. Person ${i + 1}`));
    const out = parseLecturers([many.slice(0, 5), many.slice(5)]);
    expect(out).toHaveLength(12);
    expect(out[0].name).toBe("Dr. Person 1");
    expect(out[11].name).toBe("Dr. Person 12");
  });

  it("caps at 12 DISTINCT names, so duplicates do not use up the cap", () => {
    const names = Array.from({ length: 13 }, (_, i) => anchor(`Dr. P${i}`));
    const out = parseLecturers([[names[0], names[0], names[0]], names.slice(1)]);
    expect(out.map((l) => l.name)).toEqual(Array.from({ length: 12 }, (_, i) => `Dr. P${i}`));
  });

  it(`truncates a name to ${MAX_LECTURER_NAME_CHARS} chars`, () => {
    const [only] = parseLecturers([anchor(`Dr. ${"A".repeat(200)}`)]);
    expect(only.name).toHaveLength(120);
    expect(only.name.startsWith("Dr. AAA")).toBe(true);
  });

  it("drops a slot that holds only an address, linked or bare", () => {
    expect(parseLecturers(['<a href="mailto:s.colombo@example.nl">s.colombo@example.nl ✉</a>'])).toEqual([]);
    expect(parseLecturers(["s.colombo@example.nl"])).toEqual([]);
    expect(parseLecturers(["<a href='mailto:x@example.nl'>✉</a>"])).toEqual([]);
  });

  it("drops a name that still carries an @ the address pattern does not catch", () => {
    expect(parseLecturers(["Dr. X (x@tudelft)", anchor("Dr. Kept")])).toEqual([{ name: "Dr. Kept", role: null }]);
  });

  it("removes an address written into the label but keeps the name", () => {
    expect(parseLecturers(["<a href='mailto:x@example.nl'>Dr. H. Eye x@example.nl ✉</a>"])).toEqual([
      { name: "Dr. H. Eye", role: null },
    ]);
  });

  it("keeps an https anchor's label, never its href, and drops script content", () => {
    expect(
      parseLecturers(['<a href="https://example.nl/staff">Dr. J. Kay</a>', "<script>alert(1)</script>Dr. L. Em"])
    ).toEqual([
      { name: "Dr. J. Kay", role: null },
      { name: "Dr. L. Em", role: null },
    ]);
  });

  it("never returns an address, a mailto or an href, whatever the input", () => {
    const text = JSON.stringify(
      parseLecturers([
        SAMPLE,
        ['<a href="mailto:a.b@example.nl">a.b@example.nl</a>', "<p>Mail c.d@example.nl or e@f.example.org</p>"],
        '<a href="https://example.nl/staff?u=g.h@example.nl">Dr. G. Aitch</a>',
        "<a href='mailto:i@example.nl'>i@example.nl&#9993;</a>",
      ])
    );
    expect(text).not.toMatch(EMAIL_RE);
    expect(text).not.toMatch(/@|mailto:|https?:/i);
  });
});
