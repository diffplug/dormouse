// Rules: docs/specs/hosted.md -> "Billing" and "Metrics"; docs/specs/pricing.md
// -> "Checkout and entitlement".
import { BillingError, SUBSCRIBED, purchaseStanding, type Billing, type BillingDB, type Stripe } from "@pgstencil/stripe";
import type { Context, Hono } from "hono";
import type { Kysely } from "kysely";
import { readJson } from "remote-lib-common";
import { accountQuery, cookieLogin, smallBody, type AccountHost } from "./account-gate";
import { END_REASONS, foundingCohort, foundingLapsed, idOf, run, stripeHoldsPrice, withBilling, type BillingSetup, type PriceCatalog } from "./billing";
import type { BillingClosed, BillingSummary, Withdrawn } from "./billing-summary";
import { entitledSql, subscribedSql } from "./entitlement";
import { ACCOUNT_CLOSING, accountClosing, endAfterClosure } from "./closure";
import { avatarSource } from "./cohort-routes";
import { presentedLines } from "./disclosure";
import { checkoutRef, type MetricEvent } from "./metric-labels";
import { countMetricInTransaction, recordMetric } from "./metrics";
import { CHECKOUT_CLOSED, PRICE_CHANGED, REFUND_DAYS, TERMS_VERSION, VOICE_DAILY_CAP, isFounderInitials, isPlan, type Plan } from "./policy-constants";
import { sendNotices } from "./notices";
import type { NoticeContext } from "./notice-message";
import { recordWithdrawal, recordedWithdrawal, settleWithdrawal, withdrawalOffer, type Contact } from "./withdrawal";
import { SUPPORT_EMAIL } from "../../website/src/lib/hosted-withdrawal";
import type { EmailSender } from "pgstencil";

/** What one request's account deployment provides to the billing routes. */
export interface BillingHost extends AccountHost {
  /** The deployment's billing setup, null while billing is closed; throws when misconfigured. */
  setup(): BillingSetup | null;
  /** The account's mail, which a purchase's confirmation, a withdrawal's acknowledgement, and a dispute's notices go out by. */
  mail(): EmailSender;
}

/** Checkout's answer to a request that does not carry both agreements. */
export const CONSENT_REQUIRED = "Agree to the terms and to automatic renewal first.";

/** Checkout's answer to agreement with a terms version no longer current. */
export const TERMS_CHANGED = "The terms have changed. Reload this page to read them.";

/** Checkout's answer when Stripe would not charge the price the page shows, or cannot say. */
export const CHECKOUT_UNAVAILABLE = `Checkout is unavailable right now, and nothing was charged. Try again later, or email ${SUPPORT_EMAIL}.`;

/** The founders row's answer to an account not subscribed on a founding Price. */
export const FOUNDERS_ONLY = "Only a founding subscription can join the founders row.";

/** The withdrawal route's answer for a contract no longer withdrawable online, or never. */
export const WITHDRAWAL_CLOSED = `This contract can no longer be withdrawn from online. Email ${SUPPORT_EMAIL}.`;

/** Stripe's webhook endpoint. */
export const BILLING_WEBHOOK_PATH = "/api/billing/webhook";

/**
 * The metadata an operator's refund carries, `true`, to correct a charge
 * without ending its subscription (`hosted/README.md` -> "Refund by hand").
 */
export const KEEP_SUBSCRIPTION = "dormouse_keep_subscription";

/** Stripe's events are larger than anything a page sends here. */
export const WEBHOOK_BODY_BYTES = 1024 * 1024;


const JSON_BODY_BYTES = 4096;
const CHECKOUT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9_]{1,250}$/;

/**
 * What a dispute's current status does to its account's subscription: an
 * open one suspends it, one closed in the account's favor restores it, and
 * a lost one is a final reversal, which ends it. An inquiry, or a status
 * this list does not know, changes nothing.
 */
export function disputeAction(status: string): "suspend" | "restore" | "end" | null {
  if (status === "needs_response" || status === "under_review") return "suspend";
  if (status === "won" || status === "warning_closed" || status === "prevented") return "restore";
  if (status === "lost") return "end";
  return null;
}

