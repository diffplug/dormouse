import type { Meta, StoryObj } from "@storybook/react";
import { expect, fn } from "storybook/test";
import { hostedMeta, SESSION, NO_PLAN, FOUNDING } from "./fixtures";
import { settledFrame } from "./canvas";
import { PRICE_CHANGED } from "../../server/policy-constants";

const meta = {
  ...hostedMeta, title: "Hosted/Checkout",
  args: { view: "checkout", session: SESSION, billing: NO_PLAN, checkoutPlan: "founding" },
} satisfies Meta<typeof hostedMeta.component>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Founding: Story = {};
export const Yearly: Story = { args: { checkoutPlan: "yearly" } };
export const Monthly: Story = { args: { checkoutPlan: "monthly" } };
/** A link that named no plan: every card, then the chosen one. */
export const NoneChosen: Story = { args: { checkoutPlan: null } };
/** Changing the plan brings the row back. */
export const ChangePlan: Story = {
  play: async ({ canvasElement }) => {
    const canvas = await settledFrame(canvasElement);
    // Pressed directly, as on `/enroll`: the button unmounts as it is pressed.
    canvas.getByRole("button", { name: "Change plan" }).click();
    (await canvas.findByRole("button", { name: "Buy Hosted monthly" })).click();
    // Beside the purchase, so this toggle is the chosen card's.
    await canvas.findByRole("button", { name: "Continue to payment" });
    canvas.getByRole("button", { name: "Yearly" }).click();
    await expect(await canvas.findByText(/renews automatically every year at \$100 plus/)).toBeVisible();
    await expect(canvas.queryByRole("heading", { name: "Founding" })).toBeNull();
  },
};
/** Past the ladder's last step, founding is off sale. */
export const FoundingClosed: Story = { args: { billing: { ...NO_PLAN, founding: null } } };
/** An earlier founding subscription ended and kept its seat: at list from here. */
export const FoundingLapsed: Story = { args: { billing: { ...NO_PLAN, founding: null, foundingLapsed: true } } };
export const Phone: Story = { args: { phone: true } };
export const Light: Story = { args: { light: true } };
export const SignedOut: Story = { args: { session: null, billing: null } };
export const SignedOutPhone: Story = { args: { ...SignedOut.args, phone: true } };
export const SignedOutYearly: Story = { args: { ...SignedOut.args, checkoutPlan: "yearly" } };
export const Loading: Story = { args: { ...SignedOut.args, loading: true } };
export const Closed: Story = { args: { billing: "closed" } };
export const Unavailable: Story = { args: { billing: null } };
export const AlreadySubscribed: Story = { args: { billing: FOUNDING } };
export const Opening: Story = { args: { busy: "checkout" } };
/** The cohort sold out while the page was open: the next step, asked again. */
export const PriceChanged: Story = {
  args: { billing: { ...NO_PLAN, founding: { cohort: 1, seatsLeft: 100 } }, notice: { text: PRICE_CHANGED, error: true } },
};
export const Refused: Story = { args: { error: { read: false, message: "The terms have changed. Reload this page to read them." } } };
/** The purchase action stays off until both agreements are ticked. */
export const Agreeing: Story = {
  args: { purchase: fn() },
  play: async ({ canvasElement, args }) => {
    const canvas = await settledFrame(canvasElement);
    const pay = canvas.getByRole("button", { name: "Continue to payment" });
    await expect(pay).toBeDisabled();
    await canvas.user.click(canvas.getByLabelText(/I agree to the/));
    await expect(pay).toBeDisabled();
    await canvas.user.click(canvas.getByLabelText(/renews automatically/));
    await canvas.user.click(pay);
    await expect(args.purchase).toHaveBeenCalledWith("founding", 50, undefined);
    canvas.document.defaultView!.scrollTo(0, 0);
  },
};
