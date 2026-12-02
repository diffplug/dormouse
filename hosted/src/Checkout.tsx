import { useState, type FormEvent } from "react";
import { DASHED_ROW_CLASS, LINK_CLASS, MUTED_TEXT_CLASS } from "dormouse-lib/site/docs-tokens";
import { disclosure, renewalAgreement } from "../server/disclosure";
import { TERMS_VERSION, termsArchiveUrl } from "../server/policy-constants";
import type { Tier } from "../../website/src/lib/hosted-pricing.ts";
import { CHECK_CLASS, HELP_CLASS, PRIMARY_CLASS } from "./classes";
import { WithdrawalRight } from "./Withdrawal";

/**
 * What the buyer agrees to beside the purchase action
 * (docs/specs/pricing.md -> "Checkout and entitlement"), for the chosen plan.
 */
function Terms({ offer }: { offer: Tier }) {
  return (
    <ul className={`text-sm ${MUTED_TEXT_CLASS}`}>
      {Object.values(disclosure(offer.id, offer.price)).map((line) => (
        <li key={line} className={`py-2 leading-snug ${DASHED_ROW_CLASS}`}>
          {line}
        </li>
      ))}
    </ul>
  );
}

/**
 * What the chosen plan commits the buyer to, and the purchase action behind
 * affirmative agreement to the current terms and to automatic renewal.
 */
export function Checkout({
  offer,
  busy,
  onPurchase,
}: {
  /** The plan, at the price checkout will charge. */
  offer: Tier;
  busy: string;
  onPurchase: () => void;
}) {
  const [terms, setTerms] = useState(false);
  const [renewal, setRenewal] = useState(false);
  // Another plan's renewal, or another price's, is asked for again.
  const agreement = renewalAgreement(offer.id, offer.price);
  const [asked, setAsked] = useState(agreement);
  if (asked !== agreement) {
    setAsked(agreement);
    setRenewal(false);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (terms && renewal && !busy) onPurchase();
  }
  return (
    <form onSubmit={submit}>
      <Terms offer={offer} />
      <WithdrawalRight />
      <label className="mt-6 flex items-start gap-3">
        <input
          id="agree-terms"
          type="checkbox"
          className={CHECK_CLASS}
          checked={terms}
          disabled={!!busy}
          onChange={(event) => setTerms(event.target.checked)}
        />
        <span>
          I agree to the{" "}
          <a className={LINK_CLASS} href={termsArchiveUrl(TERMS_VERSION)} target="_blank" rel="noreferrer">
            Dormouse Hosted Terms
          </a>{" "}
          (version {TERMS_VERSION}).
        </span>
      </label>
      <label className="mt-3 flex items-start gap-3">
        <input
          id="agree-renewal"
          type="checkbox"
          className={CHECK_CLASS}
          checked={renewal}
          disabled={!!busy}
          onChange={(event) => setRenewal(event.target.checked)}
        />
        <span>{agreement}</span>
      </label>
      <button className={PRIMARY_CLASS} type="submit" disabled={!!busy || !terms || !renewal}>
        {busy === "checkout" ? "Opening checkout…" : "Continue to payment"}
      </button>
      <p className={`mt-3 ${HELP_CLASS}`}>
        You pay on Stripe’s checkout page. Dormouse never sees your card number.
      </p>
    </form>
  );
}
