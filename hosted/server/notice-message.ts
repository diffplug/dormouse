// The text of each billing notice, apart from the database and mail that send
// it, so `hosted/src/emails/BillingNotices.stories.tsx` can show what a customer gets.
// Rules: docs/specs/hosted.md -> "Billing notices".
import type { EmailMessage } from "pgstencil/email";
import { PLAN_NAMES, planInterval } from "../../website/src/lib/hosted-pricing";
import {
  DIFFPLUG_POSTAL_ADDRESS,
  MODEL_FORM_INTRO,
  MODEL_WITHDRAWAL_FORM,
  SUPPORT_EMAIL,
  WITHDRAWAL_RIGHT,
  WITHDRAWAL_STATEMENT,
} from "../../website/src/lib/hosted-withdrawal";
import type { PriceCatalog } from "./billing";
import { disclosure, priceLine } from "./disclosure";
import { aside, boxed, emailHtml, heading, paragraph, terms, title } from "./email-layout";
import { BILLING_RETURN_PATH, isPlan, termsArchiveUrl, type Plan } from "./policy-constants";

/** Who a notice is from, so a customer's reply and a sign-in code's sender stay apart. */
export const NOTICE_FROM = `Dormouse Hosted <${SUPPORT_EMAIL}>`;

export type Kind = "renewal" | "annual" | "price_change" | "dispute_suspended" | "dispute_restored" | "withdrawal" | "purchase";

/** A notice to send, with what its text needs. */
export interface Pending {
  id: string;
  userId: string;
  kind: Kind;
  /** A renewal-type notice's renewal; a purchase's next renewal, while its subscription renews. */
  renewsAt: Date | null;
  priceId: string | null;
  priceChangeId: string | null;
  /** A withdrawal's: its reference, plan, when its contract started, and when it was submitted. */
  withdrawalId: string | null;
  withdrawalPlan: string | null;
  contractStartedAt: Date | null;
  submittedAt: Date | null;
  /** A purchase's: what its checkout's consent recorded. */
  consentPlan: string | null;
  shownUsd: number | null;
  termsVersion: string | null;
  consentedAt: Date | null;
}

/** What composing a notice reads beyond its row. */
export interface NoticeContext {
  catalog: PriceCatalog;
  /** The account origin, whose billing page a notice links. */
  origin: string;
}

const DAY = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });
const UTC = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "long", timeZone: "UTC" });
const UTC_DAY = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });

/** A paragraph, a list of terms and their values, a section heading, or a deadline in a box. */
type Block = string | readonly (readonly [string, string])[] | { heading: string } | { deadline: readonly [string, string] };

