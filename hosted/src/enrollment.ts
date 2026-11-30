import { normalizeEnrollUserCode } from "../../remote-lib-common/src/remote/enroll-code.ts";
import { ENROLLMENT_TTL_MS } from "../server/policy-constants";
import { forget, keep, kept } from "./kept";

/** An enrollment link's user code, or null when the link carried none valid. */
export interface Enrollment {
  code: string | null;
  purpose?: "remote" | "voice";
}

// Provider sign-in returns to `/account`, so the code and purpose are kept for
// the code's life.
const ENROLLMENT_KEY = "dormouse-hosted-enrollment";

/** Ends the enrollment this tab was on. */
export const forgetEnrollment = () => forget(ENROLLMENT_KEY);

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
  if (enrollment.code) keep(ENROLLMENT_KEY, enrollment);
  else forgetEnrollment();
  return enrollment;
}

/**
 * The enrollment a load continues back from a provider's sign-in (`/account`,
 * `/login` after a failed one, or `/enroll` reloaded), while still fresh.
 */
export function keptEnrollment(): Enrollment | null {
  if (!["/account", "/login", "/enroll"].includes(location.pathname)) return null;
  const value = kept(ENROLLMENT_KEY, ENROLLMENT_TTL_MS);
  const code = normalizeEnrollUserCode(value?.code);
  return code ? { code, ...(value?.purpose === "voice" ? { purpose: "voice" as const } : {}) } : null;
}
