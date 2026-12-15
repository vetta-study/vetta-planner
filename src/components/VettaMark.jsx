// The Vetta mountain logo (same artwork as public/favicon.svg and the marketing site's Mark.astro).
// Fixed brand colours, deliberately not taken from P: applyBranding() repaints P per tenant, and the
// logo must not turn TUM blue on /tum. `dark` is the variant for dark backgrounds.
export function VettaMark({ size = 24, dark = false }) {
  return (
    <svg
      viewBox="20 14 320 320"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      strokeLinejoin="miter"
      strokeMiterlimit="10"
      strokeLinecap="square"
      style={{ display: "block", flex: "none" }}
    >
      <path
        d="M40 300 180 60 320 300M95 300l55-95M210 205l55 95"
        stroke={dark ? "#FFFFFF" : "#1B1340"}
        strokeWidth="26"
      />
      <path d="M165 180l15-26 15 26" stroke={dark ? "#FFD635" : "#6932EB"} strokeWidth="20" />
    </svg>
  );
}
