// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Single config module for build-time environment values. Every var is read
// literally (const X = import.meta.env.VITE_...) so Vite's static replacement
// keeps working — never read import.meta.env with a dynamic key.

export const CLERK_PUBLISHABLE_KEY = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
export const FEEDBACK_URL = import.meta.env.VITE_FEEDBACK_URL;
export const BACKEND_ENABLED = import.meta.env.VITE_BACKEND_ENABLED === "true";
export const POSTHOG_KEY = import.meta.env.VITE_POSTHOG_KEY;
export const POSTHOG_HOST = import.meta.env.VITE_POSTHOG_HOST || "https://eu.i.posthog.com";
// Raw value — call sites keep their own fallbacks ("dev" in posthog, undefined in sentry).
export const COMMIT_SHA = import.meta.env.VITE_COMMIT_SHA;
export const SENTRY_DSN = import.meta.env.VITE_SENTRY_DSN;
export const MODE = import.meta.env.MODE;
export const DEV = import.meta.env.DEV;
