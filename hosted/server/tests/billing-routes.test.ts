import { test, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { EmailDev, escapeHtml } from "pgstencil";
import { createTestContext } from "pgstencil/testing";
import { queryDatabase } from "pgstencil/postgres";
import { FOUNDING_COHORT_SIZE, FOUNDING_LADDER, LIST_ANNUAL, LIST_MONTHLY } from "dormouse-lib/site/hosted-pricing";
import {
  DIFFPLUG_POSTAL_ADDRESS,
  MODEL_WITHDRAWAL_FORM,
  SUPPORT_EMAIL,
  WITHDRAWAL_RIGHT,
  WITHDRAWAL_STATEMENT,
} from "dormouse-lib/site/hosted-withdrawal";
import { accountCron } from "../account-routes";
import { alertLines } from "../billing-alert";
import { END_REASONS, resyncBilling, type BillingSetup } from "../billing";
import { noticeMail } from "../notices";
import { COHORT_ENDPOINT, MAX_SHOWN_FOUNDERS } from "dormouse-lib/site/hosted-cohorts";
import {
  BILLING_WEBHOOK_PATH,
  CHECKOUT_UNAVAILABLE,
  CONSENT_REQUIRED,
  FOUNDERS_ONLY,
  KEEP_SUBSCRIPTION,
  TERMS_CHANGED,
  WEBHOOK_BODY_BYTES,
  WITHDRAWAL_CLOSED,
  billingRoutes,
  disputeAction,
} from "../billing-routes";
import { ACCOUNT_CLOSING, CLOSE_RECENT_LOGIN, CLOSE_UNAVAILABLE, closureRoutes } from "../closure";
import { AVATAR_BYTES, COHORT_CACHE_MS, FOUNDER_AVATAR_PREFIX, cohortRoutes } from "../cohort-routes";
import { entitledSql } from "../entitlement";
import { WITHDRAWAL_OPEN_DAYS } from "../withdrawal";
import { migrations } from "../migrations";
import { DEV_FOUNDING_PRICES } from "../billing-dev";
import { disclosure, presentedLines } from "../disclosure";
import { CHECKOUT_CLOSED, PRICE_CHANGED, TERMS_VERSION, VOICE_DAILY_CAP, termsArchiveUrl } from "../policy-constants";
import { ORIGINS } from "./bundle";
import { CHANGED_PRICES, CHANGED_USD, stripeFake } from "./stripe-fake";
import { workerDatabases } from "./worker-roles";
import "./database-services";

// The billing routes in Node, on real Postgres and the Stripe fake: what a
// signed-in account may ask, what Stripe's webhook does, and what each counts.

const origin = ORIGINS.account;
const PURCHASE_SUBJECT = "Your Dormouse Hosted subscription confirmation";
/** What the checkout page sends once both boxes are ticked, beside `plan` at the price it showed. */
const consent = (plan: string) => ({
  plan,
  terms: TERMS_VERSION,
  autoRenew: true,
  price: plan === "monthly" ? LIST_MONTHLY : plan === "yearly" ? LIST_ANNUAL : FOUNDING_LADDER[0],
});

async function fixture({ closed = false } = {}) {
  const context = await createTestContext({ migrations, now: new Date().toISOString() });
  const databases = await workerDatabases(context.database.url);
  const stripe = await stripeFake(context.time, context.random);
  const sql = <Row extends Record<string, unknown>>(text: string, values?: unknown[]) =>
    queryDatabase<Row>(context.database.url, text, values);
  /** user id → its session's user, as `get-session` answers it, and when that login began. */
  const users = new Map<string, { id: string; email: string | null; emailVerified: boolean }>();
  const logins = new Map<string, string>();
  const inbox = new EmailDev(context.time);
  /** Every email but purchase confirmations, which {@link buy} sends every test and {@link confirmations} reads. */
  const email = { all: () => inbox.all().filter((message) => message.subject !== PURCHASE_SUBJECT) };
  const confirmations = () => inbox.all().filter((message) => message.subject === PURCHASE_SUBJECT);
  /** Mail sends to fail, before any goes out. */
  const mailing = { failures: 0 };
  const mail = () => ({
    send: async (message: Parameters<EmailDev["send"]>[0]) => {
      if (mailing.failures > 0) {
        mailing.failures--;
        throw new Error("Postmark outage");
      }
      await inbox.send(message);
    },
  });
  /** Each Burrow socket, and each session's Client sockets, closure asked to close. */
  const closedBurrows: string[] = [];
  const closedSessions: string[] = [];
  const host = {
    databaseUrl: context.database.url,
    auth: async (request: Request) => {
      const id = /(?:^|; )u=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
      const user = id && users.get(id);
      return Response.json(user ? { user, session: { createdAt: logins.get(user.id) ?? new Date().toISOString() } } : null);
    },
    setup: (): BillingSetup | null => (closed ? null : stripe.setup),
    mail,
    closeBurrow: async (_userId: string, burrowId: string) => closedBurrows.push(burrowId),
    closeSessions: async (_userId: string, tokenHashes: string[]) => closedSessions.push(...tokenHashes),
    nudgeBurrows: async () => {},
  };
  const app = new Hono();
  billingRoutes(app, () => host);
  closureRoutes(app, () => host);
  /** The isolate's clock the public routes cache by. */
  const clock = { now: 1_000_000 };
  cohortRoutes(
    app,
    () => ({ databaseUrl: context.database.url, setup: (): BillingSetup | null => (closed ? null : stripe.setup) }),
    () => clock.now,
  );
  // The account Worker's `onError`.
  app.onError((_error, c) => c.json({ message: "unavailable" }, 503));
  /** A public read, as the site's Worker forwards it: no cookie, no browser headers; in a Worker, with its `ctx`. */
  const visit = (path: string, ctx?: { waitUntil(promise: Promise<unknown>): void }) =>
    app.request(
      origin + path,
      { headers: { accept: "*/*" } },
      undefined,
      ctx && { ...ctx, passThroughOnException: () => {}, props: {} },
    );

  /** A signed-in account; `email: null` is a provider-only one. */
  const account = async (email: string | null = `${randomUUID()}@example.test`, emailVerified = email !== null) => {
    const id = randomUUID();
    await sql(`INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, $1, $2, $3)`, [
      id,
      email ?? `${id}@identity.pgstencil.invalid`,
      emailVerified,
    ]);
    users.set(id, { id, email, emailVerified });
    const request = (path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
      app.request(origin + path, {
        method: init.method ?? "GET",
        headers: {
          cookie: `u=${id}`,
          "content-type": "application/json",
          ...((init.method ?? "GET") === "GET" ? { "sec-fetch-site": "same-origin" } : { origin }),
          ...init.headers,
        },
        ...(init.body !== undefined && { body: typeof init.body === "string" ? init.body : JSON.stringify(init.body) }),
      });
    const summary = async () => (await (await request("/api/billing")).json()) as Record<string, unknown>;
    return { id, request, summary };
  };

  const webhook = (body: string, signature?: string) =>
    app.request(origin + BILLING_WEBHOOK_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", ...(signature && { "stripe-signature": signature }) },
      body,
    });
  /** Signs and sends `event` to the webhook. */
  const send = (event: Parameters<typeof stripe.dev.signed>[0]) => {
    const { body, signature } = stripe.dev.signed(event);
    return webhook(body, signature);
  };
  /** Every event {@link deliver} sent, in order. */
  const delivered: Parameters<typeof send>[0][] = [];
  /** Sends every pending StripeDev event, each answered 200. */
  const deliver = async () => {
    while (stripe.dev.events.length) {
      const response = await send(stripe.dev.events[0]!);
      expect(response.status, await response.clone().text()).toBe(200);
      delivered.push(stripe.dev.events.shift()!);
    }
  };
  /** A request with no login, from the account's own page. */
  const anonymous = (path: string, method = "GET") =>
    app.request(origin + path, {
      method,
      headers: { "content-type": "application/json", ...(method === "GET" ? { "sec-fetch-site": "same-origin" } : { origin }) },
      ...(method !== "GET" && { body: "{}" }),
    });
  /** Starts `plan` for `who`, answering its open Stripe session. */
  const startCheckout = async (who: Awaited<ReturnType<typeof account>>, plan: string, ref?: string) => {
    const started = await who.request("/api/billing/checkout", { method: "POST", body: { ...consent(plan), ref } });
    expect(started.status, await started.clone().text()).toBe(200);
    const { url } = (await started.json()) as { url: string };
    return [...stripe.dev.checkouts.values()].find((s) => s.url === url)!;
  };
  /**
   * Starts `plan` for `who` and completes it in StripeDev, delivering its
   * events. Its confirmation's row goes, so a test of another notice reads
   * only its own; {@link startCheckout} keeps it.
   */
  const buy = async (who: Awaited<ReturnType<typeof account>>, plan: string, ref?: string) => {
    const session = await startCheckout(who, plan, ref);
    const subscription = stripe.dev.completeCheckout(session.id);
    await deliver();
    await sql(`DELETE FROM dormouse_billing_notices WHERE kind = 'purchase'`);
    return { session, subscription };
  };
  /** Each subscription Hosted ended (`billing.end`), and the reason it recorded. */
  const ended = () =>
    sql<{ subscription: string; reason: string }>(
      `SELECT id AS subscription, end_reason AS reason FROM pgstencil_billing.subscriptions
      WHERE end_reason IS NOT NULL ORDER BY id`,
    );
  const metrics = () =>
    sql<{ event: string; label: string; count: string }>(
      `SELECT event, label, count FROM dormouse_metrics_daily WHERE event LIKE 'checkout.%' OR event LIKE 'subscription.%'
      ORDER BY event, label`,
    ).then((rows) => rows.map((row) => `${row.event} ${row.label} ${row.count}`));
  /** Whether `userId` is entitled, as each Worker's own role reads it. */
  const entitledOn = async (userId: string) => {
    const read = async (url: string) =>
      (await queryDatabase<{ is: boolean }>(url, `SELECT ${entitledSql("u")} AS is FROM "user" u WHERE u.id = $1`, [userId]))[0]
        ?.is;
    const all = [await read(databases.account), await read(databases.relay), await read(databases.voice)];
    expect(new Set(all).size, "every Worker's role agrees").toBe(1);
    return all[0];
  };
  return {
    ...context,
    ...stripe,
    host,
    sql,
    account,
    anonymous,
    delivered,
    webhook,
    send,
    deliver,
    startCheckout,
    buy,
    metrics,
    ended,
    entitledOn,
    email,
    confirmations,
    mail,
    mailing,
    logins,
    closedBurrows,
    closedSessions,
    clock,
    visit,
    close: async () => {
      await stripe.close();
      await context.close();
    },
  };
}

test("a dispute's status suspends, restores, or ends, and an inquiry changes nothing", () => {
  expect(
    ["needs_response", "under_review", "won", "warning_closed", "prevented", "lost", "warning_needs_response", "new_status"].map(
      disputeAction,
    ),
  ).toEqual(["suspend", "suspend", "restore", "restore", "restore", "end", null, null]);
});

test("closed, a signed-in account reads billing as closed and every billing change but leaving the founders row answers 409, after the login gate", async ({
  onTestFinished,
}) => {
  const f = await fixture({ closed: true });
  onTestFinished(f.close);
  const member = await f.account();
  const read = await member.request("/api/billing");
  expect([read.status, await read.json()]).toEqual([200, { closed: true }]);
  expect((await f.anonymous("/api/billing")).status).toBe(401);
  for (const [method, path, body] of [
    ["POST", "/api/billing/checkout", { plan: "monthly" }],
    ["POST", "/api/billing/confirm", { checkout: "op_x" }],
    ["POST", "/api/billing/portal"],
    ["POST", "/api/billing/withdraw", { subscription: "sub_x" }],
    ["PUT", "/api/billing/founder", { shown: true, name: "Ada", useInitials: false }],
  ] as const) {
    const response = await member.request(path, { method, body });
    expect([path, response.status, await response.json()]).toEqual([path, 409, { message: CHECKOUT_CLOSED }]);
    expect((await f.anonymous(path, method)).status, path).toBe(401);
  }
  // Stripe's events wait, retried, until billing opens.
  const { body, signature } = f.dev.signed(f.event("customer.updated", { id: "cus_x" }));
  expect((await f.webhook(body, signature)).status).toBe(503);
  // Leaving needs nothing from billing.
  await f.sql(`INSERT INTO dormouse_founders ("userId", name) VALUES ($1, 'Ada')`, [member.id]);
  expect((await member.request("/api/billing/founder", { method: "PUT", body: { shown: false } })).status).toBe(204);
  expect(await f.sql(`SELECT name FROM dormouse_founders`)).toEqual([]);
});

test("checkout takes a plan and a ref, never a Price, customer, quantity, or return URL, and counts from the webhook once", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const member = await f.account();
  expect(await member.summary()).toMatchObject({ plan: null, active: false, entitled: false, suspended: false });
  for (const plan of ["price_dev_monthly", "annual", "", 7, null]) {
    const refused = await member.request("/api/billing/checkout", { method: "POST", body: { plan } });
    expect([refused.status, await refused.json()], String(plan)).toEqual([400, { message: "Choose monthly, yearly, or founding." }]);
  }
  const big = JSON.stringify({ plan: "monthly", pad: "x".repeat(4096) });
  expect((await member.request("/api/billing/checkout", { method: "POST", body: big })).status).toBe(413);
  // Another origin's page never starts one.
  expect(
    (await member.request("/api/billing/checkout", { method: "POST", body: { plan: "monthly" }, headers: { origin: ORIGINS.relay } }))
      .status,
  ).toBe(403);

  // A first checkout for monthly, then founding: the open monthly one is expired first.
  const first = await member.request("/api/billing/checkout", {
    method: "POST",
    body: {
      ...consent("monthly"),
      ref: "settings-voice",
      priceId: "price_x",
      line_items: [{ price: "price_x", quantity: 3 }],
      customer: "cus_x",
      quantity: 3,
      success_url: "https://attacker.example/",
      owner: "someone-else",
    },
  });
  expect(first.status).toBe(200);
  const sessions = () => f.dev.requests.filter((r) => r.path === "/v1/checkout/sessions");
  expect(sessions()[0]!.body).toMatchObject({
    "line_items[0][price]": f.setup.monthly,
    "line_items[0][quantity]": "1",
    "metadata[pgstencil_ref]": "settings-voice",
    client_reference_id: member.id,
    success_url: expect.stringMatching(new RegExp(`^${origin}/billing\\?`)),
  });
  expect(f.dev.requests.find((r) => r.path === "/v1/customers")!.body).toMatchObject({ email: expect.stringContaining("@example.test") });

  const { session } = await f.buy(member, "founding", "settings-voice");
  expect([...f.dev.checkouts.values()][0]!.status).toBe("expired");
  expect(sessions()[1]!.body["line_items[0][price]"]).toBe(f.setup.founding[0]);
  await vi.waitFor(async () =>
    expect(await f.metrics()).toEqual([
      "checkout.completed founding:settings-voice 1",
      "checkout.started founding:settings-voice 1",
      "checkout.started monthly:settings-voice 1",
    ]),
  );
  // A redelivery is answered, and counts nothing again.
  expect((await f.send(f.delivered.find((event) => event.type === "checkout.session.completed")!)).status).toBe(200);
  expect(await f.metrics()).toContain("checkout.completed founding:settings-voice 1");

  expect(await member.summary()).toEqual({
    plan: "founding",
    price: FOUNDING_LADDER[0],
    active: true,
    until: expect.any(String),
    renews: true,
    entitled: true,
    suspended: false,
    founding: { cohort: 0, seatsLeft: FOUNDING_COHORT_SIZE - 1 },
    foundingLapsed: false,
    founder: { offered: true, name: null, picture: false, useInitials: false },
    consent: { termsVersion: TERMS_VERSION, consentedAt: expect.any(String) },
    // No billing country: offered, as an EEA or UK consumer's would be.
    withdrawal: { subscription: expect.any(String), startedAt: expect.any(String), until: expect.any(String), email: expect.any(String) },
    withdrawn: null,
  });
  // The return page confirms the operation it names, and only a well-formed one.
  for (const checkout of ["", "../x", "x".repeat(65), 7])
    expect((await member.request("/api/billing/confirm", { method: "POST", body: { checkout } })).status).toBe(404);
  const confirmed = await member.request("/api/billing/confirm", {
    method: "POST",
    body: { checkout: session.metadata!.pgstencil_operation },
  });
  expect([confirmed.status, await confirmed.json()]).toEqual([200, expect.objectContaining({ plan: "founding" })]);
  // A held subscription is managed in the portal, never bought twice.
  const portal = await member.request("/api/billing/portal", { method: "POST" });
  expect(((await portal.json()) as { url: string }).url).toBe(`${f.dev.origin}/portal/${session.customer}`);
  expect((await member.request("/api/billing/checkout", { method: "POST", body: consent("yearly") })).status).toBe(409);

  // An unknown ref counts as `other`, and none as `none`, which sends Stripe no ref.
  const other = await f.account();
  await f.buy(other, "yearly", "attacker-chosen");
  const none = await f.account(null);
  await f.buy(none, "monthly");
  const created = sessions().slice(-2).map((s) => s.body["metadata[pgstencil_ref]"]);
  expect(created).toEqual(["other", undefined]);
  // A provider-only account sends Stripe no email: Checkout asks for one.
  expect(f.dev.requests.filter((r) => r.path === "/v1/customers").at(-1)!.body).toEqual({
    "metadata[pgstencil_owner]": none.id,
  });
  // Nor does an address the account has not verified.
  const unverified = await f.account(`${randomUUID()}@example.test`, false);
  expect((await unverified.request("/api/billing/checkout", { method: "POST", body: consent("monthly") })).status).toBe(200);
  expect(f.dev.requests.filter((r) => r.path === "/v1/customers").at(-1)!.body).toEqual({
    "metadata[pgstencil_owner]": unverified.id,
  });
  await vi.waitFor(async () =>
    expect(await f.metrics()).toEqual([
      "checkout.completed founding:settings-voice 1",
      "checkout.completed monthly:none 1",
      "checkout.completed yearly:other 1",
      "checkout.started founding:settings-voice 1",
      "checkout.started monthly:none 2",
      "checkout.started monthly:settings-voice 1",
      "checkout.started yearly:other 1",
    ]),
  );
});

