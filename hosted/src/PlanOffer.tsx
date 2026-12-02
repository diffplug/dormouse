import type { ReactNode } from "react";
import { PlanCards } from "../../website/src/components/PlanCards.tsx";
import { useCohort } from "../../website/src/lib/hosted-cohorts.ts";
import { PLAN_NAMES, foundingTier, type Tier } from "../../website/src/lib/hosted-pricing.ts";
import { SITE_ORIGIN } from "../../website/src/lib/site-meta.ts";
import type { BillingSummary } from "../server/billing-summary";
import type { Plan } from "../server/policy-constants";
import { foundingOffer, planOffer } from "./billing";
import { HELP_CLASS } from "./classes";

/**
 * The Hosted page's plan cards, until one is chosen: then that card alone,
 * beside the steps to buying it.
 */
export function PlanOffer({
  billing,
  plan,
  onPlan,
  disabled,
  status,
  steps,
}: {
  /** Null while billing is closed or unread. */
  billing: BillingSummary | null;
  plan: Plan | null;
  /** A card chosen, or null to choose again. */
  onPlan: (plan: Plan | null) => void;
  disabled: boolean;
  /** The page's error and notice, kept out of the card's way. */
  status?: ReactNode;
  steps: (offer: Tier) => ReactNode;
}) {
  const live = useCohort();
  // Founding as checkout sells it to this account, with that cohort's seats.
  const founding = billing ? foundingOffer(billing.founding) : foundingTier();
  const cohort = billing?.founding ? { ...live, seatsLeft: billing.founding.seatsLeft } : live;
  const offer = plan && planOffer(plan, founding);
  // The row and a chosen card differ in height, most of all stacked.
  const choose = (next: Plan | null) => {
    onPlan(next);
    window.scrollTo?.(0, 0);
  };

  const note = billing?.foundingLapsed
    ? "Your founding price ended with your earlier subscription, so subscribing again is at the list price."
    : plan && !offer && `${PLAN_NAMES[plan]} is no longer on sale.`;
  const above = (
    <>
      {status}
      {note && <p className={HELP_CLASS}>{note}</p>}
    </>
  );

  return (
    <>
      {!offer && above}
      <PlanCards
        site={SITE_ORIGIN}
        founding={founding}
        cohort={cohort}
        buy={{ onBuy: (tier) => choose(tier.id), href: () => null }}
        free={{ label: "Self-host", path: "/self-host", footnote: "Run your own Relay" }}
        chosen={
          offer && {
            tier: offer,
            onToggle: onPlan,
            onChange: () => choose(null),
            disabled,
            steps: (
              <>
                {above}
                {steps(offer)}
              </>
            ),
          }
        }
      />
    </>
  );
}
