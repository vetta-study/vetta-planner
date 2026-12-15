// @vitest-environment jsdom
//
// IDE pilot spec S8.1-S8.3 (docs/plans/2026-09-23-ide-tenant.md). RulesModal
// is only reachable on a tenant without the StudentGuide (App.jsx _hasGuide is
// false), i.e. never on tum, tum-sandbox or tudelft.
import fs from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCopyOverrides } from "../lib/i18n.js";
import { RulesModal } from "./RulesModal.jsx";

const flags = vi.hoisted(() => ({
  _isTUM: false,
  _isTUDelft: false,
  _hidePlanB: false,
  _hideSubmit: false,
  _hydratedDisplayConfig: {},
}));
vi.mock("../lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _isTUM() {
      return flags._isTUM;
    },
    get _isTUDelft() {
      return flags._isTUDelft;
    },
    get _hidePlanB() {
      return flags._hidePlanB;
    },
    get _hideSubmit() {
      return flags._hideSubmit;
    },
    get _hydratedDisplayConfig() {
      return flags._hydratedDisplayConfig;
    },
  };
});

const IDE_CONFIG = JSON.parse(fs.readFileSync("scripts/catalogues/tudelft-ide.config.json", "utf8"));

afterEach(() => {
  cleanup();
  setCopyOverrides({});
  Object.assign(flags, {
    _isTUM: false,
    _isTUDelft: false,
    _hidePlanB: false,
    _hideSubmit: false,
    _hydratedDisplayConfig: {},
  });
});

function text() {
  return document.body.textContent;
}

describe("RulesModal — IDE", () => {
  it("shows the IDE rule notes and wording, and drops bullets for features IDE turned off", () => {
    Object.assign(flags, { _hidePlanB: true, _hideSubmit: true, _hydratedDisplayConfig: IDE_CONFIG.displayConfig });
    setCopyOverrides(IDE_CONFIG.displayConfig.copy);
    render(<RulesModal open onClose={() => {}} />);
    for (const note of IDE_CONFIG.displayConfig.rulesNotes) expect(text()).toContain(note);
    expect(text()).toContain("The planner does not check timeslots");
    expect(text()).toContain("Register for at most 20 EC per quarter");
    expect(text()).toContain("IDEMXXXX (missing)");
    expect(text()).not.toContain("12 EC and a maximum of 19 EC");
    expect(text()).not.toContain("Mechanical Engineering");
    expect(text()).not.toContain("Compare Plans");
    expect(text()).not.toContain("Submit for Review");
  });
});

describe("RulesModal — other tenants", () => {
  it("TU Delft flags keep the Mechanical Engineering bullet", () => {
    flags._isTUDelft = true;
    render(<RulesModal open onClose={() => {}} />);
    expect(text()).toContain("MSc Mechanical Engineering");
  });

  it("with no hide flags and no notes, the Compare Plans and Submit bullets stay and nothing is appended", () => {
    render(<RulesModal open onClose={() => {}} />);
    expect(text()).toContain("Compare Plans");
    expect(text()).toContain("Submit for Review");
    expect(screen.getAllByRole("listitem").length).toBe(14);
  });
});