test("checkout starts only after agreement to the current terms and to automatic renewal, recorded with what it offered", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const member = await f.account();
  const consents = () =>
    f.sql<{
      checkoutId: string;
      termsVersion: string;
      userId: string;
      plan: string;
      priceId: string;
      shownUsd: number;
      voiceDailyCap: number;
      presentedText: string;
    }>(
      `SELECT "checkoutId", "termsVersion", "userId", plan, "priceId", "shownUsd", "voiceDailyCap", "presentedText"
      FROM dormouse_checkout_consents ORDER BY "consentedAt"`,
    );
  const { price: _price, ...unpriced } = consent("yearly");
  for (const body of [
    { plan: "yearly" },
    { plan: "yearly", terms: TERMS_VERSION, price: LIST_ANNUAL },
    { ...consent("yearly"), autoRenew: "yes" },
    { ...consent("yearly"), terms: undefined },
    unpriced,
    { ...consent("yearly"), price: "100" },
  ]) {
    const refused = await member.request("/api/billing/checkout", { method: "POST", body });
    expect([refused.status, await refused.json()], JSON.stringify(body)).toEqual([400, { message: CONSENT_REQUIRED }]);
  }
  const stale = await member.request("/api/billing/checkout", {
    method: "POST",
    body: { ...consent("yearly"), terms: "2020-01-01" },
  });
  expect([stale.status, await stale.json()]).toEqual([409, { message: TERMS_CHANGED }]);
  expect(f.dev.requests.filter((r) => r.path === "/v1/checkout/sessions")).toEqual([]);
  expect(await consents()).toEqual([]);

  // Recorded as the checkout starts; the plan's confirmation shows it only once one completes.
  expect((await member.request("/api/billing/checkout", { method: "POST", body: consent("monthly") })).status).toBe(200);
  expect(await consents()).toMatchObject([{ plan: "monthly", priceId: f.setup.monthly }]);
  expect(await member.summary()).toMatchObject({ plan: null, consent: null });
  const { session } = await f.buy(member, "yearly");
  const operation = session.metadata!.pgstencil_operation!;
  expect((await consents())[1]).toEqual({
    checkoutId: operation,
    termsVersion: TERMS_VERSION,
    userId: member.id,
    plan: "yearly",
    priceId: f.setup.yearly,
    shownUsd: LIST_ANNUAL,
    voiceDailyCap: VOICE_DAILY_CAP,
    presentedText: presentedLines("yearly", LIST_ANNUAL, TERMS_VERSION).join("\n"),
  });
  for (const fact of ["$100 a year", `up to ${VOICE_DAILY_CAP} alarms a day`, "withdraw within 14 days", `(version ${TERMS_VERSION})`])
    expect((await consents())[1]!.presentedText).toContain(fact);
  await expect(
    f.sql(`INSERT INTO dormouse_checkout_consents ("checkoutId", "termsVersion", "userId", plan, "priceId") VALUES ('x', 'x', 'x', 'x', 'x')`),
  ).rejects.toThrow(/dormouse_checkout_consents_evidence_check/);
  const [{ at }] = await f.sql<{ at: Date }>(`SELECT "consentedAt" AS at FROM dormouse_checkout_consents WHERE "checkoutId" = $1`, [
    operation,
  ]);
  const held = await member.summary();
  expect(held).toMatchObject({
    plan: "yearly",
    price: LIST_ANNUAL,
    founder: { offered: false, name: null, picture: false, useInitials: false },
    consent: { termsVersion: TERMS_VERSION },
  });
  expect(Date.parse((held.consent as { consentedAt: string }).consentedAt)).toBe(at.getTime());
  // Kept once the subscription and the account are gone: it is a billing record.
  await f.sql(`DELETE FROM "user" WHERE id = $1`, [member.id]);
  expect(await consents()).toHaveLength(2);
});

test("checkout answers no URL for a configured Price Stripe would charge differently from the published price", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const refusal = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => refusal.mockRestore());
  const member = await f.account();
  const start = (plan: string) => member.request("/api/billing/checkout", { method: "POST", body: consent(plan) });
  const consents = () => f.sql(`SELECT plan FROM dormouse_checkout_consents`);
  const open = () => [...f.dev.checkouts.values()].filter((session) => session.status === "open");
  for (const wrong of [
    { usd: LIST_MONTHLY + 5, interval: "month" },
    { usd: LIST_MONTHLY, interval: "year" },
  ] as const) {
    f.prices.set(f.setup.monthly, wrong);
    const refused = await start("monthly");
    expect([refused.status, await refused.json()]).toEqual([503, { message: CHECKOUT_UNAVAILABLE }]);
    expect(await consents()).toEqual([]);
    expect(open()).toEqual([]);
  }
  f.prices.delete(f.setup.founding[0]!);
  expect((await start("founding")).status).toBe(503);
  expect(open()).toEqual([]);
  expect(await f.metrics()).toEqual([]);

  // Set right, it sells, and Stripe is read for a Price once.
  f.prices.set(f.setup.monthly, { usd: LIST_MONTHLY, interval: "month" });
  expect((await start("monthly")).status).toBe(200);
  const reads = f.reads.prices;
  expect((await start("monthly")).status).toBe(200);
  expect(f.reads.prices).toBe(reads);
  expect(await consents()).toEqual([{ plan: "monthly" }]);
});

test("checkout refuses a price the page did not show before opening one, expiring one left open, so the consent records the one it did", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const consents = () => f.sql<{ priceId: string }>(`SELECT "priceId" FROM dormouse_checkout_consents ORDER BY "consentedAt"`);
  const start = (who: Awaited<ReturnType<typeof f.account>>, plan: string, price: number) =>
    who.request("/api/billing/checkout", { method: "POST", body: { ...consent(plan), price } });
  const statuses = () => [...f.dev.checkouts.values()].map((session) => session.status);
  const member = await f.account();
  for (const [plan, price] of [["founding", FOUNDING_LADDER[1]!], ["yearly", LIST_MONTHLY]] as const) {
    const changed = await start(member, plan, price);
    expect([changed.status, await changed.json()], plan).toEqual([409, { message: PRICE_CHANGED }]);
  }
  expect(statuses()).toEqual([]);

  // A founding checkout opens at the first step, then the cohort sells out.
  const late = await f.account();
  expect((await start(late, "founding", FOUNDING_LADDER[0]!)).status).toBe(200);
  await f.sql(
    `WITH owners AS (
      INSERT INTO pgstencil_billing.accounts (owner_id, email, created_at)
      SELECT 'filler-' || n, 'filler@example.test', now() FROM generate_series(1, $1::int) n
      RETURNING owner_id)
    INSERT INTO pgstencil_billing.subscriptions
      (id, owner_id, price_id, status, started_at, period_end, cancel_at_period_end, updated_at)
    SELECT 'sub_' || owner_id, owner_id, $2, 'active', now() - interval '40 days',
      now() + interval '325 days', false, now() FROM owners`,
    [FOUNDING_COHORT_SIZE, f.setup.founding[0]],
  );
  // A page still showing the sold-out step is refused.
  expect((await start(member, "founding", FOUNDING_LADDER[0]!)).status).toBe(409);
  // The reloaded page shows the next step, but the checkout left open would charge the first: it is expired.
  expect((await start(late, "founding", FOUNDING_LADDER[1]!)).status).toBe(409);
  expect(statuses()).toEqual(["expired"]);
  expect(await consents()).toEqual([{ priceId: f.setup.founding[0] }]);
  // Asked again, it opens at the price shown, and its consent says so.
  expect((await start(late, "founding", FOUNDING_LADDER[1]!)).status).toBe(200);
  expect(await consents()).toEqual([{ priceId: f.setup.founding[0] }, { priceId: f.setup.founding[1] }]);
  expect(f.dev.requests.filter((r) => r.path === "/v1/checkout/sessions").at(-1)!.body["line_items[0][price]"]).toBe(
    f.setup.founding[1],
  );
});

test("only a founding subscription joins the founders row, under a checked name, and leaving is always allowed", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const founders = () => f.sql<{ userId: string; name: string }>(`SELECT "userId", name FROM dormouse_founders`);
  const put = (who: Awaited<ReturnType<typeof f.account>>, body: unknown) =>
    who.request("/api/billing/founder", { method: "PUT", body });

  const yearly = await f.account();
  await f.buy(yearly, "yearly");
  const refused = await put(yearly, { shown: true, name: "YR", useInitials: false });
  expect([refused.status, await refused.json()]).toEqual([409, { message: FOUNDERS_ONLY }]);
  expect((await put(await f.account(), { shown: true, name: "NB", useInitials: false })).status).toBe(409);

  const founder = await f.account();
  const { subscription } = await f.buy(founder, "founding");
  for (const body of [
    { shown: true },
    { shown: true, name: "AL" },
    { shown: true, name: "AL", useInitials: "yes" },
    { shown: true, name: "", useInitials: false },
    { shown: true, name: " Ad", useInitials: false },
    { shown: true, name: "Ad\u0007", useInitials: false },
    { shown: true, name: "A\u200bd", useInitials: false },
    { shown: true, name: "A\u2028L", useInitials: false },
    { shown: true, name: "x".repeat(4), useInitials: false },
    { shown: true, name: "Ada Lovelace", useInitials: false },
    { shown: "yes", name: "Ada" },
    { name: "Ada" },
  ])
    expect((await put(founder, body)).status, JSON.stringify(body)).toBe(400);
  // Another origin's page never changes it.
  expect(
    (await founder.request("/api/billing/founder", { method: "PUT", body: { shown: false }, headers: { origin: ORIGINS.relay } }))
      .status,
  ).toBe(403);
  expect(await founders()).toEqual([]);
  // The table refuses what the route does, should a later writer skip the check.
  for (const name of [" Ad", "A\u200bd", "Ad\u0085", "x".repeat(4), "Ada Lovelace", ...padded("Ad")])
    await expect(
      f.sql(`INSERT INTO dormouse_founders ("userId", name) VALUES ($1, $2)`, [founder.id, name]),
      JSON.stringify(name),
    ).rejects.toThrow(/check constraint/);

  const shown = await put(founder, { shown: true, name: "🐭".repeat(3), useInitials: false });
  expect([shown.status, await shown.json()]).toEqual([
    200,
    expect.objectContaining({ founder: { offered: true, name: "🐭".repeat(3), picture: false, useInitials: false } }),
  ]);
  const [{ since }] = await f.sql<{ since: Date }>(`SELECT "shownSince" AS since FROM dormouse_founders`);
  // A rename keeps its place in the row.
  expect((await put(founder, { shown: true, name: "AL", useInitials: false })).status).toBe(200);
  expect(await f.sql(`SELECT name, "shownSince" AS since FROM dormouse_founders`)).toEqual([{ name: "AL", since }]);
  // `picture` says whether the row would draw the account's picture, by the row's own rule.
  for (const [image, picture] of [
    ["https://avatars.githubusercontent.com/u/1", true],
    ["https://example.com/ada.png", false],
    [null, false],
  ] as const) {
    await f.sql(`UPDATE "user" SET image = $2 WHERE id = $1`, [founder.id, image]);
    expect(await founder.summary(), String(image)).toMatchObject({ founder: { picture, useInitials: false } });
  }
  expect((await put(founder, { shown: false })).status).toBe(204);
  expect(await founders()).toEqual([]);
  expect((await put(founder, { shown: true, name: "Ada", useInitials: false })).status).toBe(200);

  // Lapsed, it cannot join or rename, but it can still leave.
  f.dev.transition(subscription.id, "cancel");
  await f.deliver();
  expect((await put(founder, { shown: true, name: "AA", useInitials: false })).status).toBe(409);
  expect(await founders()).toEqual([{ userId: founder.id, name: "Ada" }]);
  expect(await founder.summary()).toMatchObject({ founder: { offered: false, name: "Ada", picture: false, useInitials: false } });
  expect((await put(founder, { shown: false })).status).toBe(204);
  expect(await founders()).toEqual([]);
});

test("the webhook verifies the raw body before any write, caps it, and refuses another mode, API version, or Connect account", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const event = f.event("customer.updated", { id: "cus_x" });
  const { body, signature } = f.dev.signed(event);
  expect((await f.webhook(body)).status).toBe(400);
  const refused = await f.webhook(body.replace(event.id, "evt_forged"), signature);
  expect(refused.status).toBe(400);
  // The SDK's diagnostic can contain part of the signing secret. Only return pgstencil's fixed message.
  expect(await refused.json()).toEqual({ message: "Invalid Stripe signature." });
  expect((await f.webhook(body, "t=1,v1=00")).status).toBe(400);
  expect((await f.webhook("x".repeat(WEBHOOK_BODY_BYTES + 1), signature)).status).toBe(413);
  for (const extra of [{ livemode: true }, { api_version: "2020-08-27" }, { account: "acct_connected" }]) {
    const { body: other, signature: signed } = f.dev.signed(f.event("customer.updated", { id: "cus_x" }, extra));
    expect((await f.webhook(other, signed)).status, JSON.stringify(extra)).toBe(400);
  }
  expect(await f.sql(`SELECT id FROM pgstencil_billing.events`)).toEqual([]);
  expect((await f.webhook(body, signature)).status).toBe(200);
  expect(await f.sql(`SELECT id FROM pgstencil_billing.events`)).toEqual([{ id: event.id }]);
  // A failure before the commit answers 503, which Stripe retries, and the event stays unprocessed.
  const { body: disputed, signature: disputeSignature } = f.dev.signed(
    f.event("charge.dispute.created", { id: "du_unknown", object: "dispute", charge: "ch_for_du_unknown" }),
  );
  expect((await f.webhook(disputed, disputeSignature)).status).toBe(503);
  expect(await f.sql(`SELECT count(*)::int AS n FROM pgstencil_billing.events WHERE processed_at IS NOT NULL`)).toEqual([{ n: 1 }]);
});

test("a full refund ends the subscription it paid for at once; a partial one changes nothing", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const member = await f.account();
  const { session, subscription } = await f.buy(member, "founding");
  f.paidInvoices.set("pi_1", subscription.id);
  const charge = (refunded: boolean, paymentIntent = "pi_1") =>
    f.event("charge.refunded", {
      id: `ch_${paymentIntent}`,
      object: "charge",
      customer: session.customer,
      payment_intent: paymentIntent,
      refunded,
      amount: 5000,
      amount_refunded: refunded ? 5000 : 1000,
    });

  expect((await f.send(charge(false))).status).toBe(200);
  expect(f.cancels).toEqual([]);
  expect(await f.entitledOn(member.id)).toBe(true);

  // Past the refund window, as a yearly renewal's refund is: the subscription's end says why.
  f.time.advanceMilliseconds(31 * 24 * 60 * 60 * 1000);
  const full = charge(true);
  expect((await f.send(full)).status).toBe(200);
  expect(f.cancels).toEqual([{ subscription: subscription.id }]);
  expect(await f.ended()).toEqual([{ subscription: subscription.id, reason: END_REASONS.refund }]);
  expect(await f.entitledOn(member.id)).toBe(false);
  expect(await member.summary()).toMatchObject({ plan: null, active: false, entitled: false });
  await f.deliver();
  // A redelivery ends nothing more.
  expect((await f.send(full)).status).toBe(200);
  expect(f.cancels).toHaveLength(1);
  await vi.waitFor(async () => expect(await f.metrics()).toContain("subscription.refunded founding 1"));
  expect((await f.metrics()).filter((row) => row.startsWith("subscription.canceled"))).toEqual([]);
});

test("a lapsed founder subscribes again at list; a refund inside the window returns the seat and leaves founding open", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const DAYS_31 = 31 * 24 * 60 * 60 * 1000;
  const founding = (who: Awaited<ReturnType<typeof f.account>>) =>
    who.request("/api/billing/checkout", { method: "POST", body: consent("founding") });
  const refundEvent = (customer: unknown, paymentIntent: string, subscription: string) => {
    f.paidInvoices.set(paymentIntent, subscription);
    return f.event("charge.refunded", {
      id: `ch_${paymentIntent}`,
      object: "charge",
      customer,
      payment_intent: paymentIntent,
      refunded: true,
    });
  };

  // Refunded inside the window: the seat came back, and so may its buyer.
  const refunded = await f.account();
  const first = await f.buy(refunded, "founding");
  expect((await f.send(refundEvent(first.session.customer, "pi_inside", first.subscription.id))).status).toBe(200);
  await f.deliver();
  expect(await refunded.summary()).toMatchObject({ plan: null, founding: { cohort: 0 }, foundingLapsed: false });
  await f.buy(refunded, "founding");

  // Held: not lapsed, as the founder may yet renew.
  const lapsed = await f.account();
  const held = await f.buy(lapsed, "founding");
  expect(await lapsed.summary()).toMatchObject({ plan: "founding", foundingLapsed: false });

  // Ended past the window, by cancelling or for non-payment: list only.
  f.time.advanceMilliseconds(DAYS_31);
  f.dev.transition(held.subscription.id, "cancel");
  await f.deliver();
  expect(await lapsed.summary()).toMatchObject({ plan: null, founding: null, foundingLapsed: true });
  const sessions = f.dev.checkouts.size;
  const refused = await founding(lapsed);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toEqual({ message: PRICE_CHANGED });
  expect(f.dev.checkouts.size).toBe(sessions);
  expect(await f.sql(`SELECT count(*)::int AS n FROM dormouse_checkout_consents WHERE plan = 'founding' AND "userId" = $1`, [lapsed.id])).toEqual([{ n: 1 }]);
  await f.buy(lapsed, "yearly");
  expect(await lapsed.summary()).toMatchObject({ plan: "yearly", foundingLapsed: true, founding: null });

  // Refunded past the window, as a yearly renewal is: the seat stays taken, so founding does not reopen.
  const renewed = await f.account();
  const late = await f.buy(renewed, "founding");
  f.time.advanceMilliseconds(DAYS_31);
  expect((await f.send(refundEvent(late.session.customer, "pi_outside", late.subscription.id))).status).toBe(200);
  await f.deliver();
  expect(await renewed.summary()).toMatchObject({ plan: null, founding: null, foundingLapsed: true });

  // Another account still sees the cohort.
  expect(await (await f.account()).summary()).toMatchObject({ founding: { cohort: 0 }, foundingLapsed: false });
});

