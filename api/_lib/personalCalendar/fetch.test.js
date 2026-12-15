// Outbound feed fetch (integrations spec §I3.3/§I3.6): URL validation, SSRF
// refusals (private addresses at DNS time, redirects off the allowlist, IP
// literals, non-allowlisted hosts), oversized feeds, error codes that never
// carry the URL.

import { describe, expect, it, vi } from "vitest";
import { httpsSend, makeSafeLookup } from "../integrations/safeHttp.js";
import {
  checkFeedUrl,
  FeedError,
  feedErrorCode,
  fetchFeed,
  fingerprintUrl,
  MAX_FEED_BYTES,
  personalCalendarConfig,
  personalCalendarEnabled,
} from "./fetch.js";

const HOSTS = ["campus.tum.de"];
const FEED = "https://campus.tum.de/tumonline/ws/termin/ical?pStud=ABC&pToken=SECRET123";
const ICS = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n";

async function codeOf(promise) {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(FeedError);
    expect(err.message).not.toMatch(/SECRET|pToken|tumonline\/ws/);
    return err.code;
  }
  return null;
}

describe("tenant config", () => {
  it("needs the flag AND a non-empty host allowlist", () => {
    const rc = { personalCalendar: { hosts: ["Campus.TUM.de"], maxEvents: 500 } };
    expect(personalCalendarConfig({ rulesConfig: rc })).toEqual({ hosts: ["campus.tum.de"], maxEvents: 500 });
    expect(personalCalendarEnabled({ featureFlags: { personalCalendarImport: true }, rulesConfig: rc })).toBe(true);
    expect(personalCalendarEnabled({ featureFlags: {}, rulesConfig: rc })).toBe(false);
    expect(personalCalendarEnabled({ featureFlags: { personalCalendarImport: true }, rulesConfig: {} })).toBe(false);
    expect(personalCalendarConfig({ rulesConfig: { personalCalendar: { hosts: ["", "10.0.0.1:80", 5] } } })).toBeNull();
    expect(personalCalendarConfig({ rulesConfig: { personalCalendar: { hosts: ["campus.tum.de"] } } }).maxEvents).toBe(
      3000
    );
  });
});

describe("checkFeedUrl", () => {
  it("accepts an allowlisted https link, drops the fragment, reads webcal as https", () => {
    expect(checkFeedUrl(`${FEED}#x`, HOSTS)).toEqual({ url: FEED, host: "campus.tum.de" });
    expect(checkFeedUrl(FEED.replace("https", "webcal"), HOSTS).url).toBe(FEED);
  });

  it.each([
    ["http://campus.tum.de/x", "host_refused"],
    ["https://cal.tum.app/x", "host_refused"],
    ["https://campus.tum.de.evil.example/x", "host_refused"],
    ["https://user:pw@campus.tum.de/x", "host_refused"],
    ["https://campus.tum.de:8443/x", "host_refused"],
    ["https://127.0.0.1/x", "host_refused"],
    ["https://[::1]/x", "host_refused"],
    ["file:///etc/passwd", "host_refused"],
    ["not a url", "invalid_url"],
    [`https://campus.tum.de/${"a".repeat(2100)}`, "invalid_url"],
    [42, "invalid_url"],
  ])("refuses %s → %s", (url, code) => {
    expect(() => checkFeedUrl(url, HOSTS)).toThrow(expect.objectContaining({ code }));
  });
});

describe("fingerprintUrl", () => {
  it("is a keyed HMAC and refuses without a key", () => {
    const env = { PERSONAL_FEED_FP_KEY: "k".repeat(32) };
    expect(fingerprintUrl(FEED, env)).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprintUrl(FEED, env)).not.toBe(fingerprintUrl(FEED, { PERSONAL_FEED_FP_KEY: "j".repeat(32) }));
    expect(() => fingerprintUrl(FEED, {})).toThrow(expect.objectContaining({ code: "key_missing" }));
  });
});

describe("fetchFeed", () => {
  const sendOf = (...responses) => vi.fn(async () => responses.shift());

  it("returns the body with ETag/Last-Modified and sends conditional headers", async () => {
    const send = sendOf({ status: 200, headers: { etag: '"a1"', "last-modified": "Mon, 19 Oct 2026" }, body: ICS });
    const out = await fetchFeed(FEED, { hosts: HOSTS, etag: '"a0"', lastModified: "Sun", send });
    expect(out).toEqual({ body: ICS, etag: '"a1"', lastModified: "Mon, 19 Oct 2026" });
    expect(send.mock.calls[0][1].headers).toMatchObject({ "if-none-match": '"a0"', "if-modified-since": "Sun" });
    expect(send.mock.calls[0][1].maxBytes).toBe(MAX_FEED_BYTES);
  });

  it("treats 304 as not modified", async () => {
    expect(await fetchFeed(FEED, { hosts: HOSTS, send: sendOf({ status: 304, headers: {}, body: "" }) })).toEqual({
      notModified: true,
    });
  });

  it("refuses a redirect to a host outside the allowlist (no SSRF via Location)", async () => {
    for (const location of [
      "https://169.254.169.254/latest/meta-data",
      "https://evil.example/",
      "http://campus.tum.de/",
    ]) {
      const send = sendOf({ status: 302, headers: { location }, body: "" });
      expect(await codeOf(fetchFeed(FEED, { hosts: HOSTS, send }))).toBe("host_refused");
      expect(send).toHaveBeenCalledTimes(1);
    }
  });

  it("refuses an allowlisted name that resolves to a private address, before connecting", async () => {
    for (const address of ["10.0.0.5", "127.0.0.1", "169.254.169.254", "::ffff:192.168.0.1", "fd00::1"]) {
      const lookup = makeSafeLookup((_h, _o, cb) => cb(null, [{ address, family: address.includes(":") ? 6 : 4 }]));
      const send = (url, o) => httpsSend(url, { ...o, lookup });
      expect(await codeOf(fetchFeed(FEED, { hosts: HOSTS, send }))).toBe("host_refused");
    }
  });

  it("maps an oversized feed to too_large and HTTP failures to their codes", async () => {
    const tooBig = vi.fn(async () => {
      const { SafeHttpError } = await import("../integrations/safeHttp.js");
      throw new SafeHttpError("body_too_large", { host: "campus.tum.de" });
    });
    expect(await codeOf(fetchFeed(FEED, { hosts: HOSTS, send: tooBig }))).toBe("too_large");
    for (const [status, code] of [
      [401, "http_401"],
      [404, "http_404"],
      [410, "http_410"],
      [400, "http_4xx"],
      [503, "http_5xx"],
    ]) {
      const send = sendOf({ status, headers: {}, body: "" });
      expect(await codeOf(fetchFeed(FEED, { hosts: HOSTS, send }))).toBe(code);
      expect(send).toHaveBeenCalledTimes(1); // no retries inside a student's request
    }
  });

  it("refuses a non-calendar body (a TUMonline login page)", async () => {
    const send = sendOf({ status: 200, headers: {}, body: "<html><form>login</form></html>" });
    expect(await codeOf(fetchFeed(FEED, { hosts: HOSTS, send }))).toBe("not_ical");
  });

  it("drops malformed validator headers", async () => {
    const send = sendOf({
      status: 200,
      headers: { etag: "a\r\nX-Evil: 1", "last-modified": "x".repeat(100) },
      body: ICS,
    });
    expect(await fetchFeed(FEED, { hosts: HOSTS, send })).toMatchObject({ etag: null, lastModified: null });
  });

  it("maps unknown failures to network", () => {
    expect(feedErrorCode(new Error("boom"))).toBe("network");
  });
});
