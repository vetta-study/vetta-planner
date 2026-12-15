// A short confirmation ("Added to shortlist"). DESIGN.md "Toast": dark
// #121619, radius 12. No toast primitive is exported elsewhere in src/, so
// the guide has its own (06-spec §4.2). role="status" so it is announced.

import { useEffect } from "react";
import { bd } from "../../lib/theme.js";

const TOAST_MS = 2500;

export function Toast({ message, onDone }) {
  useEffect(() => {
    if (!message) return undefined;
    const id = setTimeout(onDone, TOAST_MS);
    return () => clearTimeout(id);
  }, [message, onDone]);
  return (
    <div
      role="status"
      style={{
        position: "fixed",
        left: "50%",
        // Above the Filter/Shortlist bar, which itself sits on the disclaimer footer.
        bottom: "calc(var(--disclaimer-h, 0px) + 88px)",
        transform: "translateX(-50%)",
        zIndex: 40,
        pointerEvents: "none",
      }}
    >
      {message ? (
        <div
          style={{
            background: "#121619",
            color: "#fff",
            borderRadius: 12,
            padding: "10px 16px",
            fontFamily: bd,
            fontSize: 14,
            boxShadow: "0 6px 20px rgba(18,22,25,.25)",
            whiteSpace: "nowrap",
          }}
        >
          {message}
        </div>
      ) : null}
    </div>
  );
}
