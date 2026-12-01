// The text of the sign-in email, apart from the auth Worker that sends it, so
// `hosted/src/emails/SignIn.stories.tsx` can show it. Written out rather than
// calling pgstencil's `defaultSignInEmail`, whose module cannot load in a
// browser; it says what that default says.
import type { SignInEmailInput } from "@pgstencil/auth/better-auth";
import { escapeHtml, type EmailMessage } from "pgstencil/email";

/** The auth Worker's `renderEmail`. */
export function signInMessage({ email, otp, expiresInMinutes, appName, from }: SignInEmailInput): EmailMessage {
  return {
    from,
    to: [email],
    subject: appName ? `Your ${appName} sign-in code` : "Your sign-in code",
    text: `Your sign-in code is ${otp}. It expires in ${expiresInMinutes} minutes.`,
    html: `<p>Your sign-in code is <strong>${escapeHtml(otp)}</strong>.</p><p>It expires in ${escapeHtml(expiresInMinutes)} minutes.</p>`,
  };
}
