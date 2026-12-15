// Single source of truth for the public contact address.
export const CONTACT_EMAIL = "contact@example.com";

// Marketing site's contact page — routes through api/growth-intake.js so a
// submission lands in the Owner Growth pipeline automatically, instead of
// dying in a personal mailto thread. Prefer this over a mailto: link for any
// "talk to us about your university" CTA.
export const MARKETING_CONTACT_URL = "/contact";
