// @vitest-environment jsdom
// Tests for useUrlParam — generic ?key=value URL-backed state. Extracted from
// useStepNav.dom.test.jsx's harness pattern once track/profile deep-linking
// needed the identical URL-merge mechanics. See useStepNav.dom.test.jsx for
// the step-specific (numeric, push-by-default) behavior; this file covers the
// generic hook plus the string/replace-by-default shape track/profile use.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { useUrlParam } from "./useUrlParam.js";

afterEach(() => {
  cleanup();
});

function identity(v) {
  return v;
}

function Harness({ fallback, sanitize, defaultReplace }) {
  const { value, setValue } = useUrlParam("track", { fallback, sanitize, defaultReplace });
  const location = useLocation();
  return (
    <div>
      <div data-testid="value">{value}</div>
      <div data-testid="search">{location.search}</div>
      <button type="button" onClick={() => setValue("AER")}>
        setAER
      </button>
      <button type="button" onClick={() => setValue("STR", { replace: false })}>
        setSTRPush
      </button>
    </div>
  );
}

// Simulates the App.jsx pattern: a value that passes through provisionally
// until an async "catalogue" resolves, then gets validated/clamped once.
function AsyncClampHarness({ validCodes }) {
  const [ready, setReady] = useState(false);
  const { value, setValue } = useUrlParam("track", {
    fallback: "",
    sanitize: (code) => (!code || !ready ? code : validCodes.includes(code) ? code : ""),
    defaultReplace: true,
  });
  useEffect(() => {
    setReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (ready) setValue(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
  return (
    <div>
      <div data-testid="value">{value}</div>
      <div data-testid="ready">{String(ready)}</div>
    </div>
  );
}

// Reproduces the exact cross-field cascade App.jsx relies on: `step`'s
// sanitize reads another key's CURRENT value (like sanitizeStep reads
// `track`) each render. When that other key changes via its own setValue,
// step's own sync effect must notice (params changed) and correct BOTH its
// internal state and its own stale URL param — not just the state.
function CascadeHarness() {
  const { value: gate, setValue: setGate } = useUrlParam("gate", {
    fallback: "open",
    sanitize: identity,
    defaultReplace: true,
  });
  const sanitizeStep = (n) => (gate !== "open" ? 0 : n);
  const { value: step } = useUrlParam("step", {
    fallback: 0,
    sanitize: sanitizeStep,
    parse: Number,
    serialize: String,
    defaultReplace: false,
  });
  const location = useLocation();
  return (
    <div>
      <div data-testid="step">{step}</div>
      <div data-testid="search">{location.search}</div>
      <button type="button" onClick={() => setGate("closed")}>
        closeGate
      </button>
    </div>
  );
}

function BackButton() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(-1)}>
      back
    </button>
  );
}

function renderHarness({ initialEntries, fallback, sanitize = identity, defaultReplace = false }) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <Harness fallback={fallback} sanitize={sanitize} defaultReplace={defaultReplace} />
      <BackButton />
    </MemoryRouter>
  );
}

describe("useUrlParam", () => {
  it("reads a valid value from the URL on mount", () => {
    renderHarness({ initialEntries: ["/tum?track=ASM"], fallback: "" });
    expect(screen.getByTestId("value").textContent).toBe("ASM");
  });

  it("stamps a non-empty fallback onto a URL with no ?key", () => {
    renderHarness({ initialEntries: ["/tum"], fallback: "ASM" });
    expect(screen.getByTestId("value").textContent).toBe("ASM");
    expect(screen.getByTestId("search").textContent).toBe("?track=ASM");
  });

  it("stamps nothing (deletes, not `key=`) when the fallback is empty", () => {
    renderHarness({ initialEntries: ["/tum"], fallback: "" });
    expect(screen.getByTestId("value").textContent).toBe("");
    expect(screen.getByTestId("search").textContent).toBe("");
  });

  it("setValue with defaultReplace:true does not create a Back entry", () => {
    renderHarness({ initialEntries: ["/tum?track=ASM"], fallback: "", defaultReplace: true });
    fireEvent.click(screen.getByText("setAER"));
    expect(screen.getByTestId("value").textContent).toBe("AER");
    fireEvent.click(screen.getByText("back"));
    expect(screen.getByTestId("value").textContent).toBe("AER");
  });

  it("setValue(v,{replace:false}) overrides defaultReplace and creates a Back entry", () => {
    renderHarness({ initialEntries: ["/tum?track=ASM"], fallback: "", defaultReplace: true });
    fireEvent.click(screen.getByText("setSTRPush"));
    expect(screen.getByTestId("value").textContent).toBe("STR");
    fireEvent.click(screen.getByText("back"));
    expect(screen.getByTestId("value").textContent).toBe("ASM");
  });

  it("merge-preserves unrelated query params", () => {
    renderHarness({ initialEntries: ["/tum?step=3&track=ASM"], fallback: "" });
    fireEvent.click(screen.getByText("setAER"));
    expect(screen.getByTestId("search").textContent).toContain("step=3");
    expect(screen.getByTestId("search").textContent).toContain("track=AER");
  });

  it("sanitize clamps an invalid value to empty and deletes the param", () => {
    renderHarness({
      initialEntries: ["/tum?track=BOGUS"],
      fallback: "",
      sanitize: (c) => (c === "ASM" ? c : ""),
    });
    expect(screen.getByTestId("value").textContent).toBe("");
    expect(screen.getByTestId("search").textContent).toBe("");
  });

  it("async clamp: value passes through provisionally, then clamps once the catalogue is ready", () => {
    render(
      <MemoryRouter initialEntries={["/tum?track=BOGUS"]}>
        <AsyncClampHarness validCodes={["ASM"]} />
      </MemoryRouter>
    );
    // After the ready effect + clamp effect settle, an invalid code is cleared.
    expect(screen.getByTestId("ready").textContent).toBe("true");
    expect(screen.getByTestId("value").textContent).toBe("");
  });

  it("a cross-field cascade (another key's sanitize-relevant value changing) corrects BOTH state and this key's own stale URL param", () => {
    render(
      <MemoryRouter initialEntries={["/x?gate=open&step=3"]}>
        <CascadeHarness />
      </MemoryRouter>
    );
    expect(screen.getByTestId("step").textContent).toBe("3");
    fireEvent.click(screen.getByText("closeGate"));
    // step's own setValue was never called — only `gate`'s was. step's
    // sanitize (reading the now-closed gate) must still re-run and, critically,
    // rewrite ?step= too, not just its in-memory value.
    expect(screen.getByTestId("step").textContent).toBe("0");
    expect(screen.getByTestId("search").textContent).toContain("gate=closed");
    expect(screen.getByTestId("search").textContent).toContain("step=0");
  });
});
