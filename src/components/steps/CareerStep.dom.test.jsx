// @vitest-environment jsdom
//
// IDE pilot spec S9 (docs/plans/2026-09-23-ide-tenant.md): About You lists the
// tenant's career set. With professionSet "ide" it shows the IDE families and
// no Aerospace role; without the key it shows the Aerospace list as before.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IDE_PROFESSION_FAMILIES, IDE_PROFESSIONS } from "../../data/professions-ide.js";
import { PROFESSION_FAMILIES, PROFESSIONS } from "../../data/professions.js";
import { CareerStep } from "./CareerStep.jsx";

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));

const display = vi.hoisted(() => ({ config: {} }));
vi.mock("../../lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _hydratedDisplayConfig() {
      return display.config;
    },
  };
});

afterEach(() => {
  cleanup();
  display.config = {};
});

function renderStep() {
  const noop = () => {};
  return render(
    <CareerStep
      navStep={noop}
      _aboutYouBackStep={1}
      tenantName="Test"
      _logoName="Test"
      _isExplicitTenant
      _hasGuide={false}
      openGuide={noop}
      _stepFlow={["track", "aboutYou", "planner"]}
      profInfoRef={{ current: null }}
      profInfoOpen={false}
      setProfInfoOpen={noop}
      ambitionCode=""
      setAmbitionCode={noop}
      setAmbitions={noop}
      customProfession={null}
      setCustomProfession={noop}
      customAmbitionOpen={false}
      setCustomAmbitionOpen={noop}
      customAmbitionText=""
      setCustomAmbitionText={noop}
      customAmbitionLoading={false}
      setCustomAmbitionLoading={noop}
      customAmbitionError=""
      setCustomAmbitionError={noop}
      findProfession={() => null}
      skills=""
      setSkills={noop}
      profile=""
      setAboutDone={noop}
      fetchColumnSuggestions={noop}
    />
  );
}

describe("CareerStep — profession set (IDE S9)", () => {
  it("professionSet ide: IDE families and roles, no Aerospace role", () => {
    display.config = { professionSet: "ide" };
    renderStep();
    for (const fam of IDE_PROFESSION_FAMILIES) expect(screen.getByRole("radiogroup", { name: fam.label })).toBeTruthy();
    for (const p of IDE_PROFESSIONS) expect(screen.getByText(p.name)).toBeTruthy();
    for (const p of PROFESSIONS) expect(screen.queryByText(p.name)).toBeNull();
    expect(screen.getAllByRole("radio")).toHaveLength(IDE_PROFESSIONS.length);
  });

  it("zero change: no professionSet shows the Aerospace list exactly", () => {
    renderStep();
    for (const fam of PROFESSION_FAMILIES) expect(screen.getByRole("radiogroup", { name: fam.label })).toBeTruthy();
    expect(screen.getAllByRole("radio")).toHaveLength(PROFESSIONS.length);
    for (const p of IDE_PROFESSIONS) expect(screen.queryByText(p.name)).toBeNull();
  });
});
