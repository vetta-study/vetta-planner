// Dialog heights in inline styles. `dvh` tracks the visible viewport (iOS `vh`
// is the height with the toolbars hidden, so a 90vh dialog runs under them),
// but an inline style has no CSS fallback: a browser without `dvh` drops the
// whole declaration and the dialog loses its max height. So pick the unit once.
const HAS_DVH = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("height", "1dvh");

export function dvh(n) {
  return `${n}${HAS_DVH ? "dvh" : "vh"}`;
}