test("a whole charge refunded as a correction keeps the subscription on every delivery; the refund completing a charge decides", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const member = await f.account();
  const { session, subscription } = await f.buy(member, "monthly");
  const refundEvent = (paymentIntent: string) => {
    f.paidInvoices.set(paymentIntent, subscription.id);
    return f.event("charge.refunded", {
      id: `ch_${paymentIntent}`,
      object: "charge",
      customer: session.customer,
      payment_intent: paymentIntent,
      refunded: true,
    });
  };
  const refund = (paymentIntent: string, keep: boolean, amount?: number) =>
    f.setup.stripe.refunds.create({
      charge: `ch_${paymentIntent}`,
      ...(amount && { amount }),
      ...(keep && { metadata: { [KEEP_SUBSCRIPTION]: "true" } }),
    });
  const kept = async (event: ReturnType<typeof refundEvent>) => {
    expect((await f.send(event)).status).toBe(200);
    expect(f.cancels).toEqual([]);
    expect(await f.entitledOn(member.id)).toBe(true);
    expect(await member.summary()).toMatchObject({ plan: "monthly", active: true });
  };

  await refund("pi_whole", true);
  const whole = refundEvent("pi_whole");
  await kept(whole);
  // A redelivery reads the same refund, and keeps it too.
  await kept(whole);

  // Marked on the refund that completes the charge, after an ordinary partial one.
  await refund("pi_marked_last", false, 400);
  await refund("pi_marked_last", true);
  await kept(refundEvent("pi_marked_last"));

  // The mark on a refund that failed still keeps it: the charge is not refunded.
  f.refundStatuses.push("failed");
  await refund("pi_failed", true);
  await kept(refundEvent("pi_failed"));

  // Marked earlier only: the ordinary refund completing the charge ends it, as any full refund does.
  await refund("pi_marked_first", true, 400);
  await refund("pi_marked_first", false);
  expect((await f.send(refundEvent("pi_marked_first"))).status).toBe(200);
  expect(f.cancels).toEqual([{ subscription: subscription.id }]);
  expect(await f.ended()).toEqual([{ subscription: subscription.id, reason: END_REASONS.refund }]);
});

test("an open dispute suspends without ending, closing it in the account's favor restores it, and a lost one ends it", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const member = await f.account();
  const { session, subscription } = await f.buy(member, "yearly");
  f.paidInvoices.set("pi_du_2", subscription.id);
  const dispute = (id: string, status: string) => {
    f.disputes.set(id, { status, customer: session.customer as string, paymentIntent: `pi_${id}` });
    return f.event(status === "needs_response" ? "charge.dispute.created" : "charge.dispute.closed", {
      id,
      object: "dispute",
      charge: `ch_for_${id}`,
      status,
    });
  };

  const opened = dispute("du_1", "needs_response");
  expect((await f.send(opened)).status).toBe(200);
  expect(await f.entitledOn(member.id)).toBe(false);
  expect(await member.summary()).toMatchObject({ plan: "yearly", active: true, entitled: false, suspended: true });
  expect(f.cancels).toEqual([]);

  expect((await f.send(dispute("du_1", "won"))).status).toBe(200);
  expect(await f.entitledOn(member.id)).toBe(true);
  // A stale delivery of the opening is read against the dispute's current status.
  expect((await f.send({ ...opened, id: "evt_stale_redelivery" })).status).toBe(200);
  expect(await f.entitledOn(member.id)).toBe(true);

  expect((await f.send(dispute("du_2", "needs_response"))).status).toBe(200);
  expect(await f.entitledOn(member.id)).toBe(false);
  expect((await f.send(dispute("du_2", "lost"))).status).toBe(200);
  expect(f.cancels).toEqual([{ subscription: subscription.id }]);
  expect(await f.ended()).toEqual([{ subscription: subscription.id, reason: END_REASONS.refund }]);
  expect(await f.sql(`SELECT "disputeId" FROM dormouse_billing_disputes`)).toEqual([]);
  expect(await member.summary()).toMatchObject({ plan: null, entitled: false, suspended: false });
});

test("an end that fails after the commit is retried by the redelivery, for a full refund and a lost dispute", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const refundedMember = await f.account();
  const { session: refundedSession, subscription: refunded } = await f.buy(refundedMember, "monthly");
  f.paidInvoices.set("pi_refunded", refunded.id);
  const disputedMember = await f.account();
  const { session: disputedSession, subscription: disputed } = await f.buy(disputedMember, "yearly");
  f.paidInvoices.set("pi_du_lost", disputed.id);
  f.disputes.set("du_lost", { status: "needs_response", customer: disputedSession.customer as string, paymentIntent: "pi_du_lost" });
  const opened = f.event("charge.dispute.created", { id: "du_lost", object: "dispute", charge: "ch_for_du_lost" });
  expect((await f.send(opened)).status).toBe(200);
  f.disputes.get("du_lost")!.status = "lost";
  for (const [event, member, subscription] of [
    [
      f.event("charge.refunded", {
        id: "ch_refunded",
        object: "charge",
        customer: refundedSession.customer,
        payment_intent: "pi_refunded",
        refunded: true,
      }),
      refundedMember,
      refunded,
    ],
    [f.event("charge.dispute.closed", { id: "du_lost", object: "dispute", charge: "ch_for_du_lost" }), disputedMember, disputed],
  ] as const) {
    // The event commits, then Stripe refuses the cancellation: 503, so Stripe
    // redelivers. Until it ends, a refund leaves its account entitled, and a
    // lost dispute's suspension stands.
    f.failing.cancels = 1;
    expect((await f.send(event)).status, event.type).toBe(503);
    expect(await f.entitledOn(member.id), event.type).toBe(member === refundedMember);
    // The redelivery finds the event processed, and still ends the subscription.
    expect((await f.send(event)).status, event.type).toBe(200);
    expect(f.cancels.at(-1), event.type).toEqual({ subscription: subscription.id });
    expect(await f.entitledOn(member.id), event.type).toBe(false);
  }
  expect(await f.sql(`SELECT "disputeId" FROM dormouse_billing_disputes`)).toEqual([]);
  expect(await f.ended()).toEqual(
    [refunded.id, disputed.id].sort().map((subscription) => ({ subscription, reason: END_REASONS.refund })),
  );
});

test("the cron rereads open disputes from Stripe, so a missed close event restores once or ends", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const resync = () => resyncBilling(f.setup, f.database.url, origin, f.mail);
  const won = await f.account();
  const { session: wonSession } = await f.buy(won, "yearly");
  const lost = await f.account();
  const { session: lostSession, subscription: lostSubscription } = await f.buy(lost, "yearly");
  f.paidInvoices.set("pi_du_lost", lostSubscription.id);
  const open = (id: string, customer: string) => {
    f.disputes.set(id, { status: "needs_response", customer, paymentIntent: `pi_${id}` });
    return f.send(f.event("charge.dispute.created", { id, object: "dispute", charge: `ch_for_${id}` }));
  };
  expect((await open("du_won", wonSession.customer as string)).status).toBe(200);
  expect((await open("du_lost", lostSession.customer as string)).status).toBe(200);
  expect([await f.entitledOn(won.id), await f.entitledOn(lost.id)]).toEqual([false, false]);
  const restored = () => f.email.all().filter((mail) => mail.subject === "Your Dormouse Hosted access is restored");

  // Still open: the cron changes nothing.
  await resync();
  expect([await f.entitledOn(won.id), restored(), f.cancels]).toEqual([false, [], []]);

  // Both close in Stripe, and neither close event arrives.
  f.disputes.get("du_won")!.status = "won";
  f.disputes.get("du_lost")!.status = "lost";
  await resync();
  expect(await f.entitledOn(won.id)).toBe(true);
  expect(restored().map((mail) => mail.to[0])).toEqual([f.dev.customers.get(wonSession.customer as string)!.email]);
  expect(f.cancels).toEqual([{ subscription: lostSubscription.id }]);
  expect(await f.ended()).toEqual([{ subscription: lostSubscription.id, reason: END_REASONS.refund }]);
  expect(await f.sql(`SELECT "disputeId" FROM dormouse_billing_disputes`)).toEqual([]);
  await resync();
  expect([restored().length, f.cancels.length]).toEqual([1, 1]);
});

test("a dispute on a closed account still records, and a lost one still runs its end", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const member = await f.account();
  const { session, subscription } = await f.buy(member, "yearly");
  f.paidInvoices.set("pi_du_closed", subscription.id);
  expect((await member.request("/api/account/close", { method: "POST", body: { close: true } })).status).toBe(204);
  await f.deliver();
  const dispute = (status: string, id = "du_closed") => {
    f.disputes.set(id, { status, customer: session.customer as string, paymentIntent: "pi_du_closed" });
    return f.send(f.event("charge.dispute.updated", { id, object: "dispute", charge: "ch_for_du_closed", status }));
  };
  expect((await dispute("needs_response")).status).toBe(200);
  expect(await f.sql(`SELECT "userId" FROM dormouse_billing_disputes`)).toEqual([{ userId: member.id }]);
  // Nothing is paused for a closed account, so no mail says so.
  expect(f.email.all().some((mail) => mail.subject.includes("payment dispute"))).toBe(false);
  expect((await dispute("lost")).status).toBe(200);
  expect(await f.sql(`SELECT "userId" FROM dormouse_billing_disputes`)).toEqual([]);
  // Closing already ended the subscription; the lost dispute ends nothing more.
  expect(f.cancels).toEqual([{ subscription: subscription.id }]);
  expect(await f.ended()).toEqual([{ subscription: subscription.id, reason: END_REASONS.closure }]);
  // Nor is anything restored.
  expect((await dispute("needs_response", "du_closed_won")).status).toBe(200);
  expect((await dispute("won", "du_closed_won")).status).toBe(200);
  expect(f.email.all().some((mail) => mail.subject.includes("access is restored"))).toBe(false);
});

test("a purchase ending otherwise counts as canceled, and one ending within the refund window as refunded", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const kept = await f.account();
  const { subscription: long } = await f.buy(kept, "monthly");
  const quick = await f.account();
  const { subscription: short } = await f.buy(quick, "yearly");
  f.dev.transition(short.id, "cancel");
  await f.deliver();
  f.time.advanceMilliseconds(31 * 24 * 60 * 60 * 1000);
  f.dev.transition(long.id, "cancel");
  await f.deliver();
  const ends = (await f.metrics()).filter((row) => row.startsWith("subscription."));
  expect(ends).toEqual(["subscription.canceled monthly 1", "subscription.refunded yearly 1"]);
});

test("a full refund of a charge for an earlier subscription, or one naming none, ends nothing and is logged", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => warn.mockRestore());
  const member = await f.account();
  const { session, subscription: earlier } = await f.buy(member, "monthly");
  f.dev.transition(earlier.id, "cancel");
  await f.deliver();
  const { subscription: current } = await f.buy(member, "yearly");
  f.paidInvoices.set("pi_earlier", earlier.id);
  f.paidInvoices.set("pi_current", current.id);
  const refund = (paymentIntent: string | null) =>
    f.event("charge.refunded", {
      id: `ch_${paymentIntent}`,
      object: "charge",
      customer: session.customer,
      payment_intent: paymentIntent,
      refunded: true,
    });
  for (const paymentIntent of ["pi_earlier", "pi_unknown", null]) {
    expect((await f.send(refund(paymentIntent))).status, String(paymentIntent)).toBe(200);
    expect(f.cancels, String(paymentIntent)).toEqual([]);
  }
  expect(warn).toHaveBeenCalledTimes(3);
  expect(await f.entitledOn(member.id)).toBe(true);
  // The current subscription's own charge still ends it.
  expect((await f.send(refund("pi_current"))).status).toBe(200);
  expect(f.cancels).toEqual([{ subscription: current.id }]);
  expect(await f.ended()).toEqual([{ subscription: current.id, reason: END_REASONS.refund }]);
});

test("a count that fails rolls back alone and is logged: the webhook still commits and answers 200", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  await f.sql(`CREATE FUNCTION refuse_metric() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'metric refused'; END $$`);
  await f.sql(`CREATE TRIGGER refuse_metric BEFORE INSERT ON dormouse_metrics_daily
    FOR EACH ROW WHEN (NEW.event = 'checkout.completed') EXECUTE FUNCTION refuse_metric()`);
  const member = await f.account();
  await f.buy(member, "monthly");
  expect(await f.entitledOn(member.id)).toBe(true);
  expect(await f.sql(`SELECT count(*)::int AS n FROM pgstencil_billing.events WHERE processed_at IS NULL`)).toEqual([{ n: 0 }]);
  expect(error).toHaveBeenCalledWith(expect.stringContaining("Metric checkout.completed not recorded"));
  expect((await f.metrics()).filter((row) => row.startsWith("checkout.completed"))).toEqual([]);
});

test("an EEA or UK consumer withdraws online: recorded, acknowledged by email, refunded in full, and ended at once", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const member = await f.account();
  const { session, subscription } = await f.buy(member, "yearly");
  f.countries.set(session.customer as string, "DE");
  // Two payments for the contract, one already refunded by hand.
  f.paidInvoices.set("pi_w0", subscription.id);
  f.refunds.push({ paymentIntent: "pi_w0", withdrawal: null });
  f.paidInvoices.set("pi_w1", subscription.id);
  const billingEmail = f.dev.customers.get(session.customer as string)!.email;

  const offered = await member.summary();
  expect(offered.withdrawal).toEqual({
    subscription: subscription.id,
    startedAt: expect.any(String),
    until: expect.any(String),
    email: billingEmail,
  });
  const { startedAt, until } = offered.withdrawal as { startedAt: string; until: string };
  expect(Date.parse(until) - Date.parse(startedAt)).toBe(WITHDRAWAL_OPEN_DAYS * 24 * 60 * 60 * 1000);

  const withdraw = (subscription: unknown) =>
    member.request("/api/billing/withdraw", { method: "POST", body: { subscription } });
  for (const malformed of ["", "cus_x", 7, null]) expect((await withdraw(malformed)).status, String(malformed)).toBe(400);
  const other = await withdraw("sub_someone_else");
  expect([other.status, await other.json()]).toEqual([409, { message: WITHDRAWAL_CLOSED }]);
  expect(await f.sql(`SELECT id FROM dormouse_withdrawals`)).toEqual([]);

  // Stripe's customer is read once: for the offer, and then its acknowledgement.
  const reads = f.reads.customers;
  const answered = await withdraw(subscription.id);
  expect(answered.status).toBe(200);
  expect(f.reads.customers - reads).toBe(1);
  const [row] = await f.sql<{ id: string; userId: string; plan: string; country: string; submittedAt: Date }>(
    `SELECT id, "userId", plan, country, "submittedAt" FROM dormouse_withdrawals WHERE "subscriptionId" = $1`,
    [subscription.id],
  );
  expect(row).toMatchObject({ userId: member.id, plan: "yearly", country: "DE" });
  expect(await answered.json()).toMatchObject({
    plan: null,
    withdrawal: null,
    withdrawn: { reference: row!.id, subscription: subscription.id, plan: "yearly", acknowledged: true, settled: true },
  });
  expect(f.cancels).toEqual([{ subscription: subscription.id }]);
  expect(await f.ended()).toEqual([{ subscription: subscription.id, reason: END_REASONS.withdrawal }]);
  expect(f.refunds).toEqual([
    { paymentIntent: "pi_w0", withdrawal: null },
    { paymentIntent: "pi_w1", withdrawal: row!.id },
  ]);
  expect(await f.entitledOn(member.id)).toBe(false);
  const [mail] = f.email.all();
  expect(mail!.to).toEqual([billingEmail]);
  for (const fact of [WITHDRAWAL_STATEMENT, row!.id, String(row!.submittedAt.getUTCFullYear())]) expect(mail!.text).toContain(fact);

  // A second submission acknowledges the first again, and repeats nothing.
  await f.deliver();
  expect((await withdraw(subscription.id)).status).toBe(200);
  expect([f.cancels.length, f.refunds.length, f.email.all().length]).toEqual([1, 2, 1]);
  // A plan bought after it is not withdrawn: the acknowledgement gives way to it.
  await f.buy(member, "monthly");
  expect(await member.summary()).toMatchObject({ plan: "monthly", withdrawn: null });
  // A billing record: it outlives the account.
  await f.sql(`DELETE FROM "user" WHERE id = $1`, [member.id]);
  expect(await f.sql(`SELECT id FROM dormouse_withdrawals`)).toEqual([{ id: row!.id }]);
});

test("the online withdrawal is offered within its window, to an EEA, UK, or unknown billing country, and only once", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const abroad = await f.account();
  const { session: abroadSession, subscription: abroadSubscription } = await f.buy(abroad, "monthly");
  f.countries.set(abroadSession.customer as string, "US");
  // Past what the page reuses of the contact the purchase's confirmation read.
  f.time.advanceMilliseconds(11 * 60 * 1000);
  expect(await abroad.summary()).toMatchObject({ plan: "monthly", withdrawal: null });
  const refused = await abroad.request("/api/billing/withdraw", { method: "POST", body: { subscription: abroadSubscription.id } });
  expect([refused.status, await refused.json()]).toEqual([409, { message: WITHDRAWAL_CLOSED }]);

  const unknown = await f.account();
  const { session, subscription } = await f.buy(unknown, "monthly");
  expect(await unknown.summary()).toMatchObject({ withdrawal: { subscription: subscription.id } });
  // The page reuses Stripe's answer for a while; a withdrawal reads it afresh.
  const reads = f.reads.customers;
  f.countries.set(session.customer as string, "US");
  expect(await unknown.summary()).toMatchObject({ withdrawal: { subscription: subscription.id } });
  expect(f.reads.customers).toBe(reads);
  expect((await unknown.request("/api/billing/withdraw", { method: "POST", body: { subscription: subscription.id } })).status).toBe(409);
  f.countries.delete(session.customer as string);
  // Past the window, it is closed, and the summary stops offering it.
  await f.sql(
    `UPDATE pgstencil_billing.subscriptions SET started_at = now() - ($2::int * interval '1 day') - interval '1 minute' WHERE id = $1`,
    [subscription.id, WITHDRAWAL_OPEN_DAYS],
  );
  expect(await unknown.summary()).toMatchObject({ plan: "monthly", withdrawal: null });
  expect((await unknown.request("/api/billing/withdraw", { method: "POST", body: { subscription: subscription.id } })).status).toBe(409);
  expect(await f.sql(`SELECT id FROM dormouse_withdrawals`)).toEqual([]);
});

test("a withdrawal whose acknowledgement, cancellation, or refund fails still stands, and the cron finishes it", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  const member = await f.account();
  const { subscription } = await f.buy(member, "founding");
  f.paidInvoices.set("pi_w2", subscription.id);
  f.mailing.failures = 1;
  f.failing.cancels = 1;
  const answered = await member.request("/api/billing/withdraw", { method: "POST", body: { subscription: subscription.id } });
  expect(answered.status).toBe(200);
  // Still held, but never offered again: the withdrawal stands.
  expect(await answered.json()).toMatchObject({
    plan: "founding",
    withdrawal: null,
    withdrawn: { subscription: subscription.id, acknowledged: false, settled: false },
  });
  expect([f.email.all().length, f.cancels.length, f.refunds.length]).toEqual([0, 0, 0]);

  // The failed send's lease runs out before the cron's next pass.
  f.time.advanceMilliseconds(6 * 60 * 1000);
  f.failing.refunds = 1;
  await expect(resyncBilling(f.setup, f.database.url, origin, f.mail)).rejects.toThrow(AggregateError);
  expect(await member.summary()).toMatchObject({ plan: null, withdrawn: { acknowledged: true, settled: false } });
  expect([f.email.all().length, f.cancels.length, f.refunds.length]).toEqual([1, 1, 0]);
  await resyncBilling(f.setup, f.database.url, origin, f.mail);
  expect(await member.summary()).toMatchObject({ withdrawn: { acknowledged: true, settled: true } });
  expect([f.email.all().length, f.cancels.length, f.refunds.length]).toEqual([1, 1, 1]);
  // Finished, the next run does nothing.
  await resyncBilling(f.setup, f.database.url, origin, f.mail);
  expect([f.email.all().length, f.cancels.length, f.refunds.length]).toEqual([1, 1, 1]);
});

