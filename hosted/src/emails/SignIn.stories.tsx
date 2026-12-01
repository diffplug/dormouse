import type { Meta, StoryObj } from "@storybook/react";
import { authPolicy } from "../../server/policy";
import { signInMessage } from "../../server/sign-in-message";
import { emailMeta } from "./EmailFrame";

/** The code the auth Worker mails; `server/tests/workers.test.ts` holds it to these inputs. */
const meta = { ...emailMeta, title: "Emails/Sign-in" } satisfies Meta<typeof emailMeta.component>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Code: Story = {
  args: signInMessage({
    email: "buyer@example.test",
    otp: "12345678",
    expiresInMinutes: 10,
    appName: authPolicy.appName,
    // `EMAIL_FROM` in `hosted/wrangler.jsonc`.
    from: "signin@dormouse.sh",
  }),
};

/** The shell as most clients first show it: pictures and faces blocked. */
export const CodeRemoteBlocked: Story = { args: { ...Code.args, remoteContent: "blocked" } };
/** The shell in a phone's column. */
export const CodePhone: Story = { args: { ...Code.args, width: 375 } };
