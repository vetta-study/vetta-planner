// Webfonts for the TUM / TU Delft Corporate Design (DESIGN.md: Helvetica-family
// grotesque for text, IBM Plex Mono for tabular figures and code).
//
// Self-hosted rather than fetched from fonts.googleapis.com. The production CSP
// sends `style-src 'self' 'unsafe-inline'` and `font-src 'self' data:`, so the
// <link> this replaces was refused by the browser on every production page load
// and both tenants silently fell back to Helvetica Neue / Arial. Dev sends no
// CSP header, which is why the corporate design looked correct locally and in
// every demo run from a laptop.
//
// This module is only ever reached through a dynamic import() in main.jsx, so
// Vite emits it as its own chunk and non-corporate tenants still download none
// of it.

import "@fontsource/arimo/latin-400.css";
import "@fontsource/arimo/latin-500.css";
import "@fontsource/arimo/latin-600.css";
import "@fontsource/arimo/latin-700.css";

import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "@fontsource/ibm-plex-mono/latin-600.css";
