import { EventEmitter } from "node:events";
import https from "node:https";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSafeHttp,
  httpsSend,
  isBlockedAddress,
  makeSafeLookup,
  retryDelayMs,
  SafeHttpError,
} from "./safeHttp.js";

const ok = (body, extra = {}) => ({ status: 200, headers: {}, body, ...extra });

function client(responses, opts = {}) {
  const calls = [];
  const send = vi.fn(async (url, o) => {
    calls.push({ url: url.toString(), o });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  const sleep = vi.fn(async () => {});
  const http = createSafeHttp({ hosts: ["campus.tum.de", "nav.tum.de"], send, sleep, minIntervalMs: 0, ...opts });
  return { http, send, sleep, calls };
}

async function errorOf(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  return null;
}

describe("isBlockedAddress", () => {
  it.each([
    "127.0.0.1",
    "10.0.0.1",
    "172.16.5.4",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "::",
    "fe80::1",
    "fd00::1",
    "::ffff:10.0.0.1",
    "::ffff:127.0.0.1",
    "::ffff:a00:1",
    "224.0.0.1",
    "not-an-ip",
    // IPv4 embedded in IPv6 by other means than ::ffff: mapping
    "::a00:1",
    "::127.0.0.1",
    "64:ff9b::a00:1",
    "2002:a00:1::",
    "2001::1",
    // discard, documentation, deprecated site-local
    "100::1",
    "2001:db8::1",
    "fec0::1",
    "192.0.2.5",
    // IPv4-translated (SIIT, ::ffff:0:0:0/96) and the 6to4 relay anycast range
    "::ffff:0:10.0.0.1",
    "::ffff:0:127.0.0.1",
    "192.88.99.1",
  ])("blocks %s", (ip) => expect(isBlockedAddress(ip)).toBe(true));

  it.each(["129.187.255.109", "8.8.8.8", "2001:4ca0:0:103::81bb:ff8c", "::ffff:8.8.8.8"])("allows %s", (ip) =>
    expect(isBlockedAddress(ip)).toBe(false));
});

describe("makeSafeLookup", () => {
  const run = (addresses, options = {}) =>
    new Promise((resolve) => {
      const lookup = makeSafeLookup((_h, _o, cb) => cb(null, addresses));
      lookup("campus.tum.de", options, (err, address, family) => resolve({ err, address, family }));
    });

  it("refuses when ANY resolved address is private (no rebinding to a second record)", async () => {
    const { err } = await run([
      { address: "129.187.255.109", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ]);
    expect(err).toBeInstanceOf(SafeHttpError);
    expect(err.code).toBe("blocked_address");
  });

  it("passes a public address through, in both callback shapes", async () => {
    const one = await run([{ address: "129.187.255.109", family: 4 }]);
    expect(one).toEqual({ err: null, address: "129.187.255.109", family: 4 });
    const all = await run([{ address: "129.187.255.109", family: 4 }], { all: true });
    expect(all.address).toEqual([{ address: "129.187.255.109", family: 4 }]);
  });
});

describe("createSafeHttp", () => {
  it("refuses http:, unlisted hosts, IP literals and userinfo before sending", async () => {
    const { http, send } = client([]);
    for (const url of [
      "http://campus.tum.de/x",
      "https://evil.example/x",
      "https://10.0.0.1/x",
      "https://u:p@campus.tum.de/x",
      "https://campus.tum.de:8443/x",
    ]) {
      const err = await errorOf(http.getText(url));
      expect(err).toBeInstanceOf(SafeHttpError);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("follows a redirect only to an allowlisted host", async () => {
    const good = client([{ status: 302, headers: { location: "https://nav.tum.de/y" }, body: "" }, ok("done")]);
    expect(await good.http.getText("https://campus.tum.de/x")).toBe("done");
    const bad = client([{ status: 302, headers: { location: "https://169.254.169.254/latest" }, body: "" }]);
    const err = await errorOf(bad.http.getText("https://campus.tum.de/x"));
    expect(err.code).toBe("host_not_allowed");
  });

  it("drops credential headers on a redirect to another host, keeps them on the same host", async () => {
    const creds = { authorization: "Bearer s3cret", Cookie: "sid=1", "Proxy-Authorization": "Basic x", "x-keep": "1" };
    const cross = client([{ status: 302, headers: { location: "https://nav.tum.de/y" }, body: "" }, ok("done")]);
    expect(await cross.http.getText("https://campus.tum.de/x", creds)).toBe("done");
    const [first, second] = cross.calls.map((c) =>
      Object.fromEntries(Object.entries(c.o.headers).map(([k, v]) => [k.toLowerCase(), v]))
    );
    expect(first).toMatchObject({ authorization: "Bearer s3cret", cookie: "sid=1", "proxy-authorization": "Basic x" });
    expect(second.authorization).toBeUndefined();
    expect(second.cookie).toBeUndefined();
    expect(second["proxy-authorization"]).toBeUndefined();
    expect(second["x-keep"]).toBe("1");
    const same = client([{ status: 302, headers: { location: "/y" }, body: "" }, ok("done")]);
    expect(await same.http.getText("https://campus.tum.de/x", creds)).toBe("done");
    expect(same.calls[1].o.headers.authorization).toBe("Bearer s3cret");
  });

  it("refuses a redirect hop to an explicit non-443 port of an allowlisted host", async () => {
    const hop = client([{ status: 302, headers: { location: "https://nav.tum.de:8443/y" }, body: "" }, ok("no")]);
    const err = await errorOf(hop.http.getText("https://campus.tum.de/x"));
    expect(err.code).toBe("port_not_allowed");
    expect(hop.send).toHaveBeenCalledTimes(1);
    const explicit443 = client([
      { status: 302, headers: { location: "https://nav.tum.de:443/y" }, body: "" },
      ok("ok"),
    ]);
    expect(await explicit443.http.getText("https://campus.tum.de/x")).toBe("ok");
  });

  it("stops after 3 redirects", async () => {
    const hop = { status: 301, headers: { location: "https://campus.tum.de/again" }, body: "" };
    const { http } = client([hop, hop, hop, hop]);
    expect((await errorOf(http.getText("https://campus.tum.de/x"))).code).toBe("too_many_redirects");
  });

  it("retries 429/5xx honouring Retry-After, then gives up with the status", async () => {
    const r429 = { status: 429, headers: { "retry-after": "2" }, body: "" };
    const { http, sleep } = client([r429, ok("{}")]);
    await http.getJson("https://campus.tum.de/x");
    expect(sleep).toHaveBeenCalledWith(2000);
    const e5 = { status: 503, headers: {}, body: "" };
    const failing = client([e5, e5, e5, e5]);
    const err = await errorOf(failing.http.getText("https://campus.tum.de/x"));
    expect(err.code).toBe("http_status");
    expect(err.status).toBe(503);
    expect(failing.send).toHaveBeenCalledTimes(4);
  });

  // One deadline per call, retries and Retry-After sleeps included.
  describe("overall deadline", () => {
    function timed(responses, opts = {}) {
      let t = 0;
      const c = client(responses, { now: () => t, ...opts });
      c.sleep.mockImplementation(async (ms) => {
        t += ms;
      });
      c.send.mockImplementation(async (url, o) => {
        c.calls.push({ url: url.toString(), o, at: t });
        t += 1000; // every exchange takes 1 s
        return responses.shift();
      });
      return { ...c, clock: () => t };
    }

    it("stops retrying when the next Retry-After wait would pass the 15 s default", async () => {
      const r429 = { status: 429, headers: { "retry-after": "8" }, body: "" };
      const { http, send, clock } = timed([r429, r429, r429, r429]);
      const err = await errorOf(http.getText("https://campus.tum.de/x"));
      expect(err.code).toBe("http_status");
      expect(err.status).toBe(429);
      expect(send).toHaveBeenCalledTimes(2); // 1 s + 8 s + 1 s; another 8 s wait would end at 18 s
      expect(clock()).toBeLessThanOrEqual(15_000);
    });

    it("caps each exchange's timeout at what is left of the call", async () => {
      const r503 = { status: 503, headers: { "retry-after": "5" }, body: "" };
      const { http, calls } = timed([r503, r503, ok("x")]);
      expect(await http.getText("https://campus.tum.de/x")).toBe("x");
      expect(calls.map((c) => c.o.timeoutMs)).toEqual([10_000, 9_000, 3_000]);
    });

    it("honours the caller's deadline when it is sooner, and refuses once it has passed", async () => {
      const { http, calls, send } = timed([ok("a")], { deadline: 4_000 });
      await http.getText("https://campus.tum.de/x");
      expect(calls[0].o.timeoutMs).toBe(4_000);
      const late = timed([ok("b")], { deadline: 0 });
      expect((await errorOf(late.http.getText("https://campus.tum.de/x"))).code).toBe("deadline");
      expect(late.send).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("refuses a pacing wait past the limit: `timeout` for the call budget, `deadline` for the caller's", async () => {
      const own = timed([ok("a"), ok("b")], { minIntervalMs: 20_000, callBudgetMs: 15_000 });
      await own.http.getText("https://campus.tum.de/1");
      expect((await errorOf(own.http.getText("https://campus.tum.de/2"))).code).toBe("timeout");
      const caller = timed([ok("a"), ok("b")], { minIntervalMs: 20_000, deadline: 5_000 });
      await caller.http.getText("https://campus.tum.de/1");
      expect((await errorOf(caller.http.getText("https://campus.tum.de/2"))).code).toBe("deadline");
      expect(caller.send).toHaveBeenCalledTimes(1);
    });
  });

  it("never puts the path or query in an error", async () => {
    const { http } = client([{ status: 404, headers: {}, body: "" }]);
    const err = await errorOf(http.getText("https://campus.tum.de/secret/path?pToken=abc"));
    expect(err.message).toBe("safeHttp: http_status (campus.tum.de 404)");
    expect(JSON.stringify(err)).not.toContain("pToken");
  });

  it("paces requests to one host", async () => {
    let t = 0;
    const { http, sleep } = client([ok("a"), ok("b")], { minIntervalMs: 1000, now: () => t });
    await http.getText("https://campus.tum.de/1");
    t = 200;
    await http.getText("https://campus.tum.de/2");
    expect(sleep).toHaveBeenCalledWith(800);
  });

  it("sends the integrations User-Agent and counts requests and bytes", async () => {
    const { http, calls } = client([ok("hello")]);
    await http.getText("https://campus.tum.de/x");
    expect(calls[0].o.headers["user-agent"]).toMatch(/^vetta\.study integrations/);
    expect(http.stats).toEqual({ requests: 1, bytes: 5 });
  });

  it("getResponse hands back status and headers; a 304 is an http_status error", async () => {
    const { http } = client([
      ok("BEGIN:VCALENDAR", { headers: { etag: '"v1"' } }),
      { status: 304, headers: {}, body: "" },
    ]);
    const res = await http.getResponse("https://campus.tum.de/x");
    expect(res).toMatchObject({ status: 200, headers: { etag: '"v1"' }, body: "BEGIN:VCALENDAR" });
    const err = await errorOf(http.getResponse("https://campus.tum.de/x", { "if-none-match": '"v1"' }));
    expect(err).toMatchObject({ code: "http_status", status: 304 });
  });

  it("reports bad JSON without the body", async () => {
    const { http } = client([ok("<html>")]);
    expect((await errorOf(http.getJson("https://campus.tum.de/x"))).code).toBe("bad_json");
  });
});

describe("postForm (OAuth token request)", () => {
  const FIELDS = { grant_type: "client_credentials", client_id: "vetta", client_secret: "s3cr3t/value" };

  it("posts a urlencoded body to an allowlisted https host and parses the JSON", async () => {
    const { http, calls } = client([ok('{"access_token":"t","expires_in":300}')]);
    const out = await http.postForm("https://campus.tum.de/auth/token", FIELDS);
    expect(out).toEqual({ access_token: "t", expires_in: 300 });
    expect(calls[0].o.method).toBe("POST");
    expect(calls[0].o.body).toBe("grant_type=client_credentials&client_id=vetta&client_secret=s3cr3t%2Fvalue");
    expect(calls[0].o.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(calls[0].o.headers["user-agent"]).toMatch(/^vetta\.study integrations/);
  });

  it("refuses an unlisted host or http: before sending", async () => {
    const { http, send } = client([]);
    for (const url of ["https://evil.example/token", "http://campus.tum.de/token"])
      expect((await errorOf(http.postForm(url, FIELDS))).code).toBe("host_not_allowed");
    expect(send).not.toHaveBeenCalled();
  });

  it("never follows a redirect (the credentials would be re-sent) and never echoes the body in an error", async () => {
    const { http, send } = client([{ status: 302, headers: { location: "https://nav.tum.de/steal" }, body: "" }]);
    const err = await errorOf(http.postForm("https://campus.tum.de/auth/token", FIELDS));
    expect(err).toMatchObject({ code: "http_status", status: 302, host: "campus.tum.de" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(err.message)).not.toMatch(/s3cr3t|client_secret/);
  });

  it("a rejected grant is an http_status error with the status only", async () => {
    const { http } = client([{ status: 401, headers: {}, body: '{"error":"invalid_client","secret":"s3cr3t"}' }]);
    const err = await errorOf(http.postForm("https://campus.tum.de/auth/token", FIELDS));
    expect(err).toMatchObject({ code: "http_status", status: 401 });
    expect(err.message).not.toMatch(/s3cr3t|invalid_client/);
  });
});

describe("retryDelayMs", () => {
  it("caps waits and falls back to exponential back-off", () => {
    expect(retryDelayMs("5", 0)).toBe(5000);
    expect(retryDelayMs("600", 0)).toBe(10_000);
    expect(retryDelayMs(undefined, 1)).toBe(2000);
    expect(retryDelayMs("garbage", 0)).toBe(1000);
  });
});

describe("httpsSend", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // A fake request whose response trickles one byte forever: the socket never
  // goes idle, so only a whole-exchange deadline ends it.
  function trickle() {
    const req = new EventEmitter();
    req.destroyed = false;
    req.destroy = vi.fn(() => {
      req.destroyed = true;
    });
    req.end = () => {
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = {};
      req.cb(res);
      const timer = setInterval(() => res.emit("data", Buffer.from("x")), 1000);
      req.stop = () => clearInterval(timer);
    };
    vi.spyOn(https, "request").mockImplementation((_url, _opts, cb) => {
      req.cb = cb;
      return req;
    });
    return req;
  }

  it("times out the whole exchange, not just an idle socket", async () => {
    vi.useFakeTimers();
    const req = trickle();
    const pending = httpsSend(new URL("https://campus.tum.de/x?pToken=abc"), {
      headers: {},
      timeoutMs: 10_000,
      maxBytes: 1024 * 1024,
      lookup: () => {},
    });
    const caught = pending.catch((e) => e);
    await vi.advanceTimersByTimeAsync(10_500);
    const err = await caught;
    req.stop();
    expect(err).toBeInstanceOf(SafeHttpError);
    expect(err.code).toBe("timeout");
    expect(err.message).not.toContain("pToken");
    expect(req.destroy).toHaveBeenCalled();
  });

  it("sends a POST with its body (the OAuth token request) under the same deadline", async () => {
    const seen = {};
    vi.spyOn(https, "request").mockImplementation((_url, opts, cb) => {
      const req = new EventEmitter();
      req.destroy = vi.fn();
      req.end = (body) => {
        seen.method = opts.method;
        seen.body = body;
        const res = new EventEmitter();
        res.statusCode = 200;
        res.headers = {};
        cb(res);
        res.emit("data", Buffer.from("{}"));
        res.emit("end");
      };
      return req;
    });
    const res = await httpsSend(new URL("https://campus.tum.de/token"), {
      headers: {},
      timeoutMs: 10_000,
      maxBytes: 1024,
      lookup: () => {},
      method: "POST",
      body: "a=b",
    });
    expect(res.body).toBe("{}");
    expect(seen).toEqual({ method: "POST", body: "a=b" });
  });

  it("stops reading past the body cap", async () => {
    vi.useFakeTimers();
    const req = trickle();
    const caught = httpsSend(new URL("https://campus.tum.de/x"), {
      headers: {},
      timeoutMs: 60_000,
      maxBytes: 3,
      lookup: () => {},
    }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(5_000);
    const err = await caught;
    req.stop();
    expect(err.code).toBe("body_too_large");
    expect(req.destroy).toHaveBeenCalled();
  });
});
