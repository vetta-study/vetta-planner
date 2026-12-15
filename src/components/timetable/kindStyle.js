import { P } from "../../lib/theme.js";

// Getters, not values: P is mutated in place by applyThemePalette() and
// applyBranding() after this module has been evaluated, so a plain object
// literal would freeze the flat pre-branding colours.
export const KIND_STYLE = {
  lecture: {
    get bg() {
      return P.cyanLt;
    },
    get border() {
      return P.cyanBd;
    },
    get ink() {
      return P.cyanDk;
    },
    label: "Lecture",
  },
  tutorial: {
    get bg() {
      return P.greenLt;
    },
    get border() {
      return P.greenBd;
    },
    get ink() {
      return P.green;
    },
    label: "Tutorial",
  },
  lab: {
    get bg() {
      return P.purpleLt2;
    },
    get border() {
      return P.purpleBd;
    },
    get ink() {
      return P.purple;
    },
    label: "Lab",
  },
  exam: {
    get bg() {
      return P.redLt;
    },
    get border() {
      return P.redBd;
    },
    get ink() {
      return P.red;
    },
    label: "Exam",
  },
};