test("a payment Stripe holds by its charge is refunded by it; one paid outside Stripe keeps the settlement failing until settled by hand", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  const member = await f.account();
  const { subscription } = await f.buy(member, "yearly");
  f.paidInvoices.set("pi_w_intent", subscription.id);
  f.paidInvoices.set("pi_w_charge", subscription.id);
  f.paidBy.set("pi_w_charge", "charge");
  f.paidInvoices.set("pi_w_record", subscription.id);
  f.paidBy.set("pi_w_record", "payment_record");
  f.paidInvoices.set("pi_w_oob", subscription.id);
  f.paidBy.set("pi_w_oob", "out_of_band");
  const answered = await member.request("/api/billing/withdraw", { method: "POST", body: { subscription: subscription.id } });
  expect(await answered.json()).toMatchObject({ withdrawn: { subscription: subscription.id, settled: false } });
  const [{ id }] = (await f.sql(`SELECT id FROM dormouse_withdrawals`)) as [{ id: string }];
  // Everything Stripe can refund is refunded at once.
  expect(f.refunds).toEqual([
    { paymentIntent: "pi_w_intent", withdrawal: id },
    { charge: "ch_pi_w_charge", withdrawal: id },
  ]);
  expect(error).toHaveBeenCalledWith(expect.stringContaining(id), expect.objectContaining({ message: expect.stringContaining("in_pi_w_oob") }));
  expect(String(error.mock.calls.at(-1)![1])).toContain("in_pi_w_record");

  // A closure's refund paid outside Stripe stays unsettled too.
  const closing = await f.account();
  const { subscription: monthly } = await f.buy(closing, "monthly");
  f.paidInvoices.set("pi_c_oob", monthly.id);
  f.paidBy.set("pi_c_oob", "out_of_band");
  expect((await closing.request("/api/account/close", { method: "POST", body: { close: true } })).status).toBe(204);
  const settled = async () => [
    ((await member.summary()).withdrawn as { settled: boolean }).settled,
    ...(await f.sql<{ settled: boolean }>(
      `SELECT "settledAt" IS NOT NULL AS settled FROM dormouse_account_closures WHERE "userId" = $1`,
      [closing.id],
    )).map((row) => row.settled),
  ];
  expect(await settled()).toEqual([false, false]);

  // Each cron pass fails on them, within the retry window and past it,
  // refunding nothing twice and never stamping them settled.
  for (const days of [1, 31]) {
    f.time.advanceMilliseconds(days * DAY_MS);
    const failure = await resyncBilling(f.setup, f.database.url, origin, f.mail).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(AggregateError);
    // The closure's error names the subscription, which hosted/README.md's statement takes.
    expect((failure as AggregateError).errors.map(String).join("\n")).toContain(`Closure ${monthly.id}: paid outside Stripe`);
    expect(f.refunds).toHaveLength(2);
    expect(await settled()).toEqual([false, false]);
  }
  // The operator refunds them by hand and clears them, as hosted/README.md says;
  // the cron then passes and stamps the closure settled itself.
  await f.sql(`UPDATE dormouse_withdrawals SET "settledAt" = now() WHERE id = $1`, [id]);
  await f.sql(
    `UPDATE dormouse_account_closures SET "canceledSubscriptions" = array_remove("canceledSubscriptions", $1)
    WHERE $1 = ANY ("canceledSubscriptions") AND "settledAt" IS NULL`,
    [monthly.id],
  );
  await resyncBilling(f.setup, f.database.url, origin, f.mail);
  expect(await settled()).toEqual([true, true]);
});

/** A withdrawal and a closure, each refunding one payment; reads whether each is settled, and runs the cron, answering its failure. */
async function withdrawalAndClosure(f: Awaited<ReturnType<typeof fixture>>) {
  const withdrawing = await f.account();
  const { subscription: withdrawn } = await f.buy(withdrawing, "yearly");
  f.paidInvoices.set("pi_w_refund", withdrawn.id);
  const closing = await f.account();
  const { subscription: closed } = await f.buy(closing, "monthly");
  f.paidInvoices.set("pi_c_refund", closed.id);
  expect((await withdrawing.request("/api/billing/withdraw", { method: "POST", body: { subscription: withdrawn.id } })).status).toBe(200);
  expect((await closing.request("/api/account/close", { method: "POST", body: { close: true } })).status).toBe(204);
  const settled = async () => [
    ((await withdrawing.summary()).withdrawn as { settled: boolean }).settled,
    (await f.sql<{ settled: boolean }>(`SELECT "settledAt" IS NOT NULL AS settled FROM dormouse_account_closures WHERE "userId" = $1`, [
      closing.id,
    ]))[0]!.settled,
  ];
  const resync = () =>
    resyncBilling(f.setup, f.database.url, origin, f.mail).then(
      () => "",
      (failure: unknown) => (failure as AggregateError).errors.map(String).join("\n"),
    );
  return { settled, resync, closed };
}

test("a refund still pending leaves its withdrawal or closure unsettled, and the cron settles it once Stripe says it succeeded", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  f.refundStatuses.push("pending", "pending");
  const { settled, resync, closed } = await withdrawalAndClosure(f);
  expect(f.refunds.map((refund) => refund.status)).toEqual(["pending", "pending"]);
  expect(await settled()).toEqual([false, false]);

  // Days on, past Stripe's replay of a key, still in flight: the cron fails on both, refunding nothing again.
  f.time.advanceMilliseconds(2 * DAY_MS);
  const failure = await resync();
  expect(failure).toContain("refund not yet succeeded, retried by the cron: invoice in_pi_w_refund (pi_w_refund)");
  expect(failure).toContain(`Closure ${closed.id}: refund not yet succeeded`);
  expect([f.refunds.length, ...(await settled())]).toEqual([2, false, false]);

  for (const refund of f.refunds) refund.status = "succeeded";
  expect(await resync()).toBe("");
  expect([f.refunds.length, ...(await settled())]).toEqual([2, true, true]);
});

test("a refund that fails or is canceled is made again under a new idempotency key, and settles once that one succeeds", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  f.refundStatuses.push("pending", "pending");
  const { settled, resync } = await withdrawalAndClosure(f);
  expect(await settled()).toEqual([false, false]);
  // Stripe fails one and cancels the other; it would answer either's key with the refund it made for it.
  f.refunds[0]!.status = "failed";
  f.refunds[1]!.status = "canceled";
  expect(await resync()).toBe("");
  expect(f.refunds.map(({ paymentIntent, status }) => [paymentIntent, status])).toEqual([
    ["pi_w_refund", "failed"],
    ["pi_c_refund", "canceled"],
    ["pi_w_refund", undefined],
    ["pi_c_refund", undefined],
  ]);
  expect(await settled()).toEqual([true, true]);
});

test("a refund awaiting the customer's action in Stripe leaves its withdrawal or closure to them or the operator, and settles once it succeeds", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  f.refundStatuses.push("requires_action", "requires_action");
  const { settled, resync, closed } = await withdrawalAndClosure(f);
  expect(await settled()).toEqual([false, false]);
  f.time.advanceMilliseconds(2 * DAY_MS);
  const failure = await resync();
  expect(failure).toContain("refund awaits the customer's action in Stripe: invoice in_pi_w_refund (pi_w_refund)");
  expect(failure).toContain(`Closure ${closed.id}: refund awaits the customer's action in Stripe`);
  expect([f.refunds.length, ...(await settled())]).toEqual([2, false, false]);
  // The customer acts, and Stripe completes both.
  for (const refund of f.refunds) refund.status = "succeeded";
  expect(await resync()).toBe("");
  expect([f.refunds.length, ...(await settled())]).toEqual([2, true, true]);
});

test("refunds made by hand count only once succeeded, and only what they leave is refunded", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  const member = await f.account();
  const { subscription } = await f.buy(member, "yearly");
  for (const intent of ["pi_whole", "pi_part", "pi_failed", "pi_pending"]) f.paidInvoices.set(intent, subscription.id);
  f.refunds.push(
    { paymentIntent: "pi_whole", withdrawal: null },
    { paymentIntent: "pi_part", withdrawal: null, amount: 400 },
    { paymentIntent: "pi_failed", withdrawal: null, status: "failed" },
    { paymentIntent: "pi_pending", withdrawal: null, status: "pending" },
  );
  const answered = await member.request("/api/billing/withdraw", { method: "POST", body: { subscription: subscription.id } });
  expect(await answered.json()).toMatchObject({ withdrawn: { settled: false } });
  const [{ id }] = (await f.sql(`SELECT id FROM dormouse_withdrawals`)) as [{ id: string }];
  expect(f.refunds.slice(4)).toEqual([
    { paymentIntent: "pi_part", withdrawal: id, amount: 600 },
    { paymentIntent: "pi_failed", withdrawal: id },
  ]);
  f.refunds[3]!.status = "succeeded";
  await resyncBilling(f.setup, f.database.url, origin, f.mail);
  expect(f.refunds).toHaveLength(6);
  expect(await member.summary()).toMatchObject({ withdrawn: { settled: true } });
});

test("the cron retries unsettled withdrawals and closures however old, the least recently tried first", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  const resync = () => resyncBilling(f.setup, f.database.url, origin, f.mail).then(() => null, (failure: unknown) => failure);
  const ago = (days: number) => new Date(f.time.now().getTime() - days * DAY_MS);
  // A withdrawal and a closure, each with a refund that failed.
  const withdrawing = await f.account();
  const { subscription: withdrawn } = await f.buy(withdrawing, "founding");
  f.paidInvoices.set("pi_w_late", withdrawn.id);
  f.failing.refunds = 1;
  expect((await withdrawing.request("/api/billing/withdraw", { method: "POST", body: { subscription: withdrawn.id } })).status).toBe(200);
  const closing = await f.account();
  const { subscription: closed } = await f.buy(closing, "monthly");
  f.paidInvoices.set("pi_c_late", closed.id);
  f.failing.refunds = 1;
  expect((await closing.request("/api/account/close", { method: "POST", body: { close: true } })).status).toBe(204);
  expect(f.refunds).toEqual([]);

  // Months on, behind a full batch of each (RETRY_BATCH) that keeps failing, older still.
  f.time.advanceMilliseconds(90 * DAY_MS);
  await f.sql(
    `INSERT INTO dormouse_withdrawals (id, "userId", "subscriptionId", plan, "priceId", "contractStartedAt", "submittedAt")
    SELECT 'failing-' || n, 'nobody-' || n, 'sub_failing_' || n, 'monthly', 'price_x', $1, $1 FROM generate_series(1, 20) n`,
    [ago(200)],
  );
  await f.sql(
    `INSERT INTO dormouse_account_closures ("userId", "canceledSubscriptions", "closedAt")
    SELECT 'nobody-' || n, ARRAY['sub_failing_' || n], $1 FROM generate_series(1, 20) n`,
    [ago(200)],
  );
  expect(await resync()).toBeInstanceOf(AggregateError);
  expect(f.refunds).toEqual([]);
  f.time.advanceMilliseconds(10 * 60 * 1000);
  expect(await resync()).toBeInstanceOf(AggregateError);
  expect(f.refunds).toEqual([
    { paymentIntent: "pi_w_late", withdrawal: expect.any(String) },
    { paymentIntent: "pi_c_late", withdrawal: null, closure: closed.id },
  ]);
  expect(await withdrawing.summary()).toMatchObject({ withdrawn: { settled: true } });
  expect(
    await f.sql(`SELECT "settledAt" IS NOT NULL AS settled FROM dormouse_account_closures WHERE "userId" = $1`, [closing.id]),
  ).toEqual([{ settled: true }]);
});

test("closing an account needs a recent login, cancels its subscription in Stripe first, and keeps the billing records", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const member = await f.account();
  const { subscription } = await f.buy(member, "monthly");
  await f.sql(`INSERT INTO dormouse_relay_burrows ("burrowId", "userId", "tokenHash") VALUES ($1, $2, $3)`, [
    "b".repeat(22),
    member.id,
    "h".repeat(64),
  ]);
  await f.sql(
    `WITH passkey AS (
      INSERT INTO dormouse_relay_passkeys ("credentialId", "userId", "publicKey", label) VALUES ('cred', $1, 'k', 'Phone')
    )
    INSERT INTO dormouse_relay_sessions ("tokenHash", "userId", "credentialId", "expiresAt")
    VALUES ($2, $1, 'cred', now() + interval '1 hour')`,
    [member.id, "s".repeat(64)],
  );
  const close = (body: unknown) => member.request("/api/account/close", { method: "POST", body });

  f.logins.set(member.id, new Date(Date.now() - 60 * 60 * 1000).toISOString());
  const stale = await close({ close: true });
  expect([stale.status, await stale.json()]).toEqual([403, { message: CLOSE_RECENT_LOGIN }]);
  f.logins.delete(member.id);
  for (const body of [{}, { close: "yes" }]) expect((await close(body)).status, JSON.stringify(body)).toBe(400);
  expect(
    (await member.request("/api/account/close", { method: "POST", body: { close: true }, headers: { origin: ORIGINS.relay } })).status,
  ).toBe(403);
  expect(f.cancels).toEqual([]);

  expect((await close({ close: true })).status).toBe(204);
  expect(f.cancels).toEqual([{ subscription: subscription.id }]);
  expect(await f.ended()).toEqual([{ subscription: subscription.id, reason: END_REASONS.closure }]);
  expect(await f.sql(`SELECT status FROM pgstencil_billing.subscriptions WHERE id = $1`, [subscription.id])).toEqual([
    { status: "canceled" },
  ]);
  expect(await f.sql(`SELECT id FROM "user" WHERE id = $1`, [member.id])).toEqual([]);
  expect(await f.sql(`SELECT "userId", "canceledSubscriptions" FROM dormouse_account_closures`)).toEqual([
    { userId: member.id, canceledSubscriptions: [subscription.id] },
  ]);
  expect(await f.sql(`SELECT "userId" FROM dormouse_checkout_consents`)).toEqual([{ userId: member.id }]);
  expect(f.closedBurrows).toEqual(["b".repeat(22)]);
  expect(f.closedSessions).toEqual(["s".repeat(64)]);

  // An account billing never knew closes with nothing to cancel.
  const plain = await f.account();
  expect((await plain.request("/api/account/close", { method: "POST", body: { close: true } })).status).toBe(204);
  expect(f.cancels).toHaveLength(1);
  // A checkout left open is expired first, so it can never start a subscription for no one.
  const pending = await f.account();
  expect((await pending.request("/api/billing/checkout", { method: "POST", body: consent("monthly") })).status).toBe(200);
  expect((await pending.request("/api/account/close", { method: "POST", body: { close: true } })).status).toBe(204);
  expect([...f.dev.checkouts.values()].at(-1)!.status).toBe("expired");
});

test("closing within the 30-day guarantee refunds that payment in full, once, and the cron finishes a refund that failed", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  const close = (who: Awaited<ReturnType<typeof f.account>>) =>
    who.request("/api/account/close", { method: "POST", body: { close: true } });
  const settled = (userId: string) =>
    f.sql<{ settled: boolean }>(`SELECT "settledAt" IS NOT NULL AS settled FROM dormouse_account_closures WHERE "userId" = $1`, [
      userId,
    ]).then((rows) => rows[0]?.settled);
  const ago = (days: number) => new Date(f.time.now().getTime() - days * DAY_MS);

  // Nothing canceled, nothing to refund: settled at once.
  const plain = await f.account();
  expect((await close(plain)).status).toBe(204);
  expect(await settled(plain.id)).toBe(true);

  // A founding first payment: refunded, its seat returning to the cohort.
  const founder = await f.account();
  const { subscription: founding } = await f.buy(founder, "founding");
  f.paidInvoices.set("pi_founding", founding.id);
  expect((await close(founder)).status).toBe(204);
  expect(f.refunds).toEqual([{ paymentIntent: "pi_founding", withdrawal: null, closure: founding.id }]);
  expect(await settled(founder.id)).toBe(true);
  await f.deliver();
  await vi.waitFor(async () => expect(await f.metrics()).toContain("subscription.refunded founding 1"));

  // A failed refund stands recorded, and the cron finishes it once.
  const member = await f.account();
  const { subscription: monthly } = await f.buy(member, "monthly");
  f.paidInvoices.set("pi_monthly", monthly.id);
  f.failing.refunds = 1;
  expect((await close(member)).status).toBe(204);
  expect([f.refunds.length, await settled(member.id)]).toEqual([1, false]);
  await resyncBilling(f.setup, f.database.url, origin, f.mail);
  expect(f.refunds.at(-1)).toEqual({ paymentIntent: "pi_monthly", withdrawal: null, closure: monthly.id });
  expect(await settled(member.id)).toBe(true);
  await resyncBilling(f.setup, f.database.url, origin, f.mail);
  expect(f.refunds).toHaveLength(2);

  // Past 30 days: a yearly renewal paid 10 days ago is refunded, its first
  // payment and a monthly renewal never are.
  const yearlyMember = await f.account();
  const { subscription: yearly } = await f.buy(yearlyMember, "yearly");
  const monthlyMember = await f.account();
  const { subscription: lateMonthly } = await f.buy(monthlyMember, "monthly");
  f.time.advanceMilliseconds(400 * DAY_MS);
  f.paidInvoices.set("pi_yearly_first", yearly.id);
  f.paidInvoices.set("pi_yearly_renewal", yearly.id);
  f.invoiceFacts.set("pi_yearly_renewal", { reason: "subscription_cycle", paidAt: ago(10) });
  f.paidInvoices.set("pi_monthly_first", lateMonthly.id);
  f.paidInvoices.set("pi_monthly_renewal", lateMonthly.id);
  f.invoiceFacts.set("pi_monthly_renewal", { reason: "subscription_cycle", paidAt: ago(10) });
  expect((await close(yearlyMember)).status).toBe(204);
  expect((await close(monthlyMember)).status).toBe(204);
  expect(f.refunds.slice(2)).toEqual([{ paymentIntent: "pi_yearly_renewal", withdrawal: null, closure: yearly.id }]);
  expect([await settled(yearlyMember.id), await settled(monthlyMember.id)]).toEqual([true, true]);
});

