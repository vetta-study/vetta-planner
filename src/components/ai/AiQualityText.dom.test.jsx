// @vitest-environment jsdom
// The score line under an AI card stayed English for German students
// ("Strong match · 100/100") — found in production QA 2026-10-04.
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../lib/i18n.js";
import { AiQualityText } from "./AiQualityText.jsx";

afterEach(() => {
  cleanup();
  setLocale("en");
});

describe("AiQualityText", () => {
  it("renders the English label by default", () => {
    const { container } = render(<AiQualityText quality={{ label: "strong_match", score: 100 }} />);
    expect(container.textContent).toBe("Strong match · 100/100");
  });

  it("translates every label for a German student", () => {
    setLocale("de");
    const cases = [
      ["strong_match", "Sehr passend · 84/100"],
      ["good_match", "Passend · 84/100"],
      ["valid_option", "Gültige Option · 84/100"],
    ];
    for (const [label, expected] of cases) {
      const { container } = render(<AiQualityText quality={{ label, score: 84 }} />);
      expect(container.textContent).toBe(expected);
      cleanup();
    }
  });
});
