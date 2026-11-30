import { useState, type FormEvent, type ReactNode } from "react";
import { CARD_CLASS, LINK_CLASS } from "dormouse-lib/site/docs-tokens";
import { TERMS_VERSION, isFounderName, termsArchiveUrl } from "../server/policy-constants";
import { PLAN_NAMES, planInterval } from "../../website/src/lib/hosted-pricing.ts";
import type { BillingSummary } from "../server/billing-summary";
import { refundWindow } from "../server/disclosure";
import { day } from "./billing";
import { perInterval } from "./Checkout";
import { BUTTON_CLASS, CHECK_CLASS, HELP_CLASS, INPUT_CLASS, LABEL_CLASS } from "./classes";
import { Facts, ModelForm, SupportLink } from "./Withdrawal";

/**
 * The held plan's state in one sentence. A lapsed plan with `entitled` still
 * true can only be the `ADMIN_EMAIL` comp (hosted/server/entitlement.ts).
 */
/** The plan's name and, when it has one, its price per interval. */
export function planLabel(billing: BillingSummary & { plan: NonNullable<BillingSummary["plan"]> }): string {
  return `${PLAN_NAMES[billing.plan]}${billing.price ? ` · ${perInterval(billing.price, planInterval(billing.plan))}` : ""}`;
}

export function planStatus(billing: BillingSummary): string {
  if (billing.suspended)
    return "Paused while a payment dispute is open. It resumes if the dispute closes in your favor.";
  if (!billing.active)
    return billing.entitled
      ? "Your last payment did not go through. Hosted stays included with this account (admin); update your card in Manage billing."
      : "Your last payment did not go through, so Natural Voice and the Hosted Relay are paused. Update your card in Manage billing.";
  if (!billing.until) return "Active.";
  return billing.renews
    ? `Renews automatically on ${day(billing.until)}${billing.price ? ` at $${billing.price} plus any applicable tax` : ""}, until you cancel.`
    : `Ends on ${day(billing.until)}. It will not renew.`;
}

export function ManageBilling({ busy, onManage }: { busy: string; onManage: () => void }) {
  return (
    <button className={BUTTON_CLASS} disabled={!!busy} onClick={onManage}>
      {busy === "portal" ? "Opening…" : "Manage billing"}
    </button>
  );
}

export const ChoosePlan = () => (
  <a className={BUTTON_CLASS} href="/checkout">
    Choose a plan
  </a>
);

/**
 * The founders row's opt-in: unticked until the account ticks it, and
 * offered only while a founding subscription grants access. One already
 * shown may always leave.
 */
export function FoundersOptIn({
  billing,
  defaultName,
  busy,
  onSave,
}: {
  billing: BillingSummary;
  /** The account's own name, offered while it is one the row can show. */
  defaultName: string;
  busy: string;
  onSave: (shown: boolean, name: string) => void;
}) {
  const { offered, name: shownAs } = billing.founder;
  const [shown, setShown] = useState(shownAs !== null);
  const [name, setName] = useState(shownAs ?? (isFounderName(defaultName.trim()) ? defaultName.trim() : ""));
  if (!offered && shownAs === null) return null;
  const valid = !shown || isFounderName(name.trim());
  const unchanged = shown === (shownAs !== null) && (!shown || name.trim() === shownAs);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (valid && !unchanged && !busy) onSave(shown, name.trim());
  }
  if (!offered)
    return (
      <div className="mt-6">
        <p className={HELP_CLASS}>You are in the founders row as {shownAs}.</p>
        <button className={BUTTON_CLASS} disabled={!!busy} onClick={() => onSave(false, "")}>
          {busy === "founder" ? "Saving…" : "Leave the founders row"}
        </button>
      </div>
    );
  return (
    <form className="mt-6" onSubmit={submit} aria-label="Founders row">
      <label className="flex items-start gap-3">
        <input
          id="founder-shown"
          type="checkbox"
          className={CHECK_CLASS}
          checked={shown}
          disabled={!!busy}
          onChange={(event) => setShown(event.target.checked)}
        />
        <span>Show my name and profile picture in the founders row on the Hosted page</span>
      </label>
      {shown && (
        <>
          <label htmlFor="founder-name" className={LABEL_CLASS}>
            Name to show
          </label>
          <input
            id="founder-name"
            className={INPUT_CLASS}
            value={name}
            autoComplete="name"
            disabled={!!busy}
            onChange={(event) => setName(event.target.value)}
          />
        </>
      )}
      <p className={`mt-3 ${HELP_CLASS}`}>
        {valid
          ? "The row shows the name you choose and your profile picture, if you have one. Untick to leave it at any time."
          : "Use 1 to 64 characters."}
      </p>
      <button className={BUTTON_CLASS} type="submit" disabled={!!busy || !valid || unchanged}>
        {busy === "founder" ? "Saving…" : "Save"}
      </button>
    </form>
  );
}

