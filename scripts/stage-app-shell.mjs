// Vercel serves a file that exists before it applies a rewrite, so a built dist/index.html would
// answer "/" and the rewrite that proxies "/" to the marketing site would never run. The app shell
// is served as /app.html instead; vercel.json's catch-all rewrite points every app route there.
import { renameSync } from "node:fs";

renameSync("dist/index.html", "dist/app.html");
