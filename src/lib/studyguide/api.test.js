import { describe, expect, it } from "vitest";
import { HTTPError } from "../apiFetch.js";
import { errorKind } from "./api.js";

describe("errorKind", () => {
  it("maps a 400 invalid_year to bad_year", () => {
    expect(errorKind(new HTTPError("invalid_year", 400))).toBe("bad_year");
  });

  it("keeps the other mappings, and other 400s stay a generic error", () => {
    expect(errorKind(new HTTPError("invalid_code", 400))).toBe("error");
    expect(errorKind(new HTTPError("x", 404))).toBe("not_found");
    expect(errorKind(new HTTPError("x", 429))).toBe("too_many");
    expect(errorKind(new Error("network"))).toBe("error");
  });
});
