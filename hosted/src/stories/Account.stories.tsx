import type { Meta, StoryObj } from "@storybook/react";
import { expect, fn } from "storybook/test";
import { providers } from "../api";
import { hostedMeta, SESSION, ACCOUNT, COMPUTERS, PASSKEYS, NO_PLAN, FOUNDING, WITHDRAWABLE } from "./fixtures";
import { settledFrame } from "./canvas";

const meta = {
  ...hostedMeta, title: "Hosted/Account",
  args: { session: SESSION, accounts: [{ providerId: "github" }] },
} satisfies Meta<typeof hostedMeta.component>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Ordinary: Story = {};
/** Where closing an account lands: the closure and what happens to any refund. */
export const AccountClosed: Story = { args: { session: null, view: "closed" } };
export const ProviderOnly: Story = { args: { section: "sign-in", session: { ...SESSION, user: { ...SESSION.user, email: null } } } };
export const AllProvidersConnected: Story = { args: { section: "sign-in", accounts: providers.map((providerId) => ({ providerId })) } };
export const StaleLogin: Story = { args: { section: "sign-in", fresh: false },
  play: async ({ canvasElement }) => {
    const canvas = await settledFrame(canvasElement);
    for (const button of canvas.getAllByRole("button", { name: /^Connect / })) await expect(button).toBeDisabled();
  },
};
export const ConnectingProvider: Story = { args: { section: "sign-in", busy: "google" } };
export const SigningOut: Story = { args: { busy: "logout" } };
export const EmptyServices: Story = { args: { section: "remote", computers: [], passkeys: [], hostedVoice: { entitled: true, on: false } } };
export const Populated: Story = { args: ACCOUNT };
/** Every section at a glance, each row opening its own. */
export const Overview: Story = { args: { ...ACCOUNT, billing: FOUNDING, hostedVoice: { entitled: true, on: true }, accounts: [{ providerId: "github" }, { providerId: "google" }] } };
export const OverviewPhone: Story = { args: { ...Overview.args, phone: true } };
export const RemoteControl: Story = { args: { ...ACCOUNT, section: "remote" } };
export const RemoteControlPhone: Story = { args: { ...ACCOUNT, section: "remote", phone: true } };
export const SignIn: Story = { args: { ...ACCOUNT, section: "sign-in" } };
export const Phone: Story = { args: { ...ACCOUNT, phone: true } };
export const ComputersUnavailable: Story = { args: { section: "remote", passkeys: PASSKEYS, computers: null } };
export const PasskeysUnavailable: Story = { args: { section: "remote", computers: COMPUTERS, passkeys: null } };
export const LongIdentity: Story = { args: {
  ...ACCOUNT,
  session: { ...SESSION, user: { ...SESSION.user, id: "account-with-a-long-immutable-identifier-for-a-provider-only-user", email: "alexandra.long-identity@example.department.example.com" } },
  passkeys: [{ ...PASSKEYS[0], label: "Personal phone with a long descriptive passkey label" }],
} };
/** A hostname is one unbroken word, up to the 64 characters Hosted keeps. */
export const LongComputerName: Story = { args: { section: "remote", 
  ...ACCOUNT,
  phone: true,
  computers: [{ ...COMPUTERS[0], label: "build-agent-0042.eu-central-1.compute.internal.example (VS Code)" }, COMPUTERS[1]],
} };
export const RemovingComputer: Story = { args: { section: "remote", ...ACCOUNT, busy: `remove-${COMPUTERS[0].burrowId}` } };
export const RemovingPasskey: Story = { args: { section: "remote", ...ACCOUNT, busy: `passkey-${PASSKEYS[0].credentialId}` } };
export const RemovalFailed: Story = { args: { section: "remote", ...ACCOUNT, error: { read: false, message: "Computers and passkeys are temporarily unavailable. Try again." } } };
export const SavedButRefreshFailed: Story = { args: { section: "remote", ...ACCOUNT, error: { read: true, message: "Your change is saved, but this page could not reload to show it. Retry, or come back to this page later." } } };
export const RemoveActions: Story = {
  args: { section: "remote", ...ACCOUNT, removeOne: fn(async () => {}), removeKey: fn(async () => {}) },
  play: async ({ canvasElement, args }) => {
    const canvas = await settledFrame(canvasElement);
    await canvas.user.click(canvas.getAllByRole("button", { name: "Remove" })[0]);
    await expect(args.removeOne).toHaveBeenCalledWith(COMPUTERS[0].burrowId);
    await canvas.user.click(canvas.getAllByRole("button", { name: "Remove" })[COMPUTERS.length]);
    await expect(args.removeKey).toHaveBeenCalledWith(PASSKEYS[0].credentialId);
    canvas.document.defaultView!.scrollTo(0, 0);
  },
};
export const PlanNone: Story = { args: { section: "plan", ...ACCOUNT, billing: NO_PLAN } };
export const PlanFounding: Story = { args: { section: "plan", ...ACCOUNT, billing: FOUNDING } };
export const PlanFounderShown: Story = { args: { section: "plan", ...ACCOUNT, billing: { ...FOUNDING, founder: { offered: true, name: "Alex" } } } };
export const PlanEnding: Story = { args: { section: "plan", ...ACCOUNT, billing: { ...FOUNDING, renews: false } } };
/** A failed renewal keeps Manage billing, so the card can be fixed. */
export const PlanPaymentFailed: Story = {
  args: { section: "plan", ...ACCOUNT, billing: { ...FOUNDING, active: false, entitled: false, founder: { offered: false, name: null } } },
};
/** Only the `ADMIN_EMAIL` comp can stay entitled on a lapsed plan. */
export const PlanPaymentFailedAdminComp: Story = {
  args: { section: "plan", ...ACCOUNT, billing: { ...FOUNDING, active: false, founder: { offered: false, name: null } } },
};
export const PlanSuspended: Story = { args: { section: "plan", ...ACCOUNT, billing: { ...FOUNDING, entitled: false, suspended: true } } };
/** Only the `ADMIN_EMAIL` comp is entitled without a plan. */
export const PlanAdminComp: Story = { args: { section: "plan", ...ACCOUNT, billing: { ...NO_PLAN, entitled: true } } };
export const LapsedFounder: Story = { args: { section: "plan", ...ACCOUNT, billing: { ...NO_PLAN, founder: { offered: false, name: "Alex" } } } };
export const PlanPhone: Story = { args: { section: "plan", ...ACCOUNT, billing: FOUNDING, phone: true } };
export const PlanWithdrawable: Story = { args: { section: "plan", ...ACCOUNT, billing: WITHDRAWABLE } };
/** What closing does to the plan, said before it is confirmed. */
export const CloseAccountDialog: Story = {
  args: { section: "sign-in", ...ACCOUNT, billing: WITHDRAWABLE, closeAccount: fn(async () => {}) },
  play: async ({ canvasElement, args }) => {
    const canvas = await settledFrame(canvasElement);
    await canvas.user.click(canvas.getByRole("button", { name: "Close account…" }));
    await expect(canvas.getByRole("dialog")).toBeVisible();
    await canvas.user.click(canvas.getByRole("button", { name: "Close account" }));
    await expect(args.closeAccount).toHaveBeenCalled();
    await canvas.user.click(canvas.getByRole("button", { name: "Close account…" }));
  },
};
export const CloseAccountNoPlan: Story = {
  args: { section: "sign-in", ...ACCOUNT, billing: "closed" },
  play: async ({ canvasElement }) => {
    const canvas = await settledFrame(canvasElement);
    await canvas.user.click(canvas.getByRole("button", { name: "Close account…" }));
    await expect(canvas.getByText("You have no plan, so nothing is charged or refunded.")).toBeVisible();
  },
};
export const CloseAccountStaleLogin: Story = {
  args: { section: "sign-in", ...ACCOUNT, billing: FOUNDING, fresh: false },
  play: async ({ canvasElement }) => {
    const canvas = await settledFrame(canvasElement);
    await expect(canvas.getByRole("button", { name: "Close account…" })).toBeDisabled();
  },
};
