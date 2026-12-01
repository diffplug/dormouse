// The sign-in email, apart from the auth Worker that sends it, so
// `hosted/src/emails/SignIn.stories.tsx` can show it. The code is in the body
// only: never the subject or the preview line, which show on a locked screen.
import type { SignInEmailInput } from "@pgstencil/auth/better-auth";
import type { EmailMessage } from "pgstencil/email";
import { aside, code, emailHtml, paragraph } from "./email-layout";

/** The auth Worker's `renderEmail`. */
export function signInMessage({ email, otp, expiresInMinutes, appName, from }: SignInEmailInput): EmailMessage {
  const expires = `It expires in ${expiresInMinutes} minutes.`;
  return {
    from,
    to: [email],
    subject: appName ? `Your ${appName} sign-in code` : "Your sign-in code",
    text: `Your sign-in code is ${otp}. ${expires}`,
    html: emailHtml({
      header: "banner",
      preheader: expires,
      content: [paragraph("Your sign-in code is"), code(otp), aside(expires)].join(""),
    }),
  };
}
