import type { ReactNode } from "react";
import { MUTED_TEXT_CLASS, PAGE_INTRO_CLASS, PAGE_TITLE_CLASS } from "dormouse-lib/site/docs-tokens";
import { RECENT_LOGIN_WINDOW, REFUND_DAYS } from "../server/policy-constants";
import { PLAN_NAMES } from "dormouse-lib/site/hosted-pricing";
import type { BillingSummary } from "../server/billing-summary";
import { day } from "./billing";
import { HEADING_CLASS, HELP_CLASS } from "./classes";
import { ConfirmDialog } from "./ConfirmDialog";
import { SupportLink } from "./Withdrawal";

/**
 * What closing does to the account's plan, said before it is confirmed
 * (docs/specs/hosted.md -> "Account closure"): when access ends, that
 * renewal stops, which payment closing refunds, that withdrawal stays open,
 * and the alternative of cancelling renewal. Null while the plan could not
 * be read, so closing waits for it.
 */
export function closureTerms(billing: BillingSummary | "closed" | null): ReactNode[] | null {
  if (billing === null) return null;
  if (billing === "closed" || !billing.plan) return ["You have no plan, so nothing is charged or refunded."];
  const name = PLAN_NAMES[billing.plan];
  return [
    billing.until && billing.active
      ? `Your ${name} plan ends now instead of on ${day(billing.until)}, and it never renews.`
      : `Your ${name} plan ends now, and it never renews.`,
    billing.plan === "monthly"
      ? `If your first payment was in the last ${REFUND_DAYS} days, closing refunds it in full, including tax. Otherwise the time left is not refunded.`
      : `If your first payment, or a yearly renewal, was in the last ${REFUND_DAYS} days, closing refunds that payment in full, including tax. Otherwise the time left is not refunded.`,
    ...(billing.withdrawal
      ? [
          <>
            In the EEA or UK, you can withdraw from this contract until {day(billing.withdrawal.until)} for a full refund
            of every payment. Closing does not withdraw: use Withdraw from contract on your billing page first, or email{" "}
            <SupportLink /> afterwards.
          </>,
        ]
      : []),
    ...(billing.until && billing.active && billing.renews
      ? [`To keep Hosted until ${day(billing.until)} instead, cancel renewal in Manage billing.`]
      : []),
  ];
}

/**
 * Where closing an account lands (`/closed`), for good: it reads no account,
 * so a reload still says it, and it states the refund rule rather than one
 * account's refund.
 */
export function AccountClosed() {
  return (
    <>
      <h1 className={`mb-3 text-balance leading-tight ${PAGE_TITLE_CLASS}`}>Your account is closed</h1>
      <p className={`mb-10 ${PAGE_INTRO_CLASS}`}>
        Its sign-in methods, computers, passkeys, and Natural Voice are deleted. Any plan it held has ended and will not renew.
      </p>
      <h2 className={HEADING_CLASS}>Refunds</h2>
      <p className={HELP_CLASS}>
        If your first payment, or a yearly renewal, was in the {REFUND_DAYS} days before you closed, we refund that payment in full, including
        tax, to the original payment method. Your bank or payment provider controls when the credit appears. Otherwise closing refunds nothing.
      </p>
      <p className={HELP_CLASS}>
        In the EEA or UK, you can still withdraw from a contract during its withdrawal period, for a full refund of every payment, by emailing <SupportLink />.
      </p>
      <p className={HELP_CLASS}>
        We keep billing records as the privacy policy describes. Questions about a refund: <SupportLink />.
      </p>
    </>
  );
}

/** The account page's last section: closing the account, explained and confirmed in a dialog. */
export function CloseAccount({
  billing,
  fresh,
  busy,
  onClose,
}: {
  billing: BillingSummary | "closed" | null;
  /** The login is recent enough to close the account. */
  fresh: boolean;
  busy: string;
  onClose: () => Promise<void>;
}) {
  const terms = closureTerms(billing);
  return (
    <>
      <h2 id="close" className={HEADING_CLASS}>
        Close account
      </h2>
      <p className={HELP_CLASS}>
        Closing deletes your account: its sign-in methods, computers, passkeys, and Natural Voice. We keep billing records
        as the privacy policy describes. If you cannot sign in, email <SupportLink /> to close it.
      </p>
      {!fresh && (
        <p className={HELP_CLASS}>
          Closing needs a login from the last {RECENT_LOGIN_WINDOW}. Sign out and sign in again first.
        </p>
      )}
      <ConfirmDialog
        opener="Close account…"
        openerDisabled={!fresh}
        title="Close your account?"
        keep="Keep my account"
        confirm={busy === "close" ? "Closing…" : "Close account"}
        confirmDisabled={!terms}
        busy={!!busy}
        onConfirm={onClose}
      >
        {terms ? (
          <ul className={`list-disc space-y-2 pl-5 ${MUTED_TEXT_CLASS}`}>
            {[...terms, "Your account and everything on it are deleted. This cannot be undone."].map((term, index) => (
              <li key={index}>{term}</li>
            ))}
          </ul>
        ) : (
          <p className={MUTED_TEXT_CLASS}>
            Your plan could not load, so this page cannot tell you what closing does to it. Retry before closing.
          </p>
        )}
      </ConfirmDialog>
    </>
  );
}