/** A fixture for closures cut off mid-way, with the probes their tests share. */
const interrupted = async (onTestFinished: (fn: () => void | Promise<void>) => void) => {
  const f = await fixture();
  onTestFinished(f.close);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  const close = (who: Awaited<ReturnType<typeof f.account>>) =>
    who.request("/api/account/close", { method: "POST", body: { close: true } });
  const closure = (userId: string) =>
    f.sql<{ canceled: string[]; settled: boolean }>(
      `SELECT "canceledSubscriptions" AS canceled, "settledAt" IS NOT NULL AS settled FROM dormouse_account_closures WHERE "userId" = $1`,
      [userId],
    );
  const present = async (userId: string) => (await f.sql(`SELECT id FROM "user" WHERE id = $1`, [userId])).length === 1;
  /** Every Stripe list of subscriptions after a cancel fails, retries included, as in an outage. */
  const failListsAfterCancel = () => {
    let canceled = false;
    f.before.request = async (method, path) => {
      if (method === "DELETE") canceled = true;
      else if (canceled && path === "/v1/subscriptions") f.dev.failNext(path);
    };
  };
  /** A member holding a founding subscription whose first payment is `intent`. */
  const founder = async (intent: string) => {
    const who = await f.account();
    const { subscription } = await f.buy(who, "founding");
    f.paidInvoices.set(intent, subscription.id);
    return { who, subscription };
  };
  return { f, close, closure, present, failListsAfterCancel, founder };
};

test("a closure whose Stripe list fails after the cancel keeps the account and refunds on the retry", async ({ onTestFinished }) => {
  const { f, close, closure, present, failListsAfterCancel, founder } = await interrupted(onTestFinished);
  const listed = await founder("pi_listed");
  failListsAfterCancel();
  expect((await close(listed.who)).status).toBe(503);
  f.before.request = null;
  expect([await present(listed.who.id), f.refunds]).toEqual([true, []]);
  expect((await close(listed.who)).status).toBe(204);
  expect(f.refunds).toEqual([{ paymentIntent: "pi_listed", withdrawal: null, closure: listed.subscription.id }]);
  expect(await closure(listed.who.id)).toEqual([{ canceled: [listed.subscription.id], settled: true }]);
});

test("a closure whose own write fails after the cancel refunds on the retry", async ({ onTestFinished }) => {
  const { f, close, closure, present, founder } = await interrupted(onTestFinished);
  const written = await founder("pi_written");
  await f.sql(`CREATE SEQUENCE closure_write_failures`);
  await f.sql(`CREATE FUNCTION fail_closure_write() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF nextval('closure_write_failures') = 1 THEN RAISE EXCEPTION 'closure write failed'; END IF; RETURN NEW; END $$`);
  await f.sql(`CREATE TRIGGER fail_closure_write BEFORE INSERT ON dormouse_account_closures FOR EACH ROW EXECUTE FUNCTION fail_closure_write()`);
  expect((await close(written.who)).status).toBe(503);
  expect([await present(written.who.id), f.refunds]).toEqual([true, []]);
  expect((await close(written.who)).status).toBe(204);
  expect(f.refunds).toEqual([{ paymentIntent: "pi_written", withdrawal: null, closure: written.subscription.id }]);
  expect(await closure(written.who.id)).toEqual([{ canceled: [written.subscription.id], settled: true }]);
});

test("a closure cut off after Stripe's cancel, before Hosted records it, refunds on the retry", async ({ onTestFinished }) => {
  const { f, close, closure, present, founder } = await interrupted(onTestFinished);
  const cut = await founder("pi_cut");
  f.failing.lostCancels = true;
  expect((await close(cut.who)).status).toBe(503);
  f.failing.lostCancels = false;
  expect([await present(cut.who.id), f.refunds]).toEqual([true, []]);
  // Retried days later, it still ended during the attempt that named it.
  f.time.advanceMilliseconds(10 * DAY_MS);
  expect((await close(cut.who)).status).toBe(204);
  expect(f.refunds).toEqual([{ paymentIntent: "pi_cut", withdrawal: null, closure: cut.subscription.id }]);
  expect(await closure(cut.who.id)).toEqual([{ canceled: [cut.subscription.id], settled: true }]);
});

test("a close that runs whole while another waits to record its cancel keeps that subscription, refunded once", async ({
  onTestFinished,
}) => {
  const { f, close, closure, founder } = await interrupted(onTestFinished);
  const twice = await founder("pi_twice");
  // The first closure's record, the statement that also deletes the account,
  // waits after its cancel until the gate opens, before it touches a row.
  await f.sql(`CREATE TABLE closure_gate ()`);
  await f.sql(`CREATE SEQUENCE closure_writes`);
  await f.sql(`CREATE FUNCTION hold_closure_write() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF nextval('closure_writes') = 1 THEN
        WHILE NOT EXISTS (SELECT FROM closure_gate) LOOP PERFORM pg_sleep(0.02); END LOOP;
      END IF;
      RETURN NULL;
    END $$`);
  for (const [name, on] of [
    ["insert", `INSERT ON dormouse_account_closures`],
    ["delete", `DELETE ON "user"`],
  ])
    await f.sql(`CREATE TRIGGER hold_closure_${name} BEFORE ${on} FOR EACH STATEMENT EXECUTE FUNCTION hold_closure_write()`);
  const first = close(twice.who);
  await vi.waitFor(async () => expect(await f.sql(`SELECT FROM pg_stat_activity WHERE wait_event = 'PgSleep'`)).toHaveLength(1), {
    timeout: 10_000,
  });
  const second = await close(twice.who);
  await f.sql(`INSERT INTO closure_gate DEFAULT VALUES`);
  const answers = [second.status, (await first).status];
  expect(f.refunds).toEqual([{ paymentIntent: "pi_twice", withdrawal: null, closure: twice.subscription.id }]);
  expect(await closure(twice.who.id)).toEqual([{ canceled: [twice.subscription.id], settled: true }]);
  expect(answers).toEqual([204, 204]);
});

test("an interrupted closure past the refund window refunds nothing on the retry", async ({ onTestFinished }) => {
  const { f, close, closure, failListsAfterCancel } = await interrupted(onTestFinished);
  const late = await f.account();
  const { subscription: lateMonthly } = await f.buy(late, "monthly");
  f.paidInvoices.set("pi_late", lateMonthly.id);
  f.time.advanceMilliseconds(40 * DAY_MS);
  failListsAfterCancel();
  expect((await close(late)).status).toBe(503);
  f.before.request = null;
  expect((await close(late)).status).toBe(204);
  expect(f.refunds).toEqual([]);
  expect(await closure(late.id)).toEqual([{ canceled: [lateMonthly.id], settled: true }]);
});

test("a hold's subscription that lapsed long after its failed attempt is no closure's, and refunds nothing", async ({ onTestFinished }) => {
  const { f, close, closure, present } = await interrupted(onTestFinished);
  const member = await f.account();
  const { subscription } = await f.buy(member, "monthly");
  f.paidInvoices.set("pi_lapsed", subscription.id);
  // Two days in, the close fails before Stripe acts on its cancel, retry included.
  f.time.advanceMilliseconds(2 * DAY_MS);
  f.failing.cancels = 2;
  expect((await close(member)).status).toBe(503);
  expect([await present(member.id), f.cancels]).toEqual([true, []]);
  // The member stays and lets it lapse at its period end, 28 days after it started.
  f.time.advanceMilliseconds(26 * DAY_MS);
  f.dev.transition(subscription.id, "cancel");
  await f.deliver();
  // Closing days later owes nothing: the month was used.
  f.time.advanceMilliseconds(4 * DAY_MS);
  expect((await close(member)).status).toBe(204);
  expect(f.refunds).toEqual([]);
  expect(await closure(member.id)).toEqual([{ canceled: [], settled: true }]);
});

test("closing answers billing's refusal, such as a checkout still being created, and keeps the account", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const member = await f.account();
  await f.sql(
    `INSERT INTO pgstencil_billing.accounts (owner_id, email, created_at, customer_id) VALUES ($1, 'x@example.test', now(), 'cus_creating')`,
    [member.id],
  );
  await f.sql(
    `INSERT INTO pgstencil_billing.checkouts (id, owner_id, plan, price_id, trial_days, status, created_at, expires_at)
    VALUES ('creating', $1, 'monthly', $2, 0, 'pending', now(), now() + interval '1 hour')`,
    [member.id, f.setup.monthly],
  );
  const refused = await member.request("/api/account/close", { method: "POST", body: { close: true } });
  expect([refused.status, await refused.json()]).toEqual([409, { message: "Checkout is still being created. Retry shortly." }]);
  expect(await f.sql(`SELECT id FROM "user" WHERE id = $1`, [member.id])).toEqual([{ id: member.id }]);
  // Nor does its hold on checkout outlast it.
  expect(await f.sql(`SELECT "userId" FROM dormouse_account_closing`)).toEqual([]);
});

test("closing holds checkout off from before its first Stripe call, and a checkout opened meanwhile answers no URL", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const holds = () => f.sql<{ userId: string }>(`SELECT "userId" FROM dormouse_account_closing`);
  const member = await f.account();
  await f.buy(member, "monthly");
  let held: { userId: string }[] | null = null;
  f.before.request = async () => {
    held ??= await holds();
  };
  expect((await member.request("/api/account/close", { method: "POST", body: { close: true } })).status).toBe(204);
  f.before.request = null;
  expect(held).toEqual([{ userId: member.id }]);
  // Gone with the account.
  expect(await holds()).toEqual([]);

  // Another tab's checkout while the account closes, or once it is gone:
  // refused before its URL or consent, and expired.
  const checkout = (who: Awaited<ReturnType<typeof f.account>>) =>
    who.request("/api/billing/checkout", { method: "POST", body: consent("monthly") });
  const closing = await f.account();
  await f.sql(`INSERT INTO dormouse_account_closing ("userId") VALUES ($1)`, [closing.id]);
  const gone = await f.account();
  await f.sql(`DELETE FROM "user" WHERE id = $1`, [gone.id]);
  for (const who of [closing, gone]) {
    const refused = await checkout(who);
    expect([refused.status, await refused.json()]).toEqual([409, { message: ACCOUNT_CLOSING }]);
    expect([...f.dev.checkouts.values()].at(-1)!.status).toBe("expired");
    expect(await f.sql(`SELECT "userId" FROM dormouse_checkout_consents WHERE "userId" = $1`, [who.id])).toEqual([]);
  }
  // A hold whose closure died before finishing or clearing it lapses.
  await f.sql(`UPDATE dormouse_account_closing SET "startedAt" = now() - interval '16 minutes'`);
  expect((await checkout(closing)).status).toBe(200);
});

test("a subscription for an account already closed, as a checkout paid after the closure started, ends at once and is refunded", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  const closure = (userId: string) =>
    f.sql<{ canceled: string[]; settled: boolean }>(
      `SELECT "canceledSubscriptions" AS canceled, "settledAt" IS NOT NULL AS settled FROM dormouse_account_closures WHERE "userId" = $1`,
      [userId],
    );
  /** A checkout `who` opened, paid once their account is gone, its first payment `intent`. */
  const paidLate = async (who: Awaited<ReturnType<typeof f.account>>, intent: string, closed: boolean) => {
    const started = await who.request("/api/billing/checkout", { method: "POST", body: consent("yearly") });
    const { url } = (await started.json()) as { url: string };
    const session = [...f.dev.checkouts.values()].find((s) => s.url === url)!;
    // Deleted as a closure that never saw the checkout would, one already
    // settled (by hand, say) over a subscription of its own; or otherwise,
    // with no closure record.
    await f.sql(
      closed
        ? `WITH recorded AS (INSERT INTO dormouse_account_closures ("userId", "canceledSubscriptions", "settledAt")
            VALUES ($1, '{sub_settled_by_hand}', now()))
          DELETE FROM "user" WHERE id = $1`
        : `DELETE FROM "user" WHERE id = $1`,
      [who.id],
    );
    const subscription = f.dev.completeCheckout(session.id);
    f.paidInvoices.set(intent, subscription.id);
    return subscription;
  };

  const deleted = await f.account();
  const first = await paidLate(deleted, "pi_late", false);
  await f.deliver();
  expect(f.cancels).toEqual([{ subscription: first.id }]);
  expect(await f.ended()).toEqual([{ subscription: first.id, reason: END_REASONS.closure }]);
  expect(f.refunds).toEqual([{ paymentIntent: "pi_late", withdrawal: null, closure: first.id }]);
  expect(await closure(deleted.id)).toEqual([{ canceled: [first.id], settled: true }]);

  // Its end fails: the event answers 503, and the redelivery, finding it
  // processed, ends it; a refund that fails then is the cron's to finish. The
  // record, settled before, names only the new subscription, so what was
  // settled is never refunded or reported again.
  const closed = await f.account();
  const second = await paidLate(closed, "pi_late_2", true);
  f.failing.cancels = 1;
  f.failing.refunds = 1;
  const event = f.dev.events[0]!;
  expect((await f.send(event)).status).toBe(503);
  expect(await closure(closed.id)).toEqual([{ canceled: [second.id], settled: false }]);
  expect((await f.send(event)).status).toBe(200);
  expect(f.cancels.at(-1)).toEqual({ subscription: second.id });
  expect([f.refunds.length, (await closure(closed.id))[0]!.settled]).toEqual([1, false]);
  await resyncBilling(f.setup, f.database.url, origin, f.mail);
  expect(f.refunds.at(-1)).toEqual({ paymentIntent: "pi_late_2", withdrawal: null, closure: second.id });
  expect(await closure(closed.id)).toEqual([{ canceled: [second.id], settled: true }]);
});

test("with billing closed, closing deletes an account without a subscription and refuses one still holding one", async ({
  onTestFinished,
}) => {
  const f = await fixture({ closed: true });
  onTestFinished(f.close);
  const plain = await f.account();
  expect((await plain.request("/api/account/close", { method: "POST", body: { close: true } })).status).toBe(204);
  const held = await f.account();
  await f.sql(`INSERT INTO pgstencil_billing.accounts (owner_id, email, created_at) VALUES ($1, 'x@example.test', now())`, [
    held.id,
  ]);
  await f.sql(
    `INSERT INTO pgstencil_billing.subscriptions (id, owner_id, price_id, status, period_end, cancel_at_period_end, updated_at)
    VALUES ('sub_held', $1, 'price_x', 'active', now() + interval '1 month', false, now())`,
    [held.id],
  );
  const refused = await held.request("/api/account/close", { method: "POST", body: { close: true } });
  expect([refused.status, await refused.json()]).toEqual([409, { message: CLOSE_UNAVAILABLE }]);
  expect(await f.sql(`SELECT id FROM "user" WHERE id = $1`, [held.id])).toEqual([{ id: held.id }]);
});

const DAY_MS = 24 * 60 * 60 * 1000;

/** `text` led, then trailed, by each character JavaScript's trim strips, which `isFounderInitials` refuses as padding. */
const padded = (text: string) =>
  Array.from({ length: 0x10000 }, (_, point) => String.fromCharCode(point))
    .filter((char) => char.trim() === "")
    .flatMap((char) => [`${char}${text}`, `${text}${char}`]);
/** The schedule the Terms and pricing.md promise: renewal notices 40 days ahead, price changes 21, and never under 7. */
const RENEWAL_NOTICE_DAYS = 40;
const PRICE_NOTICE_DAYS = 21;
const PRICE_NOTICE_MIN_DAYS = 7;

test("a completed checkout emails what was agreed once, to the Stripe customer's email, never the sign-in email", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const notices = () =>
    f.sql<{ kind: string; subscriptionId: string; email: string | null }>(
      `SELECT kind, "subscriptionId", email FROM dormouse_billing_notices WHERE kind = 'purchase'`,
    );
  const member = await f.account("signin@example.test");
  const session = await f.startCheckout(member, "founding");
  f.dev.customers.get(session.customer as string)!.email = "billing@example.test";
  const { id: subscription } = f.dev.completeCheckout(session.id);
  await f.deliver();

  expect(await notices()).toEqual([{ kind: "purchase", subscriptionId: subscription, email: "billing@example.test" }]);
  const [mail] = f.confirmations();
  expect(mail!.to).toEqual(["billing@example.test"]);
  const [{ at }] = await f.sql<{ at: Date }>(`SELECT "consentedAt" AS at FROM dormouse_checkout_consents`);
  const agreed = disclosure("founding", FOUNDING_LADDER[0]!);
  const [{ periodEnd }] = await f.sql<{ periodEnd: Date }>(
    `SELECT period_end AS "periodEnd" FROM pgstencil_billing.subscriptions WHERE id = $1`,
    [subscription],
  );
  const renews = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(periodEnd);
  for (const fact of [
    `You're on the Founding plan at $${FOUNDING_LADDER[0]} a year, plus any applicable tax, and it renews next on ${renews}.`,
    `Next renewal: ${renews}`,
    "Seller: DiffPlug LLC",
    "Plan: Dormouse Hosted, Founding",
    `Price: $${FOUNDING_LADDER[0]} a year, plus any applicable tax.`,
    `Automatic renewal: Renews automatically every year at $${FOUNDING_LADDER[0]} until you cancel.`,
    agreed.renewal,
    `Terms: Version ${TERMS_VERSION}, which you agreed to on `,
    at.getUTCFullYear().toString(),
    termsArchiveUrl(TERMS_VERSION),
    agreed.cancel,
    "Your billing page:",
    `${origin}/billing`,
    agreed.refund,
    `Limits: ${agreed.limits}`,
    `up to ${VOICE_DAILY_CAP} alarms a day`,
    WITHDRAWAL_RIGHT,
    MODEL_WITHDRAWAL_FORM,
    DIFFPLUG_POSTAL_ADDRESS,
  ])
    expect(mail!.text, fact).toContain(fact);
  expect(mail!.html).toContain(escapeHtml(MODEL_WITHDRAWAL_FORM));
  expect(mail!.text).not.toContain("signin@example.test");

  // Redelivered, or the same checkout in another event: nothing new.
  const completed = f.delivered.find((event) => event.type === "checkout.session.completed")!;
  expect((await f.send(completed)).status).toBe(200);
  expect((await f.send({ ...completed, id: "evt_again" })).status).toBe(200);
  await resyncBilling(f.setup, f.database.url, origin, f.mail);
  expect(f.confirmations()).toHaveLength(1);
  expect(await notices()).toHaveLength(1);

  // Filled from the consent, never what the page says or sells by the time it goes.
  const provider = await f.account(null);
  const second = await f.startCheckout(provider, "yearly");
  await f.sql(`UPDATE dormouse_checkout_consents SET "shownUsd" = 77, "termsVersion" = '2020-01-01' WHERE "checkoutId" = $1`, [
    second.metadata!.pgstencil_operation,
  ]);
  f.dev.customers.get(second.customer as string)!.email = "provider@example.test";
  f.dev.completeCheckout(second.id);
  await f.deliver();
  const [, late] = f.confirmations();
  expect(late!.to).toEqual(["provider@example.test"]);
  expect(late!.text).toContain("Price: $77 a year");
  expect(late!.text).toContain(termsArchiveUrl("2020-01-01"));
});

