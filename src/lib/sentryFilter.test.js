import { describe, expect, it } from "vitest";
import { isBrowserNoise } from "./sentryFilter.js";

const ev = (value, filenames, type = "Error") => ({
  exception: {
    values: [
      {
        type,
        value,
        ...(filenames ? { stacktrace: { frames: filenames.map((filename) => ({ filename })) } } : {}),
      },
    ],
  },
});

describe("isBrowserNoise — drops", () => {
  it("stack overflow whose every frame is the HTML document (JAVASCRIPT-REACT-S)", () => {
    expect(
      isBrowserNoise(ev("Maximum call stack size exceeded", ["https://www.vetta.study/tum", "/tum", "/tudelft/browse"]))
    ).toBe(true);
  });

  it("frames only in browser extensions", () => {
    expect(isBrowserNoise(ev("x is undefined", ["chrome-extension://abc/content.js"]))).toBe(true);
    expect(isBrowserNoise(ev("x", ["safari-web-extension://abc/inject.js", "moz-extension://d/e.js"]))).toBe(true);
  });

  it("window.ethereum noise, even without a stack", () => {
    expect(isBrowserNoise(ev("Cannot read properties of undefined (reading 'window.ethereum.selectedAddress')"))).toBe(
      true
    );
    expect(isBrowserNoise({ message: "window.ethereum.selectedAddress = undefined" })).toBe(true);
  });

  it("plain cross-origin 'Script error.'", () => {
    expect(isBrowserNoise(ev("Script error.", null))).toBe(true);
    expect(isBrowserNoise({ message: "Script error." })).toBe(true);
  });
});

describe("isBrowserNoise — keeps", () => {
  it("any frame from our /assets/ bundle, even mixed with document frames", () => {
    expect(
      isBrowserNoise(ev("Maximum call stack size exceeded", ["/tum", "https://www.vetta.study/assets/index-abc.js"]))
    ).toBe(false);
  });

  it("an ethereum-looking message thrown inside our bundle", () => {
    expect(isBrowserNoise(ev("window.ethereum is undefined", ["https://www.vetta.study/assets/App-1.js"]))).toBe(false);
  });

  it("errors with no stack at all (captureException from our handlers)", () => {
    expect(isBrowserNoise(ev("Plan save failed", null))).toBe(false);
    expect(isBrowserNoise({ message: "Something went wrong" })).toBe(false);
    expect(isBrowserNoise({})).toBe(false);
  });

  it("chunk-load errors, whatever their frames", () => {
    expect(
      isBrowserNoise(ev("Failed to fetch dynamically imported module: https://www.vetta.study/assets/x.js", ["/tum"]))
    ).toBe(false);
    expect(isBrowserNoise(ev("Importing a module script failed.", null))).toBe(false);
  });

  it("frames in some other script file (not a document, not an extension)", () => {
    expect(isBrowserNoise(ev("boom", ["https://cdn.example.com/lib.js"]))).toBe(false);
  });

  it("only anonymous/native frames: treated as no stack", () => {
    expect(isBrowserNoise(ev("boom", ["<anonymous>", "[native code]"]))).toBe(false);
  });
});
