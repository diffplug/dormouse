import { expect, test } from "vitest";
import { STRIPE_API_RELEASE } from "@pgstencil/stripe";

/** The Stripe API version production's webhook endpoint renders events at (hosted/README.md -> "Webhook endpoint"). */
const PRODUCTION_ENDPOINT = "2026-10-28.endive";

test("the webhook accepts the Stripe API version production's endpoint sends", () => {
  expect(
    PRODUCTION_ENDPOINT.endsWith(`.${STRIPE_API_RELEASE}`),
    `The installed @pgstencil/stripe accepts Stripe's ${STRIPE_API_RELEASE} major release, but production's webhook endpoint ` +
      `renders events at ${PRODUCTION_ENDPOINT}, so deploying this would refuse every billing event. ` +
      `Follow hosted/README.md -> "Move the Stripe API version"; change this literal only as part of that procedure.`,
  ).toBe(true);
});