test("a purchase's confirmation that fails to send never fails the webhook, and the cron retries it until sent", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  const unsent = () => f.sql(`SELECT kind FROM dormouse_billing_notices WHERE "sentAt" IS NULL`);
  const member = await f.account();
  const session = await f.startCheckout(member, "monthly");
  f.dev.completeCheckout(session.id);
  f.mailing.failures = 1;
  // `deliver` holds each event to a 200.
  await f.deliver();
  expect([f.mailing.failures, f.confirmations(), await unsent()]).toEqual([0, [], [{ kind: "purchase" }]]);
  expect(log.mock.calls.some(([message]) => String(message).includes("the cron retries it"))).toBe(true);

  // Later than any other notice's retry lasts, and with the subscription long past its period.
  f.time.advanceMilliseconds(60 * DAY_MS);
  // A refused send names its notice in the alert.
  const [{ id }] = await f.sql<{ id: string }>(`SELECT id FROM dormouse_billing_notices WHERE kind = 'purchase'`);
  f.mailing.failures = 1;
  const failure = await resyncBilling(f.setup, f.database.url, origin, f.mail).then(() => null, (error: unknown) => error);
  expect(alertLines(failure).map((line) => line.text)).toEqual([`Notice ${id} (purchase): Postmark outage`]);
  f.time.advanceMilliseconds(6 * 60 * 1000);
  await resyncBilling(f.setup, f.database.url, origin, f.mail);
  expect(f.confirmations()).toHaveLength(1);
  expect(await unsent()).toEqual([]);
  await resyncBilling(f.setup, f.database.url, origin, f.mail);
  expect(f.confirmations()).toHaveLength(1);
});

test("a renewal notice and a monthly plan's annual reminder go out once, 40 days ahead, to the billing email", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const resync = () => resyncBilling(f.setup, f.database.url, origin, f.mail);
  // A provider-only account: its billing email is the one Checkout collected.
  const yearly = await f.account(null);
  const { session, subscription } = await f.buy(yearly, "yearly");
  f.dev.customers.get(session.customer as string)!.email = "billing@example.test";
  const monthly = await f.account();
  const { subscription: month } = await f.buy(monthly, "monthly");
  const ending = await f.account();
  const { subscription: ends } = await f.buy(ending, "yearly");
  f.dev.transition(ends.id, "cancel-at-period-end");
  await f.deliver();
  const notices = () =>
    f.sql<{ kind: string; subscriptionId: string; email: string | null }>(
      `SELECT kind, "subscriptionId", email FROM dormouse_billing_notices ORDER BY kind`,
    );

  const renewsAt = new Date(subscription.items.data[0]!.current_period_end * 1000);
  f.time.advanceMilliseconds(renewsAt.getTime() - f.time.now().getTime() - (RENEWAL_NOTICE_DAYS + 1) * DAY_MS);
  await resync();
  expect(await notices()).toEqual([]);
  f.time.advanceMilliseconds(2 * DAY_MS);
  await resync();
  await resync();
  expect(await notices()).toEqual([{ kind: "renewal", subscriptionId: subscription.id, email: "billing@example.test" }]);
  const [renewal] = f.email.all();
  expect(renewal!.to).toEqual(["billing@example.test"]);
  expect(renewal!.subject).toContain(String(renewsAt.getUTCFullYear()));
  for (const fact of ["$100", "on your billing page", `${origin}/billing`, "support@dormouse.sh"]) expect(renewal!.text).toContain(fact);
  // The renewal date, the day to cancel before, in a box.
  expect(renewal!.html).toMatch(/<h1 style="[^"]*border:2px solid[^"]*">Renews /);

  // The monthly plan's renewal that ends its first year gets the reminder; no other does.
  await f.sql(`UPDATE pgstencil_billing.subscriptions SET started_at = period_end - interval '11 months' WHERE id = $1`, [month.id]);
  await f.sql(`UPDATE pgstencil_billing.subscriptions SET period_end = $2 WHERE id = $1`, [
    month.id,
    new Date(f.time.now().getTime() + 20 * DAY_MS),
  ]);
  await resync();
  expect(await notices()).toHaveLength(1);
  await f.sql(`UPDATE pgstencil_billing.subscriptions SET started_at = period_end - interval '12 months' WHERE id = $1`, [month.id]);
  await resync();
  expect((await notices()).map((notice) => [notice.kind, notice.subscriptionId])).toEqual([
    ["annual", month.id],
    ["renewal", subscription.id],
  ]);
  expect(f.email.all().at(-1)!.text).toContain("every month at $10");
  expect(f.email.all()).toHaveLength(2);
});

