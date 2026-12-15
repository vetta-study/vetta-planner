// Load .env.local first (Vercel CLI convention), then fall back to .env.
import { config } from "dotenv";
config({ path: ".env.local" });
config({ path: ".env" });

/** @type {import('drizzle-kit').Config} */
export default {
  schema: "./db/schema.js",
  out: "./db/migrations",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL,
  },
  verbose: true,
  strict: true,
};
