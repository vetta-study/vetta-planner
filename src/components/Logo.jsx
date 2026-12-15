import { P } from "../lib/theme.js";
import { VettaMark } from "./VettaMark.jsx";

var TUM_BLUE = "#0065BD";

export var Logo = (props) => {
  var name = props.name || "";
  var munichFill = props.dark ? "#fff" : TUM_BLUE;
  var delftFill = props.dark ? "#fff" : "#1A1A1A";
  var munichLg = props.size === "lg";
  var munichTextSize = munichLg ? 15 : 11;
  var munichImgHeight = munichLg ? 72 : 40;
  var munichTextStyle = {
    fontFamily: "Arial,Helvetica,sans-serif",
    fontSize: munichTextSize,
    fontWeight: 400,
    color: munichFill,
  };

  if (name.indexOf("Munich") >= 0) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: munichLg ? 20 : 16 }}>
        <div style={{ lineHeight: 1.25, textAlign: "right" }}>
          <div style={munichTextStyle}>Technische</div>
          <div style={munichTextStyle}>Universität</div>
          <div style={munichTextStyle}>München</div>
        </div>
        <img
          src="/tum-logo-cropped.png"
          height={munichImgHeight}
          style={{
            display: "block",
            background: "#fff",
          }}
          alt="TU Munich logo"
        />
      </div>
    );
  }

  if (name.indexOf("Delft") >= 0) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
        <img
          src="/tud-logo.jpg"
          height={32}
          style={{
            display: "block",
            background: "#fff",
            padding: props.dark ? "4px 6px" : 0,
          }}
          alt="TU Delft logo"
        />
        <div style={{ width: 1, height: 26, background: delftFill, opacity: 0.4 }} />
        <div style={{ lineHeight: 1.25 }}>
          <div style={{ fontFamily: "Arial,Helvetica,sans-serif", fontSize: 11.5, fontWeight: 700, color: delftFill }}>
            Delft
          </div>
          <div style={{ fontFamily: "Arial,Helvetica,sans-serif", fontSize: 11.5, fontWeight: 400, color: delftFill }}>
            University of
          </div>
          <div style={{ fontFamily: "Arial,Helvetica,sans-serif", fontSize: 11.5, fontWeight: 400, color: delftFill }}>
            Technology
          </div>
        </div>
      </div>
    );
  }

  // Generic wordmark — shown at the root URL, for unknown tenants, or
  // briefly while tenant branding is still loading.
  var genericFill = props.dark ? "#fff" : P.navy;
  var markSize = props.size === "lg" ? 40 : 26;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: markSize / 3 }}>
      <VettaMark size={markSize} dark={props.dark} />
      <span style={{ fontSize: markSize * 0.85, fontWeight: 700, letterSpacing: "-0.01em", color: genericFill }}>
        Vetta
      </span>
    </div>
  );
};
