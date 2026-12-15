import { _themeVariant } from "../../lib/tenantFlags.js";
import { bd, P, T } from "../../lib/theme.js";

// Category / status chip. Under Cool mist this is the module card's ONLY
// category signal — the coloured left stripe is dropped there — so it carries
// a little more weight: pill radius, a readable 10px label, and the category
// colour as its own ink on a tint of itself (DESIGN.md → "Module card — three
// signals"). The flat variants keep the small square uppercase tag they had.
//
// `variant` ("filled" | "outline" | "tint") is the provenance-pill weight
// system (DESIGN.md → "Module card — three signals"): core/profile/elective
// share ONE brand hue and are told apart by weight instead of hue. It always
// reads P.brandFill/P.cyanLt/P.cyanDk directly rather than `props.bg`, so a
// caller passing a hex override (e.g. PlanCard's Plan-B `accent`) MUST omit
// `variant` to keep the legacy bg-derived styling — courseHelpers.pillVariant()
// already returns null/undefined for every category-based pill (PPD, ME,
// CUSTOM, TUM's mastermodule/category buckets), which keep their own hues.
export var Pill = (props) => {
  var mist = _themeVariant === "mist";
  var variant = props.variant;
  var weight =
    variant === "filled"
      ? { background: P.brandFill, color: "#FFFFFF", border: "1px solid transparent" }
      : variant === "outline"
        ? { background: P.cyanLt, color: P.cyanDk, border: `1px solid ${P.cyanDk}` }
        : variant === "tint"
          ? { background: P.cyanLt, color: P.cyanDk, border: "none" }
          : {
              background: `${props.bg}${mist ? "1A" : "15"}`,
              color: props.bg,
              border: mist ? "none" : `1px solid ${props.bg}25`,
            };
  return (
    <span
      style={{
        display: "inline-flex",
        fontSize: mist ? 10 : 9,
        fontWeight: 700,
        padding: mist ? "2px 9px" : "2px 8px",
        borderRadius: mist ? T.rPill : T.rSm,
        letterSpacing: mist ? 0.3 : 1,
        textTransform: mist ? "none" : "uppercase",
        fontFamily: bd,
        lineHeight: "16px",
        // Mist only: a pill that wraps stops looking like a pill. The flat
        // variants keep the wrapping they shipped with.
        whiteSpace: mist ? "nowrap" : undefined,
        ...weight,
      }}
    >
      {props.children}
    </span>
  );
};
