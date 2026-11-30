import { normalizeEnrollUserCode } from "../../remote-lib-common/src/remote/enroll-code.ts";

/** An enrollment link's user code, or null when the link carried none valid. */
export interface Enrollment {
  code: string | null;
  purpose?: "remote" | "voice";
}

// Provider sign-in returns to `/account`, so the code rides this tab's storage
// for the life of the code it names.
export const ENROLLMENT_KEY = "dormouse-hosted-enrollment";
export const ENROLLMENT_TTL_MS = 10 * 60_000;

/** Ends the enrollment this tab was on. */
export function forgetEnrollment() {
  try {
    sessionStorage.removeItem(ENROLLMENT_KEY);
  } catch {
    // Nothing was kept.
  }
}

/**
 * An enrollment link's user code (`docs/specs/hosted.md` -> "Burrow
 * enrollment"), taken from the fragment and erased from the address bar and
 * history; null off `/enroll` or without a fragment.
 */
export function takeEnrollment(): Enrollment | null {
  const { pathname, search, hash } = location;
  if (pathname !== "/enroll" || hash === "") return null;
  history.replaceState(null, "", pathname + search);
  const enrollment: Enrollment = { code: normalizeEnrollUserCode(hash.slice(1)),
    ...(new URLSearchParams(search).get("purpose") === "voice" ? { purpose: "voice" as const } : {}) };
  try {
    if (enrollment.code) sessionStorage.setItem(ENROLLMENT_KEY, JSON.stringify({ ...enrollment, at: Date.now() }));
    else forgetEnrollment();
  } catch {
    // Storage blocked: provider sign-in needs the link opened again.
  }
  return enrollment;
}

/**
 * The enrollment a load continues back from a provider's sign-in (`/account`,
 * `/login` after a failed one, or `/enroll` reloaded), while still fresh.
 */
export function keptEnrollment(): Enrollment | null {
  if (!["/account", "/login", "/enroll"].includes(location.pathname)) return null;
  let value: unknown;
  try {
    value = JSON.parse(sessionStorage.getItem(ENROLLMENT_KEY) ?? "null");
  } catch {
    return null;
  }
  const { code, purpose, at } = (value ?? {}) as { code?: unknown; purpose?: unknown; at?: unknown };
  const age = typeof at === "number" ? Date.now() - at : Infinity;
  const kept = normalizeEnrollUserCode(code);
  if (!(age >= 0 && age < ENROLLMENT_TTL_MS) || !kept) {
    forgetEnrollment();
    return null;
  }
  return { code: kept, ...(purpose === "voice" ? { purpose } : {}) };
}
