import { HOSTED_REF_PARAM, isHostedRef, type HostedRef } from "dormouse-lib/lib/hosted-links";
import {
  FOUNDING_LADDER,
  HOSTED_MONTHLY,
  HOSTED_YEARLY,
  foundingTier,
  type Tier,
} from "../../website/src/lib/hosted-pricing.ts";
import type { BillingSummary } from "../server/billing-summary";
import { isPlan, type Plan } from "../server/policy-constants";
import { forget, keep, kept } from "./kept";

/** A date as the account pages show it, in the reader's locale. */
export const day = (iso: string) => new Date(iso).toLocaleDateString();

/** What `/checkout` arrived with, kept through a provider's sign-in. */
export interface CheckoutIntent {
  plan: Plan | null;
  /** Which link sent the buyer: one of `HOSTED_REFS`, `other`, or none. */
  ref: HostedRef | "other" | null;
}

// Provider sign-in returns to `/account`, so the plan and ref are kept; nothing
// else of the checkout is.
export const CHECKOUT_KEY = "dormouse-hosted-checkout";
export const CHECKOUT_TTL_MS = 10 * 60_000;

function stored(): CheckoutIntent | null {
  const value = kept(CHECKOUT_KEY, CHECKOUT_TTL_MS);
  if (!value) return null;
  const { plan, ref } = value;
  return { plan: isPlan(plan) ? plan : null, ref: isHostedRef(ref) || ref === "other" ? ref : null };
}

/** Keeps the checkout this tab is on through a provider's sign-in. */
export const keepCheckout = (intent: CheckoutIntent) => keep(CHECKOUT_KEY, intent);

/** Ends the checkout this tab was on, so the account page stays the account page. */
export const forgetCheckout = () => forget(CHECKOUT_KEY);

/**
 * The checkout this load continues, or null. On `/checkout` its `plan` and
 * `ref` come off the address bar, so a copied link never carries the ref;
 * back from a provider's sign-in (`/account`, or `/login` after a failed
 * one), they come from storage while still fresh.
 */
export function takeCheckout(): CheckoutIntent | null {
  const { pathname, search } = location;
  if (pathname === "/checkout") {
    const params = new URLSearchParams(search);
    const resumed = !params.has("plan") && !params.has(HOSTED_REF_PARAM) && stored();
    if (resumed) return resumed;
    const plan = params.get("plan");
    const ref = params.get(HOSTED_REF_PARAM);
    const intent: CheckoutIntent = {
      plan: isPlan(plan) ? plan : null,
      ref: ref === null ? null : isHostedRef(ref) ? ref : "other",
    };
    history.replaceState(null, "", pathname);
    keepCheckout(intent);
    return intent;
  }
  return pathname === "/account" || pathname === "/login" ? stored() : null;
}

/**
 * The checkout Stripe returned from on `/billing?checkout=`, taken off the
 * address bar so a reload or a bookmark never confirms it again; null
 * anywhere else.
 */
export function takeConfirmation(): string | null {
  if (location.pathname !== "/billing") return null;
  const checkout = new URLSearchParams(location.search).get("checkout");
  history.replaceState(null, "", location.pathname);
  if (checkout !== null) forgetCheckout();
  return checkout || null;
}

/** Founding at the open cohort's step, which the server reads; null when not on sale to this account. */
export function foundingOffer(founding: BillingSummary["founding"]): Tier | null {
  const step = founding && FOUNDING_LADDER[founding.cohort];
  return step ? { ...foundingTier(), price: step } : null;
}

/** `plan` as it sells beside `founding`'s offer; null once off sale. */
export const planOffer = (plan: Plan, founding: Tier | null): Tier | null =>
  ({ monthly: HOSTED_MONTHLY, yearly: HOSTED_YEARLY, founding })[plan];