/** The account's Plan section, under its heading; billing closed, the account has none. */
export function PlanSection({
  billing,
  busy,
  onManage,
  children,
}: {
  billing: BillingSummary;
  busy: string;
  onManage: () => void;
  /** The founders opt-in. */
  children?: ReactNode;
}) {
  return (
    <>
      {billing.plan ? (
        <>
          <p className="mb-1">
            {planLabel({ ...billing, plan: billing.plan })}
          </p>
          <p className={HELP_CLASS}>{planStatus(billing)}</p>
          {billing.withdrawal && (
            <p className={HELP_CLASS}>
              In the EEA or UK, you can withdraw from this contract until {day(billing.withdrawal.until)} for a full refund:{" "}
              <a className={LINK_CLASS} href="/billing#withdraw">
                Withdraw from contract
              </a>
              .
            </p>
          )}
          <ManageBilling busy={busy} onManage={onManage} />
          {children}
        </>
      ) : billing.entitled ? (
        // Entitled without a plan: only the `ADMIN_EMAIL` comp.
        <p className={HELP_CLASS}>Hosted is included with this account (admin).</p>
      ) : (
        <>
          <p className={HELP_CLASS}>
            No plan yet. Hosted adds Natural Voice and the Hosted Relay to every computer you sign in on.
          </p>
          <ChoosePlan />
          {children}
        </>
      )}
    </>
  );
}

/**
 * The durable confirmation `/billing` shows for the held plan, as long as the
 * account holds it (docs/specs/pricing.md -> "Checkout and entitlement"):
 * the plan and price, renewal, what was agreed and when, how to cancel, and
 * refunds.
 */
export function PlanConfirmation({
  billing,
  busy,
  onManage,
}: {
  billing: BillingSummary & { plan: NonNullable<BillingSummary["plan"]> };
  busy: string;
  onManage: () => void;
}) {
  const rows: [string, ReactNode][] = [
    ["Plan", planLabel(billing)],
    ["Status", planStatus(billing)],
    ...(billing.consent
      ? ([
          [
            "You agreed",
            <>
              To the{" "}
              <a className={LINK_CLASS} href={termsArchiveUrl(billing.consent.termsVersion)} target="_blank" rel="noreferrer">
                Terms (version {billing.consent.termsVersion})
              </a>{" "}
              and to automatic renewal, on {new Date(billing.consent.consentedAt).toLocaleString()}.
            </>,
          ],
        ] as [string, ReactNode][])
      : []),
    [
      "Cancel",
      <>
        Any time in Manage billing. You keep Hosted until the end of the period you paid for. If you cannot sign in,
        email <SupportLink /> to cancel.
      </>,
    ],
    [
      "Refunds",
      <>
        Within {refundWindow(billing.plan)}, email <SupportLink /> for a full refund, which ends the plan.
      </>,
    ],
    ...(billing.withdrawal
      ? ([
          [
            "Withdrawal",
            <>
              In the EEA or UK, you can withdraw from this contract until {day(billing.withdrawal.until)} without giving a
              reason, and we refund every payment for it, including tax, with no deduction for the time you used. Use
              Withdraw from contract below, or email <SupportLink />, even if you can no longer sign in.
              <ModelForm termsVersion={billing.consent?.termsVersion ?? TERMS_VERSION} />
            </>,
          ],
        ] as [string, ReactNode][])
      : []),
    ["Receipt", "Stripe emails a receipt for each payment to your billing email."],
  ];
  return (
    <div className={CARD_CLASS}>
      <Facts rows={rows} spacing="mt-4" flush lead="Plan" />
      <div className="mt-6">
        <ManageBilling busy={busy} onManage={onManage} />
      </div>
    </div>
  );
}
