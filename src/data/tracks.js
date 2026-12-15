// Track + profile definitions for TU Delft MSc Aerospace Engineering.
// Source of truth: previously inlined in src/App.jsx.

export const TRACKS = {
  ASM: {
    name: "Aerospace Structures & Materials",
    abbr: "ASM",
    profiles: {
      MM: "Materials & Manufacturing",
      DSS: "Design & Safety of Structures",
      SFS: "Structures for Space",
    },
  },
  AWE: {
    name: "Aerodynamics & Wind Energy",
    abbr: "AWE",
    profiles: { AERO: "Aerodynamics", WE: "Wind Energy" },
  },
  CO: {
    name: "Control & Operations",
    abbr: "CO",
    profiles: { CS: "Control & Simulation", OE: "Operations & Environment" },
  },
  FPP: {
    name: "Flight Performance & Propulsion",
    abbr: "FPP",
    profiles: { AD: "Flight Performance", PS: "Propulsion & Power Systems" },
  },
  SP: {
    name: "Space",
    abbr: "SP",
    profiles: {
      SE: "Space Engineering",
      SF: "Spacecraft Dynamics",
      PE: "Planetary Exploration",
    },
  },
};

// Courses that are mandatory for registration regardless of plan choices.
export const REG_REQUIRED = {
  WM0324LR: true,
  TPM302B: true,
  WM0203TU: true,
  AE4898: true,
  AE4006E: true,
  AE4010: true,
};