test("a price change applies only from a renewal its notice reached at least 7 days ahead, never to a founding Price", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const resync = () => resyncBilling(f.setup, f.database.url, origin, f.mail);
  const member = await f.account();
  const { subscription } = await f.buy(member, "monthly");
  const founder = await f.account();
  await f.buy(founder, "founding");
  const change = (id: string, plan: string, from: string, to: string, fromUsd: number, toUsd: number) =>
    f.sql(
      `INSERT INTO dormouse_price_changes (id, plan, "fromPriceId", "toPriceId", "fromUsd", "toUsd", "effectiveAt")
      VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, plan, from, to, fromUsd, toUsd, f.time.now()],
    );
  await change("monthly-12", "monthly", f.setup.monthly, CHANGED_PRICES.monthly, LIST_MONTHLY, CHANGED_USD.monthly);
  const renewsAt = new Date(subscription.items.data[0]!.current_period_end * 1000);
  const notices = () =>
    f.sql<{ kind: string; renewsAt: Date; sentAt: Date | null; appliedAt: Date | null }>(
      `SELECT kind, "renewsAt", "sentAt", "appliedAt" FROM dormouse_billing_notices`,
    );

  // Stripe's Price disagrees with the recorded amount: no notice, no move.
  f.prices.set(CHANGED_PRICES.monthly, { usd: 13, interval: "month" });
  f.time.advanceMilliseconds(renewsAt.getTime() - f.time.now().getTime() - (PRICE_NOTICE_DAYS - 1) * DAY_MS);
  await expect(resync()).rejects.toThrow(AggregateError);
  expect([await notices(), f.email.all(), f.moves]).toEqual([[], [], []]);

  // A notice that went out too late is never acted on, and one not yet sent
  // when its renewal is under 8 days off never goes out.
  const late = await f.account();
  const { subscription: lateSubscription } = await f.buy(late, "monthly");
  const soon = new Date(f.time.now().getTime() + 6 * DAY_MS);
  await f.sql(`UPDATE pgstencil_billing.subscriptions SET period_end = $2 WHERE id = $1`, [lateSubscription.id, soon]);
  await f.sql(
    `INSERT INTO dormouse_billing_notices (id, "userId", kind, "subscriptionId", "renewsAt", "priceChangeId", "createdAt")
    VALUES ('unsent', $1, 'price_change', $2, $3, 'monthly-12', $4)`,
    [late.id, lateSubscription.id, soon, f.time.now()],
  );
  await f.sql(
    `INSERT INTO dormouse_billing_notices (id, "userId", kind, "subscriptionId", "renewsAt", "priceChangeId", "createdAt", email, "sentAt")
    VALUES ('late', $1, 'price_change', $2, $3, 'monthly-12', $4, 'x@example.test', $4)`,
    [member.id, subscription.id, renewsAt, new Date(renewsAt.getTime() - (PRICE_NOTICE_MIN_DAYS - 1) * DAY_MS)],
  );
  f.prices.set(CHANGED_PRICES.monthly, { usd: CHANGED_USD.monthly, interval: "month" });
  await resync();
  expect([f.email.all(), f.moves]).toEqual([[], []]);
  // Stripe never changes a Price's amount: one confirmed is not read again.
  const priceReads = f.reads.prices;
  await f.sql(`DELETE FROM dormouse_billing_notices`);
  await f.sql(`UPDATE pgstencil_billing.subscriptions SET status = 'canceled' WHERE id = $1`, [lateSubscription.id]);

  // In time: noticed 20 days ahead, then moved to the new Price without proration.
  await resync();
  const [notice] = await notices();
  expect(notice).toMatchObject({ kind: "price_change", renewsAt, appliedAt: expect.any(Date) });
  expect(renewsAt.getTime() - notice!.sentAt!.getTime()).toBeGreaterThanOrEqual(PRICE_NOTICE_MIN_DAYS * DAY_MS);
  const [mail] = f.email.all();
  for (const fact of ["from $10 to $12 a month", "on your billing page", `${origin}/billing`]) expect(mail!.text).toContain(fact);
  expect(f.moves).toEqual([{ subscription: subscription.id, price: CHANGED_PRICES.monthly, proration: "none" }]);
  expect(f.reads.prices).toBe(priceReads);
  expect(await member.summary()).toMatchObject({ plan: "monthly", price: CHANGED_USD.monthly, renews: true });
  await resync();
  expect([f.email.all().length, f.moves.length]).toEqual([1, 1]);

  // A change from a founding Price is refused whole, though Stripe agrees
  // with it and the founder's renewal is 15 days off.
  await change("founding-up", "yearly", DEV_FOUNDING_PRICES[0]!, CHANGED_PRICES.yearly, FOUNDING_LADDER[0]!, CHANGED_USD.yearly);
  f.prices.set(DEV_FOUNDING_PRICES[0]!, { usd: FOUNDING_LADDER[0]!, interval: "year" });
  f.time.advanceMilliseconds(340 * DAY_MS);
  const refused = (await resync().catch((error: unknown) => error)) as AggregateError;
  expect(refused.errors.map((error: Error) => error.message)).toEqual([
    "Price change founding-up names a founding Price or another plan's; it is ignored",
  ]);
  expect(await f.sql(`SELECT kind FROM dormouse_billing_notices WHERE kind = 'price_change'`)).toHaveLength(1);
  expect(f.moves).toHaveLength(1);
});

test("a renewal notice sent beside a price change's states the new price that renewal charges", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const member = await f.account();
  const { subscription } = await f.buy(member, "yearly");
  // A change whose notice went out too late, and one whose notice can no
  // longer go out in time, never apply, so their renewals keep the old price.
  const late = await f.account();
  const { subscription: lateSubscription } = await f.buy(late, "yearly");
  const stale = await f.account();
  const { subscription: staleSubscription } = await f.buy(stale, "yearly");
  await f.sql(
    `INSERT INTO dormouse_price_changes (id, plan, "fromPriceId", "toPriceId", "fromUsd", "toUsd", "effectiveAt")
    VALUES ('yearly-120', 'yearly', $1, $2, $3, $4, $5)`,
    [f.setup.yearly, CHANGED_PRICES.yearly, LIST_ANNUAL, CHANGED_USD.yearly, f.time.now()],
  );
  // Inside both windows at once: the renewal notice's 40 days and the change's 21.
  const renewsAt = new Date(subscription.items.data[0]!.current_period_end * 1000);
  f.time.advanceMilliseconds(renewsAt.getTime() - f.time.now().getTime() - (PRICE_NOTICE_DAYS - 1) * DAY_MS);
  const lateRenewsAt = new Date(lateSubscription.items.data[0]!.current_period_end * 1000);
  const soon = new Date(f.time.now().getTime() + (PRICE_NOTICE_MIN_DAYS - 1) * DAY_MS);
  await f.sql(`UPDATE pgstencil_billing.subscriptions SET period_end = $2 WHERE id = $1`, [staleSubscription.id, soon]);
  await f.sql(
    `INSERT INTO dormouse_billing_notices (id, "userId", kind, "subscriptionId", "renewsAt", "priceChangeId", "createdAt", email, "sentAt")
    VALUES ('late', $1, 'price_change', $2, $3, 'yearly-120', $4, 'late@example.test', $4)`,
    [late.id, lateSubscription.id, lateRenewsAt, new Date(lateRenewsAt.getTime() - (PRICE_NOTICE_MIN_DAYS - 1) * DAY_MS)],
  );
  await f.sql(
    `INSERT INTO dormouse_billing_notices (id, "userId", kind, "subscriptionId", "renewsAt", "priceChangeId", "createdAt")
    VALUES ('unsent', $1, 'price_change', $2, $3, 'yearly-120', $4)`,
    [stale.id, staleSubscription.id, soon, f.time.now()],
  );
  await resyncBilling(f.setup, f.database.url, origin, f.mail);

  const mailTo = async (account: { id: string }, word: string) => {
    const [{ email }] = await f.sql<{ email: string }>(
      `SELECT email FROM dormouse_billing_notices WHERE "userId" = $1 AND kind = 'renewal'`,
      [account.id],
    );
    return f.email.all().find((mail) => mail.to.includes(email) && mail.subject.includes(word))!.text;
  };
  expect(await mailTo(member, "price changes")).toContain(`from $${LIST_ANNUAL} to $${CHANGED_USD.yearly} a year`);
  const renewal = await mailTo(member, "renews");
  expect(renewal).toContain(`for another year at $${CHANGED_USD.yearly} plus any applicable tax`);
  expect(renewal).not.toContain(`$${LIST_ANNUAL}`);
  for (const account of [late, stale])
    expect(await mailTo(account, "renews")).toContain(`for another year at $${LIST_ANNUAL} plus any applicable tax`);
});

test("a renewal notice due before its price change's notice states the new price that renewal charges", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const member = await f.account();
  const { subscription } = await f.buy(member, "yearly");
  await f.sql(
    `INSERT INTO dormouse_price_changes (id, plan, "fromPriceId", "toPriceId", "fromUsd", "toUsd", "effectiveAt")
    VALUES ('yearly-120', 'yearly', $1, $2, $3, $4, $5)`,
    [f.setup.yearly, CHANGED_PRICES.yearly, LIST_ANNUAL, CHANGED_USD.yearly, f.time.now()],
  );
  // Inside the renewal notice's 40 days, outside the change's 21.
  const renewsAt = new Date(subscription.items.data[0]!.current_period_end * 1000);
  f.time.advanceMilliseconds(renewsAt.getTime() - f.time.now().getTime() - (RENEWAL_NOTICE_DAYS - 1) * DAY_MS);
  await resyncBilling(f.setup, f.database.url, origin, f.mail);

  expect(await f.sql(`SELECT kind FROM dormouse_billing_notices WHERE kind = 'price_change'`)).toHaveLength(0);
  const [{ email }] = await f.sql<{ email: string }>(
    `SELECT email FROM dormouse_billing_notices WHERE "userId" = $1 AND kind = 'renewal'`,
    [member.id],
  );
  const renewal = f.email.all().find((mail) => mail.to.includes(email) && mail.subject.includes("renews"))!.text;
  expect(renewal).toContain(`for another year at $${CHANGED_USD.yearly} plus any applicable tax`);
});

test("a webhook leaves a pending renewal notice to the cron, which knows the verified price changes", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const member = await f.account();
  const { session, subscription } = await f.buy(member, "yearly");
  await f.sql(
    `INSERT INTO dormouse_price_changes (id, plan, "fromPriceId", "toPriceId", "fromUsd", "toUsd", "effectiveAt")
    VALUES ('yearly-120', 'yearly', $1, $2, $3, $4, $5)`,
    [f.setup.yearly, CHANGED_PRICES.yearly, LIST_ANNUAL, CHANGED_USD.yearly, f.time.now()],
  );
  // Inside the renewal notice's 40 days, outside the change's 21: a renewal
  // notice an earlier cron recorded but did not send.
  const renewsAt = new Date(subscription.items.data[0]!.current_period_end * 1000);
  f.time.advanceMilliseconds(renewsAt.getTime() - f.time.now().getTime() - (RENEWAL_NOTICE_DAYS - 1) * DAY_MS);
  await f.sql(
    `INSERT INTO dormouse_billing_notices (id, "userId", kind, "subscriptionId", "renewsAt", "createdAt")
    VALUES ('pending', $1, 'renewal', $2, $3, $4)`,
    [member.id, subscription.id, renewsAt, f.time.now()],
  );
  f.disputes.set("du_pending", { status: "needs_response", customer: session.customer as string, paymentIntent: "pi_du_pending" });
  const opened = f.event("charge.dispute.updated", {
    id: "du_pending",
    object: "dispute",
    charge: "ch_for_du_pending",
    status: "needs_response",
  });
  expect((await f.send(opened)).status).toBe(200);
  const renewals = () => f.email.all().filter((mail) => mail.subject.includes("renews"));
  expect(renewals()).toHaveLength(0);

  await resyncBilling(f.setup, f.database.url, origin, f.mail);
  expect(renewals()).toHaveLength(1);
  expect(renewals()[0]!.text).toContain(`for another year at $${CHANGED_USD.yearly} plus any applicable tax`);
});

test("a dispute's suspension and restoration are each emailed once to the billing email, and the cron retries a failed send", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  const member = await f.account();
  const { session, subscription } = await f.buy(member, "yearly");
  f.paidInvoices.set("pi_du_lost", subscription.id);
  const billingEmail = f.dev.customers.get(session.customer as string)!.email;
  const dispute = (id: string, status: string) => {
    f.disputes.set(id, { status, customer: session.customer as string, paymentIntent: `pi_${id}` });
    return f.event("charge.dispute.updated", { id, object: "dispute", charge: `ch_for_${id}`, status });
  };
  const subjects = () => f.email.all().map((mail) => [mail.to[0], mail.subject]);

  const opened = dispute("du_won", "needs_response");
  expect((await f.send(opened)).status).toBe(200);
  expect((await f.send({ ...opened, id: "evt_redelivered" })).status).toBe(200);
  expect((await f.send(dispute("du_won", "under_review"))).status).toBe(200);
  expect(subjects()).toEqual([[billingEmail, "Dormouse Hosted is paused during a payment dispute"]]);
  expect(f.email.all()[0]!.text).toContain("doesn't limit your right to dispute a charge");

  // Restored only once no other dispute holds the account.
  expect((await f.send(dispute("du_lost", "needs_response"))).status).toBe(200);
  expect((await f.send(dispute("du_won", "won"))).status).toBe(200);
  expect(subjects().map(([, subject]) => subject)).toEqual([
    "Dormouse Hosted is paused during a payment dispute",
    "Dormouse Hosted is paused during a payment dispute",
  ]);
  // Lost, the subscription ends; nothing is restored.
  expect((await f.send(dispute("du_lost", "lost"))).status).toBe(200);
  expect(subjects()).toHaveLength(2);
  expect(await f.sql(`SELECT kind FROM dormouse_billing_notices WHERE "sentAt" IS NULL`)).toEqual([]);

  // A notice whose send fails stands recorded, and the cron sends it while
  // it still holds: a suspension only while its dispute is open.
  const other = await f.account();
  const { session: otherSession } = await f.buy(other, "monthly");
  const unsent = () => f.sql(`SELECT kind FROM dormouse_billing_notices WHERE "sentAt" IS NULL ORDER BY kind`);
  f.disputes.set("du_back", { status: "needs_response", customer: otherSession.customer as string, paymentIntent: "pi_du_back" });
  f.mailing.failures = 2;
  expect((await f.send(f.event("charge.dispute.created", { id: "du_back", object: "dispute", charge: "ch_for_du_back" }))).status).toBe(200);
  f.disputes.set("du_back", { status: "won", customer: otherSession.customer as string, paymentIntent: "pi_du_back" });
  expect((await f.send(f.event("charge.dispute.closed", { id: "du_back", object: "dispute", charge: "ch_for_du_back" }))).status).toBe(200);
  expect([f.mailing.failures, await unsent()]).toEqual([0, [{ kind: "dispute_restored" }, { kind: "dispute_suspended" }]]);
  f.time.advanceMilliseconds(10 * 60 * 1000);
  await resyncBilling(f.setup, f.database.url, origin, f.mail);
  expect(subjects().slice(2)).toEqual([[f.dev.customers.get(otherSession.customer as string)!.email, "Your Dormouse Hosted access is restored"]]);
  expect(await unsent()).toEqual([{ kind: "dispute_suspended" }]);
});

test("one pass reads an account's billing email from Stripe once, however many of its notices it sends", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const member = await f.account();
  await f.buy(member, "monthly");
  await f.sql(
    `INSERT INTO dormouse_billing_notices (id, "userId", kind, "disputeId", "createdAt")
    VALUES ('first', $1, 'dispute_restored', 'du_first', $2), ('second', $1, 'dispute_restored', 'du_second', $2)`,
    [member.id, f.time.now()],
  );
  const reads = f.reads.customers;
  await resyncBilling(f.setup, f.database.url, origin, f.mail);
  expect([f.email.all().length, f.reads.customers - reads]).toEqual([2, 1]);
});

test("a notice one pass has leased is never sent by another meanwhile", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const member = await f.account();
  await f.buy(member, "monthly");
  await f.sql(
    `INSERT INTO dormouse_billing_notices (id, "userId", kind, "disputeId", "createdAt") VALUES ('once', $1, 'dispute_restored', 'du_once', $2)`,
    [member.id, f.time.now()],
  );
  // The first send runs a whole second pass before it goes out.
  let inner: Promise<void> | null = null;
  const mail = () => ({
    send: async (message: Parameters<ReturnType<typeof f.mail>["send"]>[0]) => {
      await (inner ??= resyncBilling(f.setup, f.database.url, origin, mail));
      await f.mail().send(message);
    },
  });
  await resyncBilling(f.setup, f.database.url, origin, mail);
  expect(f.email.all().length).toBe(1);
});

test("notices that keep failing go to the back, so they never starve a newer one", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const resync = () => resyncBilling(f.setup, f.database.url, origin, f.mail).catch((error: unknown) => error);
  const member = await f.account();
  const { session } = await f.buy(member, "monthly");
  // A full pass of notices to accounts Stripe holds no email for, then one it does.
  await f.sql(
    `INSERT INTO dormouse_billing_notices (id, "userId", kind, "subscriptionId", "checkoutId", "createdAt")
    SELECT 'failing-' || n, 'nobody-' || n, 'purchase', 'sub_failing_' || n, 'cs_failing_' || n, $1 FROM generate_series(1, 50) n`,
    [new Date(f.time.now().getTime() - DAY_MS)],
  );
  await f.sql(
    `INSERT INTO dormouse_billing_notices (id, "userId", kind, "disputeId", "createdAt") VALUES ('newer', $1, 'dispute_restored', 'du_newer', $2)`,
    [member.id, f.time.now()],
  );
  await resync();
  expect(f.email.all()).toEqual([]);
  f.time.advanceMilliseconds(10 * 60 * 1000);
  await resync();
  expect(f.email.all().map((mail) => mail.to[0])).toEqual([f.dev.customers.get(session.customer as string)!.email]);
});

test("a withdrawal's acknowledgement is retried until sent, failing the cron once a day overdue; a dispute notice lapses after 30 days", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  const failures = () =>
    resyncBilling(f.setup, f.database.url, origin, f.mail).then(
      () => [],
      (failure: AggregateError) => failure.errors.map((one: Error) => one.message),
    );
  const member = await f.account();
  const { subscription } = await f.buy(member, "founding");
  f.mailing.failures = 100;
  expect((await member.request("/api/billing/withdraw", { method: "POST", body: { subscription: subscription.id } })).status).toBe(200);
  const [{ id }] = (await f.sql(`SELECT id FROM dormouse_withdrawals`)) as [{ id: string }];
  await f.sql(
    `INSERT INTO dormouse_billing_notices (id, "userId", kind, "disputeId", "createdAt") VALUES ('restored', $1, 'dispute_restored', 'du_r', $2)`,
    [member.id, f.time.now()],
  );
  const overdue = `Withdrawal acknowledgement unsent after a day: withdrawal ${id}`;

  f.time.advanceMilliseconds(10 * 60 * 1000);
  expect(await failures()).not.toContain(overdue);
  f.time.advanceMilliseconds(DAY_MS);
  expect(await failures()).toContain(overdue);
  // Long past 30 days, mail works again: the acknowledgement goes, the dispute notice does not.
  f.time.advanceMilliseconds(40 * DAY_MS);
  f.mailing.failures = 0;
  expect(await failures()).toEqual([]);
  expect(f.email.all().map((mail) => mail.subject)).toEqual(["We received your withdrawal from Dormouse Hosted"]);
  expect(await member.summary()).toMatchObject({ withdrawn: { acknowledged: true } });
});

/** `count` paid founders at founding step `step`, started 40 days ago, straight into the synchronized rows. */
const fillCohort = (f: Awaited<ReturnType<typeof fixture>>, step: number, count: number) =>
  f.sql(
    `WITH owners AS (
      INSERT INTO pgstencil_billing.accounts (owner_id, email, created_at)
      SELECT 'filler-' || $2::int || '-' || n, 'filler@example.test', now() FROM generate_series(1, $1::int) n
      RETURNING owner_id)
    INSERT INTO pgstencil_billing.subscriptions
      (id, owner_id, price_id, status, started_at, period_end, cancel_at_period_end, updated_at)
    SELECT 'sub_' || owner_id, owner_id, $3, 'active', now() - interval '40 days',
      now() + interval '325 days', false, now() FROM owners`,
    [count, step, f.setup.founding[step]],
  );

test("the public founders row shows only opted-in founders still subscribed, with the open cohort's seats, cached a minute", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const cohorts = async () => {
    const response = await f.visit(COHORT_ENDPOINT);
    expect(response.status).toBe(200);
    return response.json();
  };
  const later = () => (f.clock.now += COHORT_CACHE_MS);
  expect(await cohorts()).toEqual({ cohort: 0, seatsLeft: FOUNDING_COHORT_SIZE, founders: { total: 0, shown: [] } });

  const [ada, kim, lee, mo] = [await f.account(), await f.account(), await f.account(), await f.account()];
  for (const who of [ada, kim, lee]) await f.buy(who, "founding");
  await f.buy(mo, "yearly");
  await f.sql(`UPDATE "user" SET image = 'https://avatars.githubusercontent.com/u/1?v=4' WHERE id = $1`, [ada.id]);
  // Kim joins first; Lee never ticks the box.
  expect((await kim.request("/api/billing/founder", { method: "PUT", body: { shown: true, name: "Kim", useInitials: false } })).status).toBe(200);
  expect((await ada.request("/api/billing/founder", { method: "PUT", body: { shown: true, name: "Ada", useInitials: false } })).status).toBe(200);
  // One isolate reuses its answer for a minute.
  expect(await cohorts()).toEqual({ cohort: 0, seatsLeft: FOUNDING_COHORT_SIZE, founders: { total: 0, shown: [] } });
  f.clock.now += COHORT_CACHE_MS - 1;
  expect((await cohorts()).seatsLeft).toBe(FOUNDING_COHORT_SIZE);
  f.clock.now += 1;
  const [{ token }] = await f.sql<{ token: string }>(
    `SELECT encode(sha256(convert_to($1::text, 'UTF8')), 'hex') AS token`,
    [ada.id],
  );
  const shown = await cohorts();
  expect(shown).toEqual({
    cohort: 0,
    seatsLeft: FOUNDING_COHORT_SIZE - 3,
    founders: { total: 3, shown: [{ name: "Kim" }, { name: "Ada", avatar: FOUNDER_AVATAR_PREFIX + token }] },
  });
  // The answer names no account.
  expect(JSON.stringify(shown)).not.toContain(ada.id);
  // Ada chooses her initials over her picture: the answer drops the picture, and back.
  const choose = async (useInitials: boolean) => {
    const body = { shown: true, name: "Ada", useInitials };
    expect((await ada.request("/api/billing/founder", { method: "PUT", body })).status).toBe(200);
    expect(await ada.summary()).toMatchObject({ founder: { picture: true, useInitials } });
    later();
    return (await cohorts()).founders.shown;
  };
  expect(await choose(true)).toEqual([{ name: "Kim" }, { name: "Ada" }]);
  expect(await choose(false)).toEqual(shown.founders.shown);

  // A founder whose subscription lapses leaves the row, though their row is
  // kept; past the refund window, they still count.
  await f.sql(
    `UPDATE pgstencil_billing.subscriptions SET status = 'canceled', started_at = now() - interval '40 days', ended_at = now()
    WHERE owner_id = $1`,
    [kim.id],
  );
  later();
  expect((await cohorts()).founders).toEqual({
    total: 3,
    shown: [{ name: "Ada", avatar: FOUNDER_AVATAR_PREFIX + token }],
  });

  // A refund inside the window returns its seat and leaves the total.
  const refunded = await f.account();
  await f.buy(refunded, "founding");
  await f.sql(
    `UPDATE pgstencil_billing.subscriptions SET status = 'canceled', ended_at = started_at + interval '1 day'
    WHERE owner_id = $1`,
    [refunded.id],
  );
  later();
  expect(await cohorts()).toMatchObject({ seatsLeft: FOUNDING_COHORT_SIZE - 3, founders: { total: 3 } });

  // A filled cohort moves the seats to the next; past the last, founding is closed and only the founders remain.
  await fillCohort(f, 0, FOUNDING_COHORT_SIZE - 3);
  later();
  expect(await cohorts()).toMatchObject({ cohort: 1, seatsLeft: FOUNDING_COHORT_SIZE });
  for (let step = 1; step < FOUNDING_LADDER.length; step++) await fillCohort(f, step, FOUNDING_COHORT_SIZE);
  later();
  expect(await cohorts()).toEqual({
    founders: { total: FOUNDING_LADDER.length * FOUNDING_COHORT_SIZE, shown: [{ name: "Ada", avatar: FOUNDER_AVATAR_PREFIX + token }] },
  });
});

test("in a Worker, the request that starts a shared answer keeps it running past its own end", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const waited: Promise<unknown>[] = [];
  const ctx = { waitUntil: (promise: Promise<unknown>) => void waited.push(promise) };
  expect((await f.visit(COHORT_ENDPOINT, ctx)).status).toBe(200);
  expect(waited).toHaveLength(1);
  // Reused from the cache, it starts nothing.
  expect((await f.visit(COHORT_ENDPOINT, ctx)).status).toBe(200);
  expect(waited).toHaveLength(1);
});

test("the public founders row shows at most MAX_SHOWN_FOUNDERS, the earliest first, and counts the rest", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const many = MAX_SHOWN_FOUNDERS + 2;
  await fillCohort(f, 0, many);
  await f.sql(
    `INSERT INTO "user" (id, name, email, "emailVerified")
    SELECT 'filler-0-' || n, 'F' || n, 'filler-' || n || '@example.test', true FROM generate_series(1, $1::int) n`,
    [many],
  );
  await f.sql(
    `INSERT INTO dormouse_founders ("userId", name, "shownSince")
    SELECT 'filler-0-' || n, 'F' || n, now() - make_interval(mins => $1::int - n) FROM generate_series(1, $1::int) n`,
    [many],
  );
  const { founders } = (await (await f.visit(COHORT_ENDPOINT)).json()) as { founders: { total: number; shown: { name: string }[] } };
  expect(founders.total).toBe(many);
  expect(founders.shown.map(({ name }) => name)).toEqual(Array.from({ length: MAX_SHOWN_FOUNDERS }, (_, i) => `F${i + 1}`));
});

test("a shown founder's picture is fetched from the provider's host and served as a checked raster image", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 4, 5]);
  const provider = new Map<string, () => Response>();
  const fetched: string[] = [];
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://avatars.githubusercontent.com/") && !url.includes("googleusercontent.com"))
      return realFetch(input, init);
    fetched.push(url);
    expect(init?.redirect).toBe("manual");
    return (provider.get(url) ?? (() => new Response("missing", { status: 404 })))();
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });

  /** A founder shown under `name` whose sign-in picture is `image`; answers their avatar path, if any. */
  const founder = async (name: string, image: string | null) => {
    const who = await f.account();
    await f.buy(who, "founding");
    await f.sql(`UPDATE "user" SET image = $2 WHERE id = $1`, [who.id, image]);
    expect((await who.request("/api/billing/founder", { method: "PUT", body: { shown: true, name, useInitials: false } })).status).toBe(200);
    return who;
  };
  const gh = "https://avatars.githubusercontent.com/u/1?v=4";
  provider.set("https://avatars.githubusercontent.com/u/1?v=4&s=96", () => new Response(PNG, { headers: { "content-type": "text/html" } }));
  const big = new Uint8Array(AVATAR_BYTES + 1);
  big.set(PNG);
  provider.set("https://avatars.githubusercontent.com/u/2?s=96", () => new Response(big));
  provider.set("https://avatars.githubusercontent.com/u/3?s=96", () => new Response(new TextEncoder().encode("<svg onload=alert(1)>")));
  provider.set("https://avatars.githubusercontent.com/u/4?s=96", () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } }));
  provider.set("https://avatars.githubusercontent.com/u/6?s=96", () => new Response(PNG, { status: 500 }));
  const pngFounder = await founder("Png", gh);
  await founder("Big", "https://avatars.githubusercontent.com/u/2");
  await founder("Svg", "https://avatars.githubusercontent.com/u/3");
  await founder("Mov", "https://avatars.githubusercontent.com/u/4");
  await founder("Inl", `data:image/jpeg;base64, ${btoa(String.fromCharCode(...JPEG))}`);
  await founder("Fai", "https://avatars.githubusercontent.com/u/6");
  await founder("BIn", `data:image/png;base64,${Buffer.from(big).toString("base64")}`);
  // Never fetched: not a provider's picture host, not https, or not a raster data URL.
  for (const [name, image] of [
    ["Els", "https://evil.example/a.png"],
    ["Pla", "http://avatars.githubusercontent.com/u/5"],
    ["Por", "https://avatars.githubusercontent.com:8443/u/5"],
    ["Vec", `data:image/svg+xml;base64,${btoa("<svg/>")}`],
    ["Cod", null],
  ] as const)
    await founder(name, image);

  const { founders } = (await (await f.visit(COHORT_ENDPOINT)).json()) as {
    founders: { shown: { name: string; avatar?: string }[] };
  };
  const avatar = Object.fromEntries(founders.shown.map(({ name, avatar }) => [name, avatar]));
  expect(Object.keys(avatar)).toEqual([
    ...["Png", "Big", "Svg", "Mov", "Inl", "Fai", "BIn"],
    ...["Els", "Pla", "Por", "Vec", "Cod"],
  ]);
  for (const name of ["Els", "Pla", "Por", "Vec", "Cod"]) expect(avatar[name], name).toBeUndefined();

  const png = await f.visit(avatar.Png!);
  expect(png.status).toBe(200);
  expect(png.headers.get("content-type")).toBe("image/png");
  expect(new Uint8Array(await png.arrayBuffer())).toEqual(PNG);
  const inline = await f.visit(avatar.Inl!);
  expect(inline.headers.get("content-type")).toBe("image/jpeg");
  expect(new Uint8Array(await inline.arrayBuffer())).toEqual(JPEG);
  for (const name of ["Big", "Svg", "Mov", "Fai", "BIn"])
    expect((await f.visit(avatar[name]!)).status, name).toBe(404);
  // Fetched once per answer, however often it is asked for.
  await f.visit(avatar.Png!);
  expect(fetched.filter((url) => url.includes("/u/1")).length).toBe(1);
  expect(fetched.every((url) => url.startsWith("https://avatars.githubusercontent.com/"))).toBe(true);

  // A later answer keeps a picture loaded from the same source, and tries a failed or a changed one again.
  const fetches = (path: string) => fetched.filter((url) => url.includes(path)).length;
  provider.set("https://avatars.githubusercontent.com/u/7?s=96", () => new Response(JPEG));
  await f.sql(`UPDATE "user" SET image = 'https://avatars.githubusercontent.com/u/7' WHERE id = $1`, [pngFounder.id]);
  f.clock.now += COHORT_CACHE_MS;
  await f.visit(COHORT_ENDPOINT);
  expect((await f.visit(avatar.Png!)).headers.get("content-type")).toBe("image/jpeg");
  expect((await f.visit(avatar.Fai!)).status).toBe(404);
  expect((await f.visit(avatar.Inl!)).status).toBe(200);
  expect([fetches("/u/1"), fetches("/u/7"), fetches("/u/6")]).toEqual([1, 1, 2]);
  f.clock.now += COHORT_CACHE_MS;
  await f.visit(COHORT_ENDPOINT);
  expect((await f.visit(avatar.Png!)).status).toBe(200);
  expect(fetches("/u/7")).toBe(1);

  // Only a shown founder's token: a founder who leaves, a made-up token, or a user id is not one.
  for (const path of [FOUNDER_AVATAR_PREFIX + "0".repeat(64), FOUNDER_AVATAR_PREFIX + "x", FOUNDER_AVATAR_PREFIX])
    expect((await f.visit(path)).status, path).toBe(404);
});

test("closed, the public cohort read answers 503 and no picture is served", async ({ onTestFinished }) => {
  const f = await fixture({ closed: true });
  onTestFinished(f.close);
  const response = await f.visit(COHORT_ENDPOINT);
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ message: CHECKOUT_CLOSED });
  expect((await f.visit(FOUNDER_AVATAR_PREFIX + "0".repeat(64))).status).toBe(404);
});

const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
/**
 * The statements in the sql block under `heading` in hosted/README.md, each
 * `'<placeholder>'` filled from `values`, so a runbook's SQL is what runs here.
 */
function runbook(heading: string, values: Record<string, string>) {
  const section = readme.split(/^#{2,3} /m).find((part) => part.startsWith(`${heading}\n`));
  const sql = section && /```sql\n([\s\S]*?)```/.exec(section)?.[1];
  if (!sql) throw new Error(`hosted/README.md has no SQL under "${heading}"`);
  return sql.trim().replace(/'<([^>]+)>'/g, (_, name: string) => {
    if (!(name in values)) throw new Error(`No value for <${name}>`);
    return `'${values[name]}'`;
  });
}

/** The billing cron's alerts in the local inbox, as the development server's are. */
const alerts = (f: Awaited<ReturnType<typeof fixture>>) => f.email.all().filter((mail) => mail.to[0] === SUPPORT_EMAIL);
/** A price change the catalog refuses, naming a founding Price: it changes nothing, and fails every cron run until deleted. */
const refusedChange = (f: Awaited<ReturnType<typeof fixture>>, id: string) =>
  f.sql(
    `INSERT INTO dormouse_price_changes (id, plan, "fromPriceId", "toPriceId", "fromUsd", "toUsd", "effectiveAt")
    VALUES ($1, 'yearly', $2, $3, 50, 60, now())`,
    [id, `price_${randomUUID().replaceAll("-", "")}`, f.setup.founding[0]],
  );
const refusedLine = (id: string) => `Price change ${id} names a founding Price or another plan's; it is ignored`;

test("a failing billing cron emails support once a day per distinct error, and still fails", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const cron = () => accountCron(f.host, origin);
  await cron();
  expect(alerts(f)).toEqual([]);

  await refusedChange(f, "first");
  await expect(cron()).rejects.toThrow("1 billing resyncs failed");
  expect(alerts(f)).toHaveLength(1);
  expect(alerts(f)[0]).toMatchObject({ from: `Dormouse Hosted <${SUPPORT_EMAIL}>`, subject: "Dormouse Hosted billing: cron failing" });
  expect(alerts(f)[0]!.text).toContain(refusedLine("first"));
  expect(alerts(f)[0]!.html).toContain("Price change first names");

  // Every 10 minutes the run fails again, and mails nothing new.
  for (let run = 0; run < 3; run++) {
    f.time.advanceMilliseconds(10 * 60 * 1000);
    await expect(cron()).rejects.toThrow(AggregateError);
  }
  expect(alerts(f)).toHaveLength(1);

  // A new error mails at once, with what is still failing beside it.
  await refusedChange(f, "second");
  await expect(cron()).rejects.toThrow("2 billing resyncs failed");
  expect(alerts(f)).toHaveLength(2);
  expect(alerts(f)[1]!.text).toContain(refusedLine("first"));
  expect(alerts(f)[1]!.text).toContain(refusedLine("second"));
  // A line that clears and returns within the day mails nothing new.
  await f.sql(`DELETE FROM dormouse_price_changes WHERE id = 'second'`);
  await expect(cron()).rejects.toThrow(AggregateError);
  await refusedChange(f, "second");
  await expect(cron()).rejects.toThrow(AggregateError);
  expect(alerts(f)).toHaveLength(2);

  // A day on, the persisting failure mails again.
  f.time.advanceMilliseconds(23 * 60 * 60 * 1000);
  await expect(cron()).rejects.toThrow(AggregateError);
  expect(alerts(f)).toHaveLength(2);
  f.time.advanceMilliseconds(60 * 60 * 1000);
  await expect(cron()).rejects.toThrow(AggregateError);
  expect(alerts(f)).toHaveLength(3);

  // Fixed, the run passes and mails nothing, and the records are pruned by the next alert.
  await f.sql(`DELETE FROM dormouse_price_changes`);
  await cron();
  expect(alerts(f)).toHaveLength(3);
  f.time.advanceMilliseconds(3 * 24 * 60 * 60 * 1000);
  await refusedChange(f, "third");
  await expect(cron()).rejects.toThrow(AggregateError);
  expect(alerts(f)).toHaveLength(4);
  expect(await f.sql(`SELECT fingerprint FROM dormouse_billing_alerts`)).toHaveLength(1);
});

test("a failed alert never hides the cron's failure, and the next run sends it", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  const cron = () => accountCron(f.host, origin);
  await refusedChange(f, "first");
  f.mailing.failures = 1;
  await expect(cron()).rejects.toThrow("1 billing resyncs failed");
  expect(alerts(f)).toEqual([]);
  expect(error).toHaveBeenCalledWith(expect.stringContaining("billing alert failed"), expect.objectContaining({ message: "Postmark outage" }));
  // A second run while the send may still be in flight holds off.
  await expect(cron()).rejects.toThrow("1 billing resyncs failed");
  expect(alerts(f)).toEqual([]);
  f.time.advanceMilliseconds(10 * 60 * 1000);
  await expect(cron()).rejects.toThrow("1 billing resyncs failed");
  expect(alerts(f)).toHaveLength(1);

  // A mail sender that cannot even be built, as with a missing token, hides nothing either.
  await refusedChange(f, "second");
  const mail = () => {
    throw new Error("Configure Postmark and the sender address");
  };
  await expect(accountCron({ ...f.host, mail }, origin)).rejects.toThrow("2 billing resyncs failed");
});

