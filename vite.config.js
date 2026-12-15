import {defineConfig} from "vite";
import react from "@vitejs/plugin-react";
import {sentryVitePlugin} from "@sentry/vite-plugin";

// Source maps exist so Sentry can name a real file and line instead of a
// scrambled one. `sourcemap: "hidden"` below writes the .map files but omits
// the //# sourceMappingURL comment, and the plugin DELETES them after upload,
// so they reach Sentry and never reach a visitor — src/lib/planSolver.js is
// kept out of the client bundle on purpose and shipping readable maps would
// undo that kind of care elsewhere too.
//
// Needs SENTRY_AUTH_TOKEN + SENTRY_ORG + SENTRY_PROJECT at BUILD time (Vercel
// env). Without the token the plugin is left out entirely rather than failing
// the build — a missing token must never block a deploy, and a local `npm run
// build` has no business uploading anything.
const sentryUpload = process.env.SENTRY_AUTH_TOKEN
  ? [
      sentryVitePlugin({
        authToken: process.env.SENTRY_AUTH_TOKEN,
        org: process.env.SENTRY_ORG,
        project: process.env.SENTRY_PROJECT,
        sourcemaps: { filesToDeleteAfterUpload: ["dist/**/*.map"] },
        telemetry: false,
      }),
    ]
  : [];

// Inline the generated CSS (<2kB) into the HTML <style> tag so the stylesheet
// is not a render-blocking resource and saves a round-trip on first load.
function inlineCssPlugin() {
  return {
    name: "inline-css",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        if (!ctx.bundle) return html;
        for (const [fileName, chunk] of Object.entries(ctx.bundle)) {
          if (fileName.endsWith(".css") && chunk.type === "asset") {
            const escaped = fileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            html = html.replace(
              new RegExp(`<link[^>]+${escaped}[^>]*>`, "g"),
              `<style>${chunk.source}</style>`,
            );
          }
        }
        return html;
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), inlineCssPlugin(), ...sentryUpload],
  build: {
    outDir: "dist",
    // Only generate maps when they will actually be uploaded AND deleted.
    // Without the token the plugin is absent, so maps would survive in dist/
    // and ship to visitors — worse than having none. Verified 2026-08-29: a
    // tokenless `npm run build` left every .map in dist/ until this was tied
    // to the same condition as the plugin.
    sourcemap: process.env.SENTRY_AUTH_TOKEN ? "hidden" : false,
    rollupOptions: {
      output: {
        // Vendor chunks — keep heavy deps in separate cacheable chunks.
        // Function form, not the object form: vite 8 builds with rolldown,
        // which dropped the object form entirely (dependabot #92 died on
        // "manualChunks is not a function"). Rollup accepts both, so this
        // behaves identically on the vite 5 we ship today.
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('@clerk/')) return 'vendor-clerk';
          // Sentry is dynamically imported AND lives on its own chunk so it's
          // never on the critical render path.
          if (id.includes('@sentry/')) return 'vendor-sentry';
          if (/node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id))
            return 'vendor-react';
        }
      }
    }
  },
  server: {
    port: 5173
  },
  preview: {
    host: '127.0.0.1',
  }
});
