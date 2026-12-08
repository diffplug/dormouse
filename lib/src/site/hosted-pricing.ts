/**
 * The plans Dormouse Hosted sells, and the structured data that republishes
 * them.
 *
 * One owner for every price on the site. The page renders from this table, the
 * JSON-LD is derived from it, and `website/src/pages/Hosted.test.tsx` reads it
 * rather than restating the numbers — a price written twice is a price that
 * will eventually disagree with itself.
 *
 * See docs/specs/pricing.md -> Published prices and -> The Hosted page.
 */
import { HOSTED_REF_PARAM, HOSTED_THEME_PARAM, type HostedRef } from "../lib/hosted-links";

/**
 * List prices, which the founding ladder climbs toward and is struck against.
 *
 * Annual is two months free against monthly, and monthly is the reference
 * price every other number is read against (docs/specs/pricing.md -> Tiers).
 */
export const LIST_MONTHLY = 10;
export const LIST_ANNUAL = 100;

/** What a year of Hosted saves against twelve months of it. */
export const YEARLY_SAVING = LIST_MONTHLY * 12 - LIST_ANNUAL;

/** Seats in one founding cohort, and the step between cohorts. */
export const FOUNDING_COHORT_SIZE = 100;
const FOUNDING_LADDER_BASE = 50;
const FOUNDING_LADDER_STEP = 10;

/**
 * Every price the founding ladder passes through, in cohort order.
 *
 * The ladder climbs $10 per cohort of 100 and stops on reaching list, which is
 * where founding closes for good — so the last step is the one below list,
 * never list itself.
 */
export const FOUNDING_LADDER: readonly number[] = Array.from(
  { length: (LIST_ANNUAL - FOUNDING_LADDER_BASE) / FOUNDING_LADDER_STEP },
  (_, i) => FOUNDING_LADDER_BASE + i * FOUNDING_LADDER_STEP,
);

/**
 * How many founding cohorts had closed when this build was made.
 *
 * The founding price the page prerenders, and its JSON-LD, which keep it
 * until the next deploy; the plan cards show the open cohort's price once the
 * cohort read answers (docs/specs/pricing.md -> The Hosted page). Bump this
 * when a cohort closes.
 */
export const FOUNDING_COHORTS_CLOSED = 0;

/** One purchasable plan, at the price it is on sale at today. */
export type Tier = {
  /** The plan name checkout and the account's billing routes use. */
  id: "monthly" | "yearly" | "founding";
  /** What the buy button calls it. */
  name: string;
  /** What the buyer pays today, in whole US dollars. */
  price: number;
  /** The unit after the price: "/month", "/year". */
  per: string;
  /** UN/CEFACT unit for the recurring charge. */
  billingUnit: "MON" | "ANN";
  /** The list price struck through beside this one, where there is one. */
  listPrice?: number;
};

const FOUNDING_NAME = "Founding";

/** The two ways to pay for Hosted at list, which the Hosted card toggles between. */
export const HOSTED_MONTHLY: Tier = {
  id: "monthly",
  name: "Hosted monthly",
  price: LIST_MONTHLY,
  per: "/month",
  billingUnit: "MON",
};

export const HOSTED_YEARLY: Tier = {
  id: "yearly",
  name: "Hosted yearly",
  price: LIST_ANNUAL,
  per: "/year",
  billingUnit: "ANN",
};

/** Founding at `open`'s step, or this build's, read against annual list. */
export function foundingTier(open: number | null = null): Tier {
  return {
    id: "founding",
    name: FOUNDING_NAME,
    price: FOUNDING_LADDER[Math.min(open ?? FOUNDING_COHORTS_CLOSED, FOUNDING_LADDER.length - 1)],
    per: "/year",
    billingUnit: "ANN",
    listPrice: LIST_ANNUAL,
  };
}

/** Each plan's name, as checkout, the account page, and Hosted's billing emails call it. */
export const PLAN_NAMES: Record<Tier["id"], string> = {
  monthly: HOSTED_MONTHLY.name,
  yearly: HOSTED_YEARLY.name,
  founding: FOUNDING_NAME,
};

/** How often `plan` renews. */
export const planInterval = (plan: Tier["id"]): "month" | "year" => (plan === "monthly" ? "month" : "year");

/** Every paid plan on sale, in the order the page shows them. */
export function tiersOnSale(): Tier[] {
  return [HOSTED_MONTHLY, HOSTED_YEARLY, foundingTier()];
}

/** The account app's checkout, which signs the buyer in before it shows the plan. */
export const CHECKOUT_PAGE = "https://hosted.dormouse.sh/checkout";

/** Where `tier`'s buy button goes, carrying the visit's `ref` and the page's theme. */
export function checkoutUrl(tier: Tier, ref: HostedRef | "other" | null, themeId: string | null): string {
  const url = new URL(CHECKOUT_PAGE);
  url.searchParams.set("plan", tier.id);
  if (ref) url.searchParams.set(HOSTED_REF_PARAM, ref);
  if (themeId) url.searchParams.set(HOSTED_THEME_PARAM, themeId);
  return url.href;
}

/**
 * `Product` / `Offer` structured data for the paid plans, at the prices the
 * page prints.
 *
 * Prerendered with the rest of the prices so an assistant fetching the page
 * can quote them without running the counters.
 */
export function pricingJsonLd(pageUrl: string): string {
  const data = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: "Dormouse Hosted",
    description:
      "The Individual plan for Dormouse: the Hosted Relay for Pocket and Natural Voice "
      + "for spoken alarms. The terminal itself stays free.",
    brand: { "@type": "Brand", name: "Dormouse" },
    url: pageUrl,
    offers: tiersOnSale().map((tier) => ({
      "@type": "Offer",
      name: tier.name,
      price: String(tier.price),
      priceCurrency: "USD",
      url: `${pageUrl}#pricing`,
      availability: "https://schema.org/InStock",
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price: String(tier.price),
        priceCurrency: "USD",
        billingDuration: 1,
        unitCode: tier.billingUnit,
      },
    })),
  };
  // `<` cannot appear in any value above, but a later edit should not be the
  // thing that discovers an inline script ends at the first `</`.
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