/**
 * The billing routes on the account origin: the cookie routes a signed-in
 * account drives, and Stripe's webhook. Call before any `/api/*` catch-all.
 */
export function billingRoutes(app: Hono<any>, host: (c: Context) => BillingHost) {
  const gate = cookieLogin(host);

  /**
   * Runs `action` on this deployment's `Billing`, a `BillingError` answered
   * as its status; while billing is closed, answers `closed`, by default 409
   * `CHECKOUT_CLOSED`.
   */
  const billed = async (
    c: Context,
    action: (billing: Billing<Plan>, setup: BillingSetup, catalog: PriceCatalog) => Promise<Response>,
    closed: () => Response = () => c.json({ message: CHECKOUT_CLOSED }, 409),
  ) => {
    const deployment = host(c);
    const setup = deployment.setup();
    if (!setup) return closed();
    try {
      return await withBilling(setup, deployment.databaseUrl, new URL(c.req.url).origin, (billing, catalog) =>
        action(billing, setup, catalog),
      );
    } catch (error) {
      if (error instanceof BillingError) return c.json({ message: error.message }, error.status as 400);
      throw error;
    }
  };

  /** The account's plan, from the synchronized rows the webhook, confirm, and resync keep current. */
  const summary = async (
    c: Context,
    billing: Billing<Plan>,
    setup: BillingSetup,
    catalog: PriceCatalog,
    userId: string,
  ) => {
    const [status, [account], founding, lapsed] = await Promise.all([
      billing.status(userId),
      accountQuery<{
        entitled: boolean;
        subscribed: boolean;
        suspended: boolean;
        founder: boolean;
        name: string | null;
        useInitials: boolean | null;
        image: string | null;
        consent: { termsVersion: string; consentedAt: string } | null;
        withdrawn: Withdrawn | null;
      }>(
        host(c),
        // A held subscription refuses another checkout, so the latest consent is its own.
        `SELECT ${entitledSql("u")} AS entitled,
          ${subscribedSql("u.id")} AS subscribed,
          EXISTS (SELECT FROM dormouse_billing_disputes d WHERE d."userId" = u.id) AS suspended,
          ${subscribedSql("u.id", "$2::text[]")} AS founder,
          f.name, f."useInitials",
          -- Only a founder's picture matters here, and a stored one can be a large data: URL.
          CASE WHEN ${subscribedSql("u.id", "$2::text[]")} THEN u.image END AS image,
          (SELECT json_build_object('termsVersion', k."termsVersion", 'consentedAt', k."consentedAt")
            FROM dormouse_checkout_consents k WHERE k."userId" = u.id
            ORDER BY k."consentedAt" DESC LIMIT 1) AS consent,
          (SELECT json_build_object('reference', w.id, 'subscription', w."subscriptionId", 'plan', w.plan,
              'startedAt', w."contractStartedAt", 'submittedAt', w."submittedAt",
              'acknowledged', EXISTS (SELECT FROM dormouse_billing_notices n WHERE n."withdrawalId" = w.id AND n."sentAt" IS NOT NULL),
              'settled', w."settledAt" IS NOT NULL)
            FROM dormouse_withdrawals w WHERE w."userId" = u.id
            ORDER BY w."submittedAt" DESC LIMIT 1) AS withdrawn
        FROM "user" u LEFT JOIN dormouse_founders f ON f."userId" = u.id WHERE u.id = $1`,
        [userId, setup.founding],
      ),
      foundingCohort(billing, setup.founding),
      foundingLapsed(billing, userId, setup.founding),
    ]);
    // A subscription Stripe still holds, paid up or not: its owner manages it
    // in the portal (a failed card included) and cannot check out again.
    const held = status.subscription && SUBSCRIBED.includes(status.subscription.status) ? status.subscription : null;
    // A contract withdrawn from once is never offered again.
    const offer =
      held && account?.withdrawn?.subscription !== held.id
        ? await withdrawalOffer(billing, userId, held, { cached: true })
        : null;
    return c.json({
      plan: held ? status.plan : null,
      price: held ? (catalog.prices.get(held.price_id)?.usd ?? null) : null,
      // The entitlement's reading, renewal grace and all, so a renewal's
      // rollover never shows a paid plan as a failed payment.
      active: account?.subscribed === true,
      until: held ? (status.accessUntil?.toISOString() ?? null) : null,
      renews: !!held && !held.cancel_at_period_end,
      entitled: account?.entitled === true,
      suspended: account?.suspended === true,
      founding: lapsed ? null : founding,
      foundingLapsed: lapsed,
      // Offered while a founding subscription grants access; `name` while shown.
      founder: {
        offered: account?.founder === true,
        name: account?.name ?? null,
        picture: avatarSource(account?.image ?? null) !== null,
        useInitials: account?.useInitials === true,
      },
      consent: held ? (account?.consent ?? null) : null,
      withdrawal: offer && { subscription: offer.subscription, startedAt: offer.startedAt, until: offer.until, email: offer.email },
      // Only while it describes the held subscription, its settlement still
      // pending, or nothing is held: a plan bought after it is not withdrawn.
      withdrawn:
        account?.withdrawn && (!held || account.withdrawn.subscription === held.id)
          ? account.withdrawn
          : null,
    } satisfies BillingSummary);
  };

  app.get("/api/billing", gate, (c) =>
    billed(
      c,
      (billing, setup, catalog) => summary(c, billing, setup, catalog, c.get("login").userId),
      () => c.json({ closed: true } satisfies BillingClosed),
    ),
  );

  app.post("/api/billing/checkout", smallBody(JSON_BODY_BYTES), gate, async (c) => {
    const { userId, email } = c.get("login");
    const body = await readJson<{ plan?: unknown; ref?: unknown; terms?: unknown; autoRenew?: unknown; price?: unknown }>(c);
    const plan = body?.plan;
    if (!isPlan(plan)) return c.json({ message: "Choose monthly, yearly, or founding." }, 400);
    const ref = checkoutRef(body?.ref);
    return billed(c, async (billing, setup, catalog) => {
      // `price` is what the page showed beside the renewal the buyer agreed to.
      if (typeof body?.terms !== "string" || body.autoRenew !== true || !Number.isSafeInteger(body.price))
        return c.json({ message: CONSENT_REQUIRED }, 400);
      if (body.terms !== TERMS_VERSION) return c.json({ message: TERMS_CHANGED }, 409);
      // A page read before the lapse: it rereads its offers, and founding is gone.
      if (plan === "founding" && (await foundingLapsed(billing, userId, setup.founding)))
        return c.json({ message: PRICE_CHANGED }, 409);
      // Without an email, Stripe Checkout asks for one. A checkout left open
      // for another plan gives way to this one; one that would charge a
      // Price the buyer was not shown, a cohort sold out since the page
      // loaded or one left open at an earlier step included, is refused
      // before Stripe opens it, so the page asks again at the new price.
      let opened: { id: string; url: string; priceId: string };
      try {
        opened = await billing.checkout(userId, email, plan, {
          ...(ref !== "none" && { ref }),
          replace: true,
          expectPrice: (price) => catalog.prices.get(price)?.usd === body.price,
        });
      } catch (error) {
        if (error instanceof BillingError && error.code === "unexpected-price") return c.json({ message: PRICE_CHANGED }, 409);
        throw error;
      }
      const { id, url, priceId } = opened;
      // A closure of this account under way, or done, from another tab: no URL.
      if (await accountClosing(billing, userId)) {
        await billing.cancelCheckout(userId);
        return c.json({ message: ACCOUNT_CLOSING }, 409);
      }
      // `expectPrice` held the body's `price` to the catalog's, which is not
      // Stripe's: a Price set up at another amount never charges it.
      const shownUsd = catalog.prices.get(priceId)!.usd;
      const charges = await stripeHoldsPrice(billing, priceId, shownUsd, plan).catch((error: unknown) => {
        console.error(`Reading Stripe's ${priceId} failed`, error);
        return false;
      });
      if (!charges) {
        console.error(`Checkout refused: Stripe's ${priceId} does not charge the published ${shownUsd} USD for ${plan}`);
        await billing.cancelCheckout(userId);
        return c.json({ message: CHECKOUT_UNAVAILABLE }, 503);
      }
      // Recorded before the URL is answered, for the Price the buyer was shown
      // and what the page says at it, all from this server's own values, never
      // the body's.
      await run(
        billing.db,
        `INSERT INTO public.dormouse_checkout_consents
          ("checkoutId", "termsVersion", "userId", plan, "priceId", "shownUsd", "voiceDailyCap", "presentedText")
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
        [
          id,
          TERMS_VERSION,
          userId,
          plan,
          priceId,
          shownUsd,
          VOICE_DAILY_CAP,
          presentedLines(plan, shownUsd, TERMS_VERSION).join("\n"),
        ],
      );
      recordMetric(c, host(c).databaseUrl, "checkout.started", `${plan}:${ref}`);
      return c.json({ url });
    });
  });

  app.post("/api/billing/confirm", smallBody(JSON_BODY_BYTES), gate, async (c) => {
    const { userId } = c.get("login");
    const checkout = (await readJson<{ checkout?: unknown }>(c))?.checkout;
    if (typeof checkout !== "string" || !CHECKOUT_ID.test(checkout))
      return c.json({ message: "Checkout not found." }, 404);
    return billed(c, async (billing, setup, catalog) => {
      await billing.confirmCheckout(userId, checkout);
      return summary(c, billing, setup, catalog, userId);
    });
  });

  app.post("/api/billing/portal", smallBody(JSON_BODY_BYTES), gate, (c) =>
    billed(c, async (billing) => c.json({ url: await billing.portal(c.get("login").userId) })),
  );

  // An EEA or UK consumer's withdrawal from the contract it names, which must
  // be the held subscription the page offers it for. Recorded with its
  // acknowledgement before the answer, it stands: sending that, or settling,
  // when it fails after is logged, and the cron finishes it. Naming a
  // contract already withdrawn from answers that withdrawal again.
  app.post("/api/billing/withdraw", smallBody(JSON_BODY_BYTES), gate, async (c) => {
    const { userId } = c.get("login");
    const subscription = (await readJson<{ subscription?: unknown }>(c))?.subscription;
    if (typeof subscription !== "string" || !SUBSCRIPTION_ID.test(subscription))
      return c.json({ message: "Choose the contract to withdraw from." }, 400);
    return billed(c, async (billing, setup, catalog) => {
      const contacts = new Map<string, Contact>();
      let row = await recordedWithdrawal(billing, userId, subscription);
      if (!row) {
        const { subscription: held, plan } = await billing.status(userId);
        const offer = held?.id === subscription && plan ? await withdrawalOffer(billing, userId, held) : null;
        if (!offer || held?.id !== subscription || !plan) return c.json({ message: WITHDRAWAL_CLOSED }, 409);
        // Read from Stripe just now, so its acknowledgement need not read it again.
        if (offer.email) contacts.set(userId, { email: offer.email, country: offer.country });
        row = await recordWithdrawal(billing, userId, plan, held, offer);
      }
      const context = { catalog, origin: new URL(c.req.url).origin };
      for (const error of await sendNotices(billing, () => host(c).mail(), context, { userId, contacts }))
        console.error("A notice is recorded but not sent; the cron retries it", error);
      await settleWithdrawal(billing, row).catch((error: unknown) =>
        console.error(`Withdrawal ${row.id} is recorded but not settled; the cron retries it`, error),
      );
      return summary(c, billing, setup, catalog, userId);
    });
  });

  // The founders row: shown by picture, or under the initials `name` when it
  // has none or `useInitials`, only while a founding subscription grants access. Leaving it needs nothing from billing, so it works while
  // billing is closed or failing, and answers 204.
  app.put("/api/billing/founder", smallBody(JSON_BODY_BYTES), gate, async (c) => {
    const { userId } = c.get("login");
    const body = await readJson<{ shown?: unknown; name?: unknown; useInitials?: unknown }>(c);
    const shown = body?.shown;
    const name = body?.name;
    const useInitials = body?.useInitials;
    if (typeof shown !== "boolean" || (shown && (!isFounderInitials(name) || typeof useInitials !== "boolean")))
      return c.json({ message: "Choose initials of 1 to 3 characters." }, 400);
    if (!shown) {
      await accountQuery(host(c), `DELETE FROM dormouse_founders WHERE "userId" = $1`, [userId]);
      return c.body(null, 204);
    }
    return billed(c, async (billing, setup, catalog) => {
      const joined = await accountQuery(
        host(c),
        `INSERT INTO dormouse_founders ("userId", name, "useInitials")
        SELECT $1, $2, $4 WHERE ${subscribedSql("$1::text", "$3::text[]")}
        ON CONFLICT ("userId") DO UPDATE SET name = EXCLUDED.name, "useInitials" = EXCLUDED."useInitials"
        RETURNING "userId"`,
        [userId, name, setup.founding, useInitials],
      );
      if (!joined.length) return c.json({ message: FOUNDERS_ONLY }, 409);
      return summary(c, billing, setup, catalog, userId);
    });
  });

  // Stripe's: the raw body under its signature, 2xx only once `webhook()` has
  // committed; any other failure throws to `onError`'s 503, which Stripe
  // retries, and billing closed answers 503 too, so its events wait.
  app.post(BILLING_WEBHOOK_PATH, smallBody(WEBHOOK_BODY_BYTES), async (c) => {
    const signature = c.req.header("stripe-signature");
    if (!signature) return c.json({ message: "Missing signature." }, 400);
    const body = await c.req.text();
    return billed(c, async (billing, _setup, catalog) => {
      await processEvent(billing, body, signature, () => host(c).mail(), { catalog, origin: new URL(c.req.url).origin });
      return c.json({ received: true });
    }, () => c.json({ message: CHECKOUT_CLOSED }, 503));
  });
}

/**
 * One event, verified once: pgstencil's synchronization, and in its
 * transaction the counts, dispute suspensions, a completed checkout's
 * confirmation, and their notices' records, so a redelivery repeats none. A
 * full refund, unless the operator marked it a correction, or a lost dispute
 * then ends the subscription in Stripe, after the commit and on every delivery
 * until it has, and only then is a lost dispute's suspension lifted, so a
 * failed end leaves it for the redelivery or the cron; a dispute's or a
 * purchase's notice is then sent, and the cron retries one that fails.
 * Last, any subscription its owner still holds once their account is closed
 * ends ({@link endAfterClosure}).
 */
async function processEvent(
  billing: Billing<Plan>,
  body: string,
  signature: string,
  mail: () => EmailSender,
  context: NoticeContext,
) {
  const event = await billing.verifyWebhook(body, signature);
  // A dispute's event may be stale: read its current status, and its charge,
  // from Stripe before any write. Its owner is pgstencil's, through the charge.
  let dispute: { id: string; charge: Stripe.Charge; action: ReturnType<typeof disputeAction> } | null = null;
  if (event.type.startsWith("charge.dispute.")) {
    const current = await billing.stripe.disputes.retrieve((event.data.object as Stripe.Dispute).id, {
      expand: ["charge"],
    });
    dispute = { id: current.id, charge: current.charge as Stripe.Charge, action: disputeAction(current.status) };
  }
  // Set by `apply`, which pgstencil runs inside the event's transaction, and
  // skips for an event already processed.
  let owner = null as string | null;
  let purchased = false as boolean;
  await billing.webhook(event, async (verified, trx, { ownerId, subscription: synced }) => {
    owner = ownerId;
    const count = (event: MetricEvent, label: string) =>
      countMetricInTransaction((text, values) => run(trx, text, values), event, label);
    const completed = await billing.completedCheckout(verified, trx);
    if (completed && isPlan(completed.plan)) {
      await count("checkout.completed", `${completed.plan}:${checkoutRef(completed.ref)}`);
      const subscription = idOf((verified.data.object as Stripe.Checkout.Session).subscription);
      if (subscription) {
        await run(
          trx,
          `INSERT INTO public.dormouse_billing_notices (id, "userId", kind, "subscriptionId", "checkoutId", "createdAt")
          VALUES (gen_random_uuid()::text, $1, 'purchase', $2, $3, $4) ON CONFLICT DO NOTHING`,
          [completed.ownerId, subscription, completed.operation, billing.time.now()],
        );
        purchased = true;
      }
    }
    if (verified.type === "customer.subscription.deleted") {
      const subscription = verified.data.object as Stripe.Subscription;
      const plan = billing.planOf(subscription.items.data[0]?.price.id);
      const standing = purchaseStanding(subscription, { refundDays: REFUND_DAYS });
      if (plan && (standing === "purchased" || standing === "refund-window"))
        await count(
          standing === "refund-window" || synced?.end_reason === END_REASONS.refund
            ? "subscription.refunded"
            : "subscription.canceled",
          plan,
        );
    }
    if (dispute && ownerId && dispute.action !== "end")
      await recordDispute(trx, dispute.id, ownerId, dispute.action, billing.time.now());
  });
  const refunded = event.type === "charge.refunded" ? (event.data.object as Stripe.Charge) : null;
  const reversed = refunded?.refunded ? refunded : dispute?.action === "end" ? dispute.charge : null;
  // A redelivery after a failed end runs no `apply`: the charge names the owner.
  if (reversed || dispute) owner ??= await billing.ownerOfCustomer(idOf((reversed ?? dispute!.charge).customer));
  if (owner && reversed && !(reversed === refunded && (await markedCorrection(billing, refunded))))
    await endForRefund(billing, owner, reversed);
  if (owner && dispute?.action === "end") await recordDispute(billing.db, dispute.id, owner, "end", billing.time.now());
  if (owner && (dispute || purchased))
    for (const error of await sendNotices(billing, mail, context, { userId: owner }))
      console.error("A notice is recorded but not sent; the cron retries it", error);
  // A subscription for an account already closed, such as one a checkout
  // started before the closure paid for after it, ends and is refunded; a
  // failed end fails the event, so the redelivery, which runs no `apply`,
  // finds the owner through the event's customer and ends it.
  const customer = idOf((event.data.object as { customer?: string | { id: string } | null }).customer);
  if (!owner && customer) owner = await billing.ownerOfCustomer(customer);
  if (owner) await endAfterClosure(billing, owner);
}

/**
 * Whether the operator marked the refund that completed `charge` a correction.
 * An endive charge event embeds no refunds, so Stripe's list says, on
 * every delivery; it runs newest first, and the newest refund is the one that
 * completed the charge. An earlier refund's mark never binds a later one.
 */
async function markedCorrection(billing: Billing<Plan>, charge: Stripe.Charge): Promise<boolean> {
  const { data } = await billing.stripe.refunds.list({ charge: charge.id, limit: 1 });
  return data[0]?.metadata?.[KEEP_SUBSCRIPTION] === "true";
}

/**
 * The subscription `charge` paid for, through its invoice: the pinned API
 * version's charge names no invoice, so the invoice payments of its
 * PaymentIntent do. Null when that names no one subscription.
 */
async function subscriptionPaidBy(billing: Billing<Plan>, charge: Stripe.Charge): Promise<string | null> {
  const intent = idOf(charge.payment_intent);
  if (!intent) return null;
  const payments = await billing.stripe.invoicePayments.list({
    payment: { type: "payment_intent", payment_intent: intent },
    expand: ["data.invoice"],
  });
  const paid = new Set(
    payments.data.flatMap((payment) => {
      const subscription = idOf((payment.invoice as Stripe.Invoice).parent?.subscription_details?.subscription);
      return subscription ? [subscription] : [];
    }),
  );
  return paid.size === 1 ? [...paid][0]! : null;
}

/**
 * Opens or closes dispute `disputeId`'s suspension of `owner`, as `action`
 * says, recording the notice it owes in the same statement: opening it, its
 * suspension notice; closing it in the account's favor, its restoration
 * notice, unless another open dispute still suspends the account.
 */
async function recordDispute(
  trx: Kysely<BillingDB>,
  disputeId: string,
  owner: string,
  action: ReturnType<typeof disputeAction>,
  now: Date,
) {
  if (action === "suspend")
    await run(
      trx,
      `WITH opened AS (
        INSERT INTO public.dormouse_billing_disputes ("disputeId", "userId") VALUES ($1, $2)
        ON CONFLICT ("disputeId") DO NOTHING RETURNING "userId")
      INSERT INTO public.dormouse_billing_notices (id, "userId", kind, "disputeId", "createdAt")
      SELECT gen_random_uuid()::text, "userId", 'dispute_suspended', $1, $3 FROM opened
      ON CONFLICT DO NOTHING`,
      [disputeId, owner, now],
    );
  else if (action)
    // The statement reads the table as it was before its own delete.
    await run(
      trx,
      `WITH closed AS (
        DELETE FROM public.dormouse_billing_disputes WHERE "disputeId" = $1 RETURNING "userId")
      INSERT INTO public.dormouse_billing_notices (id, "userId", kind, "disputeId", "createdAt")
      SELECT gen_random_uuid()::text, "userId", 'dispute_restored', $1, $2 FROM closed
      WHERE $3 AND NOT EXISTS (
        SELECT FROM public.dormouse_billing_disputes other
        WHERE other."userId" = closed."userId" AND other."disputeId" <> $1)
      ON CONFLICT DO NOTHING`,
      [disputeId, now, action === "restore"],
    );
}

/** How many open disputes one cron run reads from Stripe at most. */
const DISPUTE_RESYNC_BATCH = 20;

/**
 * The cron's dispute pass, so a missed close event never suspends an account
 * for good: reads the current status of up to {@link DISPUTE_RESYNC_BATCH}
 * open disputes from Stripe, least recently checked first, and acts on each
 * as its webhook would. A lost one ends its subscription before its row
 * goes, so a failed end is retried; one closed either way records its
 * restoration notice as the webhook does, which the notice pass then sends.
 * Answers the failures.
 */
export async function resyncDisputes(billing: Billing<Plan>): Promise<unknown[]> {
  const rows = await run<{ disputeId: string; userId: string }>(
    billing.db,
    `SELECT "disputeId", "userId" FROM public.dormouse_billing_disputes
    ORDER BY "checkedAt" NULLS FIRST, "openedAt" LIMIT $1`,
    [DISPUTE_RESYNC_BATCH],
  );
  const failed: unknown[] = [];
  for (const { disputeId, userId } of rows)
    try {
      const current = await billing.stripe.disputes.retrieve(disputeId, { expand: ["charge"] });
      const action = disputeAction(current.status);
      if (action === "end") await endForRefund(billing, userId, current.charge as Stripe.Charge);
      await billing.db.transaction().execute(async (trx) => {
        const now = billing.time.now();
        await run(trx, `UPDATE public.dormouse_billing_disputes SET "checkedAt" = $2 WHERE "disputeId" = $1`, [
          disputeId,
          now,
        ]);
        if (action !== "suspend") await recordDispute(trx, disputeId, userId, action, now);
      });
    } catch (error) {
      failed.push(error);
    }
  return failed;
}

/**
 * Ends at once, without proration or a final invoice (`billing.end`), the
 * subscription that `charge`, `owner`'s, paid for, now fully refunded other
 * than as a correction, or finally reversed, while it is the owner's current one. A charge for an
 * older subscription, one that names no subscription, or one already ended,
 * as on a redelivery once it has, ends nothing; the first two are logged,
 * though production Workers retain no logs.
 */
async function endForRefund(billing: Billing<Plan>, owner: string, charge: Stripe.Charge) {
  const { subscription } = await billing.status(owner);
  if (!subscription || !SUBSCRIBED.includes(subscription.status)) return;
  const paidFor = await subscriptionPaidBy(billing, charge);
  if (paidFor !== subscription.id) {
    console.warn(
      `Charge ${charge.id} was refunded or reversed in full, but paid for ${paidFor ?? "no one subscription"}, not ${subscription.id}; ending nothing`,
    );
    return;
  }
  await billing.end(owner, subscription.id, { reason: END_REASONS.refund });
}