/** The email for notice `notice`, to the billing email `to`. */
export function noticeMessage(to: string, notice: Pending, plan: Plan | null, context: NoticeContext): EmailMessage {
  const billingPage = new URL(BILLING_RETURN_PATH, context.origin).href;
  const name = plan ? PLAN_NAMES[plan] : "Dormouse Hosted";
  const interval = plan ? planInterval(plan) : null;
  const usd = notice.priceId ? (context.catalog.prices.get(notice.priceId)?.usd ?? null) : null;
  const on = notice.renewsAt ? DAY.format(notice.renewsAt) : "";
  // A day ahead of the renewal, so whoever cancels before it, in any time zone, is in time.
  const cancelBefore = notice.renewsAt ? DAY.format(notice.renewsAt.getTime() - 24 * 60 * 60 * 1000) : "";
  // Every notice is sent with Reply-To `SUPPORT_EMAIL`, so a reply reaches support.
  const cantSignIn = `If you can't sign in, reply to this email (${SUPPORT_EMAIL}) and we'll cancel it for you.`;
  const cancelIn = `cancel before ${cancelBefore} on your billing page: ${billingPage}. You keep Hosted until ${on}. ${cantSignIn}`;
  const yearlyRefund = "Changed your mind? Ask within 30 days of the renewal payment for a full refund, including tax.";
  const help = "Questions? Reply to this email.";
  let subject: string;
  /** A short line above the text, so the subject is not said twice. */
  let headline: string;
  let paragraphs: Block[];
  switch (notice.kind) {
    case "renewal":
      subject = `Your Dormouse Hosted subscription renews on ${on}`;
      headline = `Renews ${on}`;
      paragraphs = [
        `Your ${name} subscription renews automatically on ${on}${usd ? `, for another year at $${usd} plus any applicable tax, charged to your payment method on file` : ", for another year"}.`,
        // The non-renewal deadline in a box of its own, which France's L215-1 asks for.
        { deadline: ["To stop it renewing, cancel before", cancelBefore] },
        `Cancel on your billing page: ${billingPage}. You keep Hosted until ${on}. ${cantSignIn}`,
        yearlyRefund,
        help,
      ];
      break;
    case "annual":
      subject = "Reminder: your Dormouse Hosted subscription renews every month";
      headline = "Renews every month";
      paragraphs = [
        `This is your yearly reminder that your ${name} subscription renews automatically every month${usd ? ` at $${usd} plus any applicable tax, charged to your payment method on file` : ""}, until you cancel. Your next renewal is on ${on}.`,
        `To cancel, use your billing page: ${billingPage}. You keep Hosted until the end of the month you paid for. ${cantSignIn}`,
        help,
      ];
      break;
    case "price_change": {
      const change = context.catalog.usable.find((candidate) => candidate.id === notice.priceChangeId)!;
      subject = `Your Dormouse Hosted price changes on ${on}`;
      headline = `New price from ${on}`;
      paragraphs = [
        `The price of your ${name} subscription changes from $${change.fromUsd} to $${change.toUsd} a ${interval}, plus any applicable tax, starting with your renewal on ${on}. Nothing changes before then.`,
        `If you'd rather not pay the new price, ${cancelIn}`,
        ...(interval === "year" ? [yearlyRefund] : []),
        help,
      ];
      break;
    }
    case "dispute_suspended":
      subject = "Dormouse Hosted is paused during a payment dispute";
      headline = "Paused during a payment dispute";
      paragraphs = [
        "A payment for your Dormouse Hosted subscription is being disputed with your bank or card provider. While the dispute is open, we've paused the paid features it covers, Natural Voice and the Hosted Relay. Your subscription isn't cancelled, and Dormouse keeps working, with spoken alarms in your system voice.",
        "If the disputed payment is restored, or the pause was a mistake, we'll restore your remaining paid access and any founding price you held. If the payment is finally reversed, we may end the access it paid for and stop future renewals.",
        "This doesn't limit your right to dispute a charge, or any refund or remedy owed to you. To reach us about the dispute, reply to this email.",
      ];
      break;
    case "dispute_restored":
      subject = "Your Dormouse Hosted access is restored";
      headline = "Access restored";
      paragraphs = [
        "The payment dispute on your Dormouse Hosted subscription has closed with the payment in place, and we've restored your paid access. Your subscription continues as before, including any founding price you held.",
        `This doesn't limit any refund or remedy owed to you. ${help}`,
      ];
      break;
    case "withdrawal": {
      // The durable acknowledgement docs/specs/pricing.md -> "Checkout and entitlement" requires.
      const contract = isPlan(notice.withdrawalPlan) ? PLAN_NAMES[notice.withdrawalPlan] : notice.withdrawalPlan;
      subject = "We received your withdrawal from Dormouse Hosted";
      headline = "Withdrawal received";
      paragraphs = [
        "DiffPlug LLC received your withdrawal from your Dormouse Hosted subscription contract.",
        [
          ["Your statement", WITHDRAWAL_STATEMENT],
          ["Submitted", UTC.format(notice.submittedAt!)],
          ["Contract", `Dormouse Hosted, ${contract}, ordered on ${UTC_DAY.format(notice.contractStartedAt!)}`],
          ["Reference", notice.withdrawalId!],
        ],
        "Your subscription ends with this withdrawal and won't renew. We refund every payment you made for it in full, including tax, to your original payment method within 14 days of your withdrawal, with no deduction. Your bank or card provider decides when the credit appears.",
        `Keep this email as your record. ${help}`,
      ];
      break;
    }
    case "purchase": {
      // The durable confirmation docs/specs/pricing.md -> "Checkout and entitlement" requires.
      const { consentPlan, shownUsd, termsVersion, consentedAt } = notice;
      if (!isPlan(consentPlan) || !shownUsd || !termsVersion || !consentedAt)
        throw new Error(`Notice ${notice.id}: its checkout recorded no consent to confirm`);
      const agreed = disclosure(consentPlan, shownUsd);
      subject = "Your Dormouse Hosted subscription confirmation";
      headline = "Thank you for subscribing";
      paragraphs = [
        `Welcome to Dormouse Hosted. You're on the ${PLAN_NAMES[consentPlan]} plan at ${priceLine(consentPlan, shownUsd).slice(0, -1)}${on ? `, and it renews next on ${on}` : ""}.`,
        "Here is what's included and how to turn it on, then your record of what you agreed to. Keep this email.",
        { heading: "What's included" },
        // The Individual plan's grants: docs/specs/pricing.md -> "The Individual plan".
        [
          [
            "Hosted Relay",
            "Dormouse Pocket on your phone, with push notifications. Enroll every computer you use, with no device limit, under Settings → Network.",
          ],
          ["Natural Voice", "Spoken alarms in a natural voice, on every computer you sign in on. Turn it on in Dormouse under Settings → Notifications."],
          ...(consentPlan === "founding" ? [["Founding badge", "Shown in Dormouse."] as const] : []),
        ],
        { heading: "Your record" },
        [
          ["Seller", "DiffPlug LLC"],
          ["Plan", `Dormouse Hosted, ${PLAN_NAMES[consentPlan]}`],
          ["Price", priceLine(consentPlan, shownUsd)],
          ["Automatic renewal", agreed.renewal],
          ...(on ? [["Next renewal", on] as const] : []),
          ["Terms", `Version ${termsVersion}, which you agreed to on ${UTC.format(consentedAt)}: ${termsArchiveUrl(termsVersion)}`],
          [
            "Cancel",
            `${agreed.cancel} Your billing page: ${billingPage}. ${cantSignIn}`,
          ],
          ["Refunds", `${agreed.refund} Reply to this email to ask.`],
          ["Limits", agreed.limits],
        ],
        `${WITHDRAWAL_RIGHT} Your billing page: ${billingPage}.`,
        { heading: "Model withdrawal form" },
        `${MODEL_FORM_INTRO} ${MODEL_WITHDRAWAL_FORM}`,
        help,
      ];
      break;
    }
  }
  return {
    from: NOTICE_FROM,
    to: [to],
    replyTo: SUPPORT_EMAIL,
    subject,
    text: [headline, ...paragraphs, DIFFPLUG_POSTAL_ADDRESS]
      .map((block) =>
        typeof block === "string"
          ? block
          : "heading" in block
            ? block.heading
            : "deadline" in block
              ? `${block.deadline[0]}: ${block.deadline[1]}`
              : block.map(([term, value]) => `${term}: ${value}`).join("\n"),
      )
      .join("\n\n"),
    html: emailHtml({
      // Only the purchase thanks; every other notice is business.
      header: notice.kind === "purchase" ? "banner" : "wordmark",
      preheader: paragraphs[0] as string,
      content: [
        title(headline),
        ...paragraphs.map((block) =>
          typeof block === "string"
            ? paragraph(block)
            : "heading" in block
              ? heading(block.heading)
              : "deadline" in block
                ? boxed(...block.deadline)
                : terms(block),
        ),
        aside(DIFFPLUG_POSTAL_ADDRESS),
      ].join(""),
    }),
  };
}
