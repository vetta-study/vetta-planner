// Button styles shared by the Integrations page's tables (connections, API
// keys): 44 px touch targets, one ghost and one filled variant.

import { bd, P, T } from "../../lib/theme.js";

const BTN = {
  fontSize: 13,
  fontWeight: 600,
  fontFamily: bd,
  minHeight: 44,
  padding: "0 16px",
  borderRadius: T.rBtn,
  cursor: "pointer",
  whiteSpace: "nowrap",
};
export const GHOST = { ...BTN, border: `1px solid ${P.border}`, background: P.card, color: P.slate };
export const FILLED = { ...BTN, fontWeight: 700, border: "none", background: P.brandFill, color: "#fff" };
export const DISABLED = { opacity: 0.55, cursor: "not-allowed" };
