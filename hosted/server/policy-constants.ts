// Policy values more than one bundle needs: the account Worker and its
// frontend, or the account and relay Workers. This module imports nothing, for
// the reason `./providers.js` does not either: `./policy` reaches the OAuth
// client secrets through `providerBindings`, and docs/specs/security-hosted.md
// -> "Origin boundary" has an auditor inspect the frontend import graph. The
// account screen takes its constants from here so that graph never walks back
// to the module holding the secrets.

// How long after signing in a login still counts as recent enough to connect a
// provider. The packed adapter enforces it as Better Auth's `session.freshAge`
// and the account screen gates its buttons on the same window, so the two would
// desync silently on a pgstencil bump: a UI that offers "connect" for a login
// the server has already stopped accepting 302s to /login?error=. One value,
// and `hosted/server/tests/policy.test.ts` pins it to what the adapter builds.
export const LOGIN_FRESH_AGE_MS = 10 * 60 * 1000;

// The recent-login window as the account screen and its errors spell it.
export const RECENT_LOGIN_WINDOW = `${LOGIN_FRESH_AGE_MS / 60_000} minutes`;

// How long an enrollment's device code lives (the relay mints it) and how long
// an approval waits for its poll (the account writes it).
export const ENROLLMENT_TTL_MS = 10 * 60 * 1000;

// Seconds a Burrow waits between enrollment polls (the relay answers it from
// begin): inside `MIN_ENROLL_POLL_INTERVAL_S`–`MAX_ENROLL_POLL_INTERVAL_S`, or
// every shipped Burrow refuses the begin. The account screen re-reads an
// approval's result at the same pace.
export const ENROLLMENT_POLL_INTERVAL_S = 5;

// The Hosted terms version the sign-in notice names and an account accepts by
// continuing: the revision date both policy pages print
// (`website/src/components/HostedPolicyLayout.tsx`), which
// `hosted/server/tests/policy.test.ts` pins this to. A new version is a new
// acceptance row, never an edit of an old one. Moving it needs that version's
// archive: `website/src/pages/policy-archive.test.tsx` says how.
export const TERMS_VERSION = "2026-11-15";

// Where a terms version's own text stays, unchanged, once published.
export const termsArchiveUrl = (version: string) => `https://dormouse.sh/terms/${version}/`;

// Where Stripe returns the browser from Checkout and the customer portal: an
// account page on the account origin.
export const BILLING_RETURN_PATH = "/billing";

// Speaks one account may make per UTC day (the voice Worker's cap), which
// checkout discloses before purchase.
export const VOICE_DAILY_CAP = 500;

// Every billing route's answer while billing is closed, which the account page
// reads as closed rather than as an outage.
export const CHECKOUT_CLOSED = "Checkout is not open yet.";

// Checkout's answer when the price the page showed is no longer the one it
// would charge: the page reloads the price and asks for agreement again.
export const PRICE_CHANGED = "The price has changed. Check the new price and agree again.";

// The plans checkout sells, by the names a checkout request, `status()`, and
// the billing metrics use.
export const BILLING_PLANS = ["monthly", "yearly", "founding"] as const;
export type Plan = (typeof BILLING_PLANS)[number];

// A purchase that ends within this many days of starting is a refund: its
// seat returns to its cohort. The 30-day guarantee the page states runs as long.
export const REFUND_DAYS = 30;
export const isPlan = (plan: unknown): plan is Plan => (BILLING_PLANS as readonly unknown[]).includes(plan);

// The initials the founders row shows, never a name: 1–3 code points, none a
// control, format, or line or paragraph separator, without padding. The
// account page checks them before sending; the founder route and
// dormouse_founders' CHECKs refuse anything else.
export const FOUNDER_INITIALS_MAX = 3;
const FOUNDER_INITIALS = new RegExp(`^[^\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]{1,${FOUNDER_INITIALS_MAX}}$`, "u");
export const isFounderInitials = (initials: unknown): initials is string =>
  typeof initials === "string" && FOUNDER_INITIALS.test(initials) && initials === initials.trim();

/** Initials from a full name: the first letter of its first and last words, capitalized. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  const first = (word: string | undefined) => (word ? [...word][0]!.toUpperCase() : "");
  return first(words[0]) + (words.length > 1 ? first(words[words.length - 1]) : "");
}
