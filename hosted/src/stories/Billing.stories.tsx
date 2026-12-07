import type { Meta, StoryObj } from "@storybook/react";
import { expect, fn } from "storybook/test";
import { hostedMeta, SESSION, NO_PLAN, FOUNDING, WITHDRAWABLE, WITHDRAWN } from "./fixtures";
import { settledFrame } from "./canvas";

const meta = {
  ...hostedMeta, title: "Hosted/Billing",
  args: { view: "billing", session: SESSION, billing: FOUNDING },
} satisfies Meta<typeof hostedMeta.component>;
export default meta;
type Story = StoryObj<typeof meta>;
/** Back from Stripe: the durable confirmation and the founders opt-in, unticked. */
export const Confirmed: Story = { args: { confirmed: true } };
/** Signed in with no picture the row can draw, as with Apple: the row shows the initial. */
export const ConfirmedNoPicture: Story = {
  args: { confirmed: true, billing: { ...FOUNDING, founder: { ...FOUNDING.founder, picture: false, useInitials: false } } },
};
export const Returning: Story = {};
export const Phone: Story = { args: { confirmed: true, phone: true } };
export const Light: Story = { args: { confirmed: true, light: true } };
export const Monthly: Story = {
  args: { billing: { ...FOUNDING, plan: "monthly", price: 10, until: "2026-11-21T12:00:00Z", founder: { offered: false, name: null, picture: false, useInitials: false } } },
};
export const Ending: Story = { args: { billing: { ...FOUNDING, renews: false } } };
export const FounderShown: Story = { args: { billing: { ...FOUNDING, founder: { offered: true, name: "AL", picture: true, useInitials: false } } } };
export const NoPlan: Story = { args: { billing: NO_PLAN } };
export const ConfirmFailed: Story = { args: { billing: NO_PLAN, error: { read: false, message: "Checkout not found." } } };
export const Closed: Story = { args: { billing: "closed" } };
/** Shown by initials, though the account has a picture. */
export const FounderShownInitials: Story = {
  args: { billing: { ...FOUNDING, founder: { offered: true, name: "AL", picture: true, useInitials: true } } },
};
export const SavingFounder: Story = { args: { billing: { ...FOUNDING, founder: { offered: true, name: "AL", picture: true, useInitials: false } }, busy: "founder" } };
export const JoinFounders: Story = {
  args: { confirmed: true, joinFounder: fn() },
  play: async ({ canvasElement, args }) => {
    const canvas = await settledFrame(canvasElement);
    const shown = canvas.getByLabelText("Show my profile picture or initials in the founders row on the Hosted page");
    await expect(shown).not.toBeChecked();
    await canvas.user.click(shown);
    await expect(args.joinFounder).toHaveBeenCalledWith("A", false);
    await canvas.user.click(canvas.getByLabelText("Use my initials instead"));
    await expect(args.joinFounder).toHaveBeenLastCalledWith("A", true);
    const initials = canvas.getByLabelText("Initials");
    await expect(initials).toHaveValue("A");
    await canvas.user.clear(initials);
    await canvas.user.type(initials, "AD");
    await canvas.user.tab();
    await expect(args.joinFounder).toHaveBeenLastCalledWith("AD", true);
    canvas.document.defaultView!.scrollTo(0, 0);
  },
};
/** In the EEA or UK, within the withdrawal period: the disclosure row and the withdrawal function. */
export const Withdrawable: Story = { args: { billing: WITHDRAWABLE } };
/** The contract, the statement, and where the acknowledgement goes, before confirming. */
export const WithdrawConfirm: Story = {
  args: { billing: WITHDRAWABLE, withdraw: fn(async () => {}) },
  play: async ({ canvasElement, args }) => {
    const canvas = await settledFrame(canvasElement);
    await canvas.user.click(canvas.getByRole("button", { name: "Withdraw from contract" }));
    await expect(canvas.getByRole("button", { name: "Keep my plan" })).toHaveFocus();
    await expect(args.withdraw).not.toHaveBeenCalled();
    await canvas.user.click(canvas.getByRole("button", { name: "Confirm withdrawal" }));
    await expect(args.withdraw).toHaveBeenCalledWith("sub_1QxStudioFounding");
    await canvas.user.click(canvas.getByRole("button", { name: "Withdraw from contract" }));
  },
};
export const Withdrawing: Story = {
  args: { billing: WITHDRAWABLE, busy: "withdraw" },
  play: async ({ canvasElement }) => {
    const canvas = await settledFrame(canvasElement);
    await expect(canvas.getByRole("button", { name: "Withdraw from contract" })).toBeDisabled();
  },
};
export const Withdrawn: Story = { args: { billing: WITHDRAWN } };
/** Recorded, but its email and refund are still the cron's to finish. */
export const WithdrawnPending: Story = {
  args: { billing: { ...WITHDRAWN, withdrawn: { ...WITHDRAWN.withdrawn!, acknowledged: false, settled: false } } },
};
export const WithdrawablePhone: Story = { args: { billing: WITHDRAWABLE, phone: true } };