test("the alert says what is overdue, and when a withdrawal's refund is due", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  const cron = () => accountCron(f.host, origin);
  const member = await f.account();
  const { session, subscription } = await f.buy(member, "yearly");
  f.paidInvoices.set("pi_oob", subscription.id);
  f.paidBy.set("pi_oob", "out_of_band");
  const closing = await f.account();
  const { subscription: closed } = await f.buy(closing, "monthly");
  f.paidInvoices.set("pi_c_oob", closed.id);
  f.paidBy.set("pi_c_oob", "out_of_band");
  // Stripe holds no billing email, so the acknowledgement cannot go either.
  f.dev.customers.get(session.customer as string)!.email = null;
  const answered = await member.request("/api/billing/withdraw", { method: "POST", body: { subscription: subscription.id } });
  expect(answered.status).toBe(200);
  expect((await closing.request("/api/account/close", { method: "POST", body: { close: true } })).status).toBe(204);
  const [row] = await f.sql<{ id: string; submittedAt: Date }>(`SELECT id, "submittedAt" FROM dormouse_withdrawals`);
  const id = row!.id;

  // Fresh, it is an ordinary failure, naming the invoice and amount for the operator.
  f.time.advanceMilliseconds(6 * 60 * 1000);
  await expect(cron()).rejects.toThrow(AggregateError);
  expect(alerts(f)).toHaveLength(1);
  expect(alerts(f)[0]!.subject).toBe("Dormouse Hosted billing: cron failing");
  expect(alerts(f)[0]!.text).toContain("in_pi_oob (1000 of 1000 usd)");
  expect(alerts(f)[0]!.text).not.toContain("Overdue");

  // A day on, it leads with the overdue withdrawal, its deadline, the closure, and the acknowledgement.
  f.time.advanceMilliseconds(24 * 60 * 60 * 1000);
  await expect(cron()).rejects.toThrow(AggregateError);
  expect(alerts(f)).toHaveLength(2);
  const { subject, text, html } = alerts(f)[1]!;
  expect(subject).toBe("Dormouse Hosted billing: 3 overdue, cron failing");
  const day = (at: Date) => at.toISOString().slice(0, 10);
  const due = day(new Date(row!.submittedAt.getTime() + 14 * 24 * 60 * 60 * 1000));
  const overdue = text.slice(text.indexOf("Overdue:"), text.indexOf("Errors:"));
  expect(overdue).toContain(`Withdrawal ${id}, noticed ${day(row!.submittedAt)}, is unsettled: its refund is due by ${due}`);
  expect(overdue).toContain(`Closure of account ${closing.id}`);
  expect(overdue).toContain(closed.id);
  expect(overdue).toContain(`Withdrawal acknowledgement unsent after a day: withdrawal ${id}`);
  expect(text.indexOf("Overdue:")).toBeLessThan(text.indexOf("Errors:"));
  expect(text.slice(text.indexOf("Errors:"))).toContain(`Notice `);
  expect(html).toMatch(/<h2[^>]*>Overdue<\/h2>/);
});

test("an overdue settlement past the cron's batch is still named", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const old = new Date(f.time.now().getTime() - 2 * 24 * 60 * 60 * 1000);
  // Past one run's batch of 20, least recently tried first: the unsettled one last tried this run is not retried on the next.
  const ids = Array.from({ length: 25 }, (_, n) => `w${n}`);
  for (const id of ids)
    await f.sql(
      `INSERT INTO dormouse_withdrawals (id, "userId", "subscriptionId", plan, "priceId", "contractStartedAt", "submittedAt", "attemptedAt")
      VALUES ($1, 'nobody', $2, 'yearly', 'price_x', $3, $3, $3)`,
      [id, `sub_${id}`, old],
    );
  await expect(accountCron(f.host, origin)).rejects.toThrow(AggregateError);
  const { text } = alerts(f)[0]!;
  for (const id of ids) expect(text).toContain(`Withdrawal ${id}, noticed`);
});

test("the alert carries messages alone, with no secret, card number, or stack", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  // The row's id is any text, so it stands in for an upstream error that quotes these.
  await refusedChange(f, "sk_live_abc*123 rk_test_def whsec_ghi postgres://user:hunter2@db.example/neondb 4242 4242 4242 4242 5555555555554444");
  await expect(accountCron(f.host, origin)).rejects.toThrow(AggregateError);
  const [mail] = alerts(f);
  for (const body of [mail!.text, mail!.html]) {
    for (const leak of ["abc", "rk_test", "whsec_", "hunter2", "4242", "5555", "billing-routes.test", "    at "]) expect(body).not.toContain(leak);
    expect(body).toContain("[secret]");
    expect(body).toContain("[connection url]");
    expect(body).toContain("[number]");
  }

  // What the operator acts on survives; a cause never travels; one message is one line however often it fails.
  const withdrawal = "Withdrawal 123e4567-e89b-12d3-a456-426614174000: paid outside Stripe, invoice in_1234567890123456 (1000 of 1000 usd)";
  const cause = new Error("the cause, sk_live_x", { cause: new Error("hidden") });
  expect(alertLines(new AggregateError([new Error(withdrawal), new Error(withdrawal), new AggregateError([cause])], "ignored")).map((line) => line.text)).toEqual([
    withdrawal,
    "the cause, [secret]",
  ]);
  expect(alertLines(new Error("x".repeat(2000)))[0]!.text.length).toBeLessThanOrEqual(500);
});

test("the cron's alert covers a broken setup and an unreachable database, and billing closed sends nothing", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());

  await accountCron({ ...f.host, setup: () => null }, origin);
  expect(alerts(f)).toEqual([]);

  const broken = {
    ...f.host,
    setup: () => {
      throw new Error("STRIPE_PRICES_FOUNDING names 4 Prices; the published ladder has 5");
    },
  };
  await expect(accountCron(broken, origin)).rejects.toThrow("STRIPE_PRICES_FOUNDING");
  expect(alerts(f).map((mail) => mail.text)).toEqual([expect.stringContaining("STRIPE_PRICES_FOUNDING names 4")]);

  // With no table to read, only the day's first run mails, so the outage still mails once a day.
  const down = { ...f.host, databaseUrl: "postgres://user:hunter2@127.0.0.1:9/none" };
  const midnight = Math.ceil(f.time.now().getTime() / (24 * 60 * 60 * 1000)) * 24 * 60 * 60 * 1000;
  f.time.set(new Date(midnight + 5 * 60 * 1000).toISOString());
  await expect(accountCron(down, origin)).rejects.toThrow();
  expect(alerts(f)).toHaveLength(2);
  expect(alerts(f)[1]!.text).toContain("could not be reached");
  expect(alerts(f)[1]!.text).not.toContain("hunter2");
  f.time.set(new Date(midnight + 15 * 60 * 1000).toISOString());
  await expect(accountCron(down, origin)).rejects.toThrow();
  expect(alerts(f)).toHaveLength(2);
});

test("hosted/README.md's alert exercise fails the cron, and deleting its row clears it", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const [insert, remove] = runbook("Billing alert", { "a founding Price": f.setup.founding[0]! }).split("\n");
  await f.sql(insert!);
  await expect(accountCron(f.host, origin)).rejects.toThrow("1 billing resyncs failed");
  expect(alerts(f)[0]!.text).toContain(refusedLine("alert-test"));
  await f.sql(remove!);
  await accountCron(f.host, origin);
});

test("hosted/README.md's withdrawal by email: the cron ends it, refunds every payment, and acknowledges it, closed account or not", async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const received = "2026-01-01T09:00:00+01:00";
  for (const closedFirst of [false, true]) {
    const member = await f.account();
    const { session, subscription } = await f.buy(member, "yearly");
    const [first, renewal] = [`pi_w_first_${closedFirst}`, `pi_w_renewal_${closedFirst}`];
    f.paidInvoices.set(first, subscription.id);
    f.paidInvoices.set(renewal, subscription.id);
    f.invoiceFacts.set(renewal, { reason: "subscription_cycle", paidAt: new Date(f.time.now().getTime() - 90 * DAY_MS) });
    if (closedFirst) expect((await member.request("/api/account/close", { method: "POST", body: { close: true } })).status).toBe(204);
    const before = f.refunds.length;
    await f.sql(
      runbook("Withdrawal by email or post", {
        "monthly, yearly, or founding": "yearly",
        country: "DE",
        "received at": received,
        "subscription id": subscription.id,
      }),
    );
    const [row] = await f.sql<{ id: string; settledAt: Date | null }>(
      `SELECT id, "settledAt" FROM dormouse_withdrawals WHERE "subscriptionId" = $1`,
      [subscription.id],
    );
    expect(row!.settledAt).toBeNull();
    await accountCron(f.host, origin);

    expect(await f.sql(`SELECT status FROM pgstencil_billing.subscriptions WHERE id = $1`, [subscription.id])).toEqual([
      { status: "canceled" },
    ]);
    expect(f.cancels.filter((cancel) => cancel.subscription === subscription.id)).toHaveLength(1);
    // Every payment, the renewal too; what closing already refunded is not paid twice.
    expect(f.refunds.slice(before).map((refund) => refund.paymentIntent)).toEqual(closedFirst ? [renewal] : [first, renewal]);
    expect(f.refunds.filter((refund) => refund.paymentIntent === first)).toHaveLength(1);
    const [settled] = await f.sql<{ settledAt: Date | null }>(`SELECT "settledAt" FROM dormouse_withdrawals WHERE id = $1`, [row!.id]);
    expect(settled!.settledAt).not.toBeNull();
    const billingEmail = f.dev.customers.get(session.customer as string)!.email;
    const acknowledged = f.email.all().filter((mail) => mail.to[0] === billingEmail && mail.subject.startsWith("We received your withdrawal"));
    expect(acknowledged).toHaveLength(1);
    expect(acknowledged[0]!.text).toContain(`Reference: ${row!.id}`);
    expect(acknowledged[0]!.text).toContain("1 January 2026 at 08:00:00 UTC");
  }
});

test("hosted/README.md's closure by email: the cron refunds what closing owes, and the account is gone", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const member = await f.account();
  const { subscription } = await f.buy(member, "yearly");
  f.paidInvoices.set("pi_hand_close", subscription.id);
  await f.setup.stripe!.subscriptions.cancel(subscription.id, { prorate: false, invoice_now: false });
  await f.deliver();
  const [ended] = await f.sql<{ ended_at: Date | null }>(`SELECT ended_at FROM pgstencil_billing.subscriptions WHERE id = $1`, [subscription.id]);
  expect(ended!.ended_at).not.toBeNull();

  const close = (id: string, subscriptions: string) => f.sql(runbook("Close an account by email", { "account id": id, "subscription ids": subscriptions }));
  await close(member.id, `{${subscription.id}}`);
  expect(await f.sql(`SELECT id FROM "user" WHERE id = $1`, [member.id])).toEqual([]);
  expect(f.refunds).toEqual([]);
  await accountCron(f.host, origin);
  expect(f.refunds).toEqual([{ paymentIntent: "pi_hand_close", withdrawal: null, closure: subscription.id }]);
  const stamped = (id: string) => f.sql<{ settled: boolean }>(`SELECT "settledAt" IS NOT NULL AS settled FROM dormouse_account_closures WHERE "userId" = $1`, [id]);
  expect(await stamped(member.id)).toEqual([{ settled: true }]);

  // An account with no subscription closes settled, with nothing for the cron to do.
  const free = await f.account();
  await close(free.id, "{}");
  expect(await f.sql(`SELECT id FROM "user" WHERE id = $1`, [free.id])).toEqual([]);
  expect(await stamped(free.id)).toEqual([{ settled: true }]);
});

test("hosted/README.md's cancellation by hand keeps access through the period and stops renewal notices", async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.close);
  const member = await f.account();
  const { subscription } = await f.buy(member, "yearly");
  await f.send(f.dev.transition(subscription.id, "cancel-at-period-end"));
  const lookup = runbook("Find and verify the customer", {
    "customer id": (await f.sql<{ customer_id: string }>(`SELECT customer_id FROM pgstencil_billing.accounts WHERE owner_id = $1`, [member.id]))[0]!.customer_id,
  });
  expect(await f.sql(lookup)).toMatchObject([{ owner_id: member.id, id: subscription.id, status: "active", cancel_at_period_end: true }]);
  expect(await member.summary()).toMatchObject({ plan: "yearly", active: true, renews: false, entitled: true });
});

test("a notice goes out from support, not the sign-in sender", async () => {
  const sent = vi.fn(async () => new Response(JSON.stringify({ ErrorCode: 0 })));
  vi.stubGlobal("fetch", sent);
  try {
    await noticeMail("token").send({ from: "ignored@example.test", to: ["buyer@example.test"], subject: "s", text: "t", html: "<p>t</p>" });
  } finally {
    vi.unstubAllGlobals();
  }
  const [, init] = sent.mock.calls[0] as unknown as [string, RequestInit];
  expect(JSON.parse(init.body as string).From).toBe(`Dormouse Hosted <${SUPPORT_EMAIL}>`);
});
