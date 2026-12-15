// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { resetLocaleToEnglish } from "../lib/i18n.js";
import ProfessionSkillsCard from "./ProfessionSkillsCard.jsx";

afterEach(() => {
  cleanup();
  resetLocaleToEnglish();
});

function verifiedProfession(skillsMeta, overrides = {}) {
  return {
    skills: skillsMeta.map((skill) => skill.name),
    skillsMeta,
    source: "agent_verified",
    sourceUrls: [],
    ...overrides,
  };
}

describe("ProfessionSkillsCard verified evidence label", () => {
  it("names only ESCO for a taxonomy-only verified profile", () => {
    render(
      <ProfessionSkillsCard profession={verifiedProfession([{ name: "Orbital mechanics", provenance: "taxonomy" }])} />
    );

    expect(screen.getByText("Verified against the EU ESCO taxonomy")).toBeTruthy();
    expect(screen.queryByText(/job postings/)).toBeNull();
  });

  it("names only job postings without claiming stale evidence is live", () => {
    render(
      <ProfessionSkillsCard
        profession={verifiedProfession(
          [{ name: "Python", provenance: "postings", evidence: "Python ist von Vorteil" }],
          { postingsStale: true }
        )}
      />
    );

    expect(screen.getByText("Verified against job postings")).toBeTruthy();
    expect(screen.queryByText(/live job postings/)).toBeNull();
    expect(screen.queryByText(/EU ESCO taxonomy/)).toBeNull();
  });

  it("retains the combined wording when both evidence types are present", () => {
    render(
      <ProfessionSkillsCard
        profession={verifiedProfession([
          { name: "Orbital mechanics", provenance: "taxonomy" },
          { name: "Python", provenance: "postings", evidence: "Python ist von Vorteil" },
        ])}
      />
    );

    expect(screen.getByText("Verified against the EU ESCO taxonomy and job postings")).toBeTruthy();
  });
});
