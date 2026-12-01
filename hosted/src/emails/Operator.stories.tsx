import type { Meta, StoryObj } from "@storybook/react";
import { alertMessage } from "../../server/billing-alert-message";
import { emailMeta } from "./EmailFrame";

/** Mail to the operator, not a customer. */
const meta = { ...emailMeta, title: "Emails/Operator" } satisfies Meta<typeof emailMeta.component>;
export default meta;
type Story = StoryObj<typeof meta>;

export const BillingAlert: Story = {
  args: alertMessage(
    [
      { text: "Withdrawal e7a40e59-bc8d-404c-b29c-5a32b0c40bef: submitted 2027-03-05, its refund is due by 2027-03-19", overdue: true },
      { text: "Withdrawal e7a40e59-bc8d-404c-b29c-5a32b0c40bef: paid outside Stripe, refund by hand, then mark it settled: invoice in_123 (1190 of 1190 usd)", overdue: false },
    ],
    new Date("2027-03-06T12:00:00Z"),
    true,
  ),
};
