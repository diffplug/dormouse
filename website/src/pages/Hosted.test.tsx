/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The page's own chrome is checked elsewhere (website/src/lib/docs-rail.test.tsx);
// mounting it here only needs the layout to render its children.
vi.mock("../components/SiteHeader", () => ({ default: () => <header />, STATIC_PAGE_HEADER_STYLE: {} }));
vi.mock("dormouse-lib/site/DocsThemeControl", () => ({ default: () => null }));
vi.mock("dormouse-lib/site/docs-paint", () => ({ useDocsThemedBody: () => {}, DOCS_HEADER_STYLE: {}, DOCS_PAINT_PROFILE: {} }));
const analytics = vi.hoisted(() => ({ trackPageview: vi.fn(), trackEvent: vi.fn() }));
vi.mock("../lib/site-analytics", () => analytics);
// Not the real cap, so the page is seen to state the enforced constant.
vi.mock("../../../hosted/server/policy-constants", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../hosted/server/policy-constants")>(),
  VOICE_DAILY_CAP: 321,
}));

const { default: Hosted } = await import("./Hosted");
const { applyTheme } = await import("dormouse-lib/lib/themes/apply");
const { getBundledThemes } = await import("dormouse-lib/lib/themes/store");
const { COHORT_ENDPOINT, MAX_SHOWN_FOUNDERS } = await import("dormouse-lib/site/hosted-cohorts");
const {
  CHECKOUT_PAGE,
  FOUNDING_COHORTS_CLOSED,
  FOUNDING_COHORT_SIZE,
  FOUNDING_LADDER,
  HOSTED_MONTHLY,
  HOSTED_YEARLY,
  LIST_ANNUAL,
  foundingTier,
  tiersOnSale,
} = await import("dormouse-lib/site/hosted-pricing");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;
let container: HTMLDivElement | null = null;

/** Mounts the page with `fetch` answering the seat endpoint however `respond` says. */
async function mount(respond: (url: string) => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => respond(String(input))));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<Hosted />);
  });
  return container;
}

const buyLinks = (el: HTMLElement) =>
  [...el.querySelectorAll('a[aria-label^="Buy "]')] as HTMLAnchorElement[];

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
  analytics.trackPageview.mockClear();
  analytics.trackEvent.mockClear();
});

describe("what the Hosted page prerenders", () => {
  let markup = "";
  beforeEach(() => {
    // `renderToString`, the renderer the prerender itself uses, minus the
    // `<!-- -->` markers it puts between adjacent text nodes: this asserts on
    // the HTML that actually ships, not on a tidier rendering of it.
    markup = renderToString(<Hosted />).replace(/<!-- -->/g, "");
  });

  it("shows Free, Hosted, and Founding, in that order", () => {
    // A plan's heading opens with its name; the lead card's carries a sparkle after it.
    const order = ["Free", "Hosted", "Founding"].map((name) => markup.search(new RegExp(`<h3[^>]*>${name}<`)));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(markup).toContain("$0");
  });

  it("prerenders Hosted monthly, with yearly one toggle away", () => {
    expect(markup).toContain(`$${HOSTED_MONTHLY.price}`);
    expect(markup).toContain('aria-label="Buy Hosted monthly"');
    expect(markup).not.toContain('aria-label="Buy Hosted yearly"');
    expect(markup).toMatch(/aria-pressed="true"[^>]*>Monthly</);
  });

  it("strikes the list price the founding ladder is read against", () => {
    // A screen reader skips the strike, so the struck price says what it is.
    expect(markup).toMatch(new RegExp(`<s [^>]*><span class="sr-only">regular price </span>\\$${LIST_ANNUAL}</s>`));
    expect(markup).toContain(`$${foundingTier().price}`);
  });

  it("describes both grants as live, never upcoming", () => {
    // docs/specs/pricing.md -> The Hosted page: the boundary notice's pending
    // review is the one qualifier, and it is about the review, not the service.
    expect(markup).not.toMatch(/coming soon|once it ships|when it ships|ships after|not (open )?yet|will run|design target/i);
  });

  it("states the voice cap the voice Worker enforces", () => {
    expect(markup).toContain("Natural Voice allows 321 requests per subscriber per UTC day");
  });

  it("states the refund beside every buy button", () => {
    const buys = markup.match(/aria-label="Buy [^"]+"/g) ?? [];
    expect(buys).toHaveLength(2);
    expect(markup.match(/30-day refund/g)).toHaveLength(buys.length);
  });

  it("shows no counter and no founders until they are fetched", () => {
    // A prerendered count would be stale the moment a seat sold, and the
    // provider is not consulted at build time at all.
    expect(markup).not.toMatch(/seats left/);
    expect(markup).not.toMatch(/founders? so far/);
  });

  it("carries the FAQ as text, not as script", () => {
    for (const phrase of [
      "Refunds and cancellation?",
      "Are there usage limits?",
      "Who appears in the founders row?",
      "What if Dormouse Hosted shuts down?",
      "Do you sell team or enterprise plans?",
      "FSL-1.1-MIT",
    ]) {
      expect(markup).toContain(phrase);
    }
  });

  it("describes the account service and links its account app, privacy policy, and terms", () => {
    // docs/specs/website-docs.md -> `/hosted`.
    expect(markup).toContain("What is a Hosted account?");
    for (const href of ['href="https://hosted.dormouse.sh"', 'href="/privacy/"', 'href="/terms/"']) {
      expect(markup).toContain(href);
    }
  });

  it("republishes each paid plan's current price as an Offer", () => {
    const script = /<script type="application\/ld\+json">(.*?)<\/script>/s.exec(markup);
    expect(script).not.toBeNull();
    const data = JSON.parse(script![1].replace(/\\u003c/g, "<"));
    expect(data["@type"]).toBe("Product");
    expect(data.offers.map((offer: { name: string; price: string }) => [offer.name, offer.price]))
      .toEqual(tiersOnSale().map((tier) => [tier.name, String(tier.price)]));
    for (const offer of data.offers) expect(offer.availability).toBe("https://schema.org/InStock");
  });
});

describe("the Hosted card's billing toggle", () => {
  it("switches price and buy target in place", async () => {
    const el = await mount(async () => new Response("{}", { status: 404 }));
    const yearly = [...el.querySelectorAll("button")].find((b) => b.textContent === "Yearly")!;
    await act(async () => {
      yearly.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(yearly.getAttribute("aria-pressed")).toBe("true");
    expect(el.querySelector('[aria-label="Buy Hosted yearly"]')).not.toBeNull();
    expect(el.querySelector('[aria-label="Buy Hosted monthly"]')).toBeNull();
    expect(el.textContent).toContain(`$${HOSTED_YEARLY.price}/year`);
  });
});

describe("a visit's ref", () => {
  it("comes off the address bar on arrival, leaving the rest of the URL", async () => {
    for (const [arrived, left] of [
      ["/hosted/?ref=settings-voice#pricing", "/hosted/#pricing"],
      ["/hosted/?a=1&ref=someone%40example.test", "/hosted/?a=1"],
      ["/hosted/#pricing", "/hosted/#pricing"],
    ]) {
      history.replaceState(null, "", arrived);
      await mount(async () => new Response("{}", { status: 404 }));
      expect(location.pathname + location.search + location.hash).toBe(left);
      act(() => root?.unmount());
      container?.remove();
      root = null;
    }
  });

  it("goes onto the page's one pageview, an unlisted value as other", async () => {
    for (const [arrived, ref] of [
      ["/hosted/?ref=settings-voice#pricing", "settings-voice"],
      ["/hosted/?ref=someone%40example.test", "other"],
      ["/hosted/", null],
    ]) {
      history.replaceState(null, "", arrived);
      await mount(async () => new Response("{}", { status: 404 }));
      expect(analytics.trackPageview.mock.calls).toEqual([[ref]]);
      analytics.trackPageview.mockClear();
      act(() => root?.unmount());
      container?.remove();
      root = null;
    }
  });
});

/** Mounts the page with the cohort endpoint answering `body`. */
const mountCohort = (body: unknown) =>
  mount(async (url) => {
    expect(url).toBe(COHORT_ENDPOINT);
    return new Response(JSON.stringify(body), { status: 200 });
  });

describe("the founding card's live half", () => {
  it("fills in the seats left after hydration, and draws them", async () => {
    const el = await mountCohort({ cohort: FOUNDING_COHORTS_CLOSED, seatsLeft: 73 });
    // The count reads into the price beside it, in place of the prerendered lock line.
    expect(el.textContent).toContain(`73 of ${FOUNDING_COHORT_SIZE} seats left atregular price $${foundingTier().listPrice}$${foundingTier().price}/year`);
    expect(el.textContent).not.toContain("Your price, locked");
    const seats = [...(el.querySelector(`[aria-label="${FOUNDING_COHORT_SIZE - 73} of ${FOUNDING_COHORT_SIZE} seats sold"]`)?.children ?? [])];
    expect(seats).toHaveLength(FOUNDING_COHORT_SIZE);
    expect(seats.filter((seat) => seat.className.includes("--color-caramel"))).toHaveLength(FOUNDING_COHORT_SIZE - 73);
  });

  it("shows the open cohort's price and seats, though a cohort closed since this deploy", async () => {
    const open = FOUNDING_COHORTS_CLOSED + 1;
    const el = await mountCohort({ cohort: open, seatsLeft: 73 });
    expect(el.textContent).toContain(`73 of ${FOUNDING_COHORT_SIZE} seats left atregular price $${LIST_ANNUAL}$${FOUNDING_LADDER[open]}/year`);
  });

  it("keeps the prerendered price, and shows no seats, without a cohort on the ladder", async () => {
    for (const cohort of [undefined, String(FOUNDING_COHORTS_CLOSED + 1), FOUNDING_LADDER.length]) {
      const el = await mountCohort({ cohort, seatsLeft: 73, founders: { total: 27, shown: [] } });
      expect(el.textContent, String(cohort)).not.toContain("seats left");
      expect(el.textContent, String(cohort)).toContain(`$${foundingTier().price}/year`);
      expect(el.querySelector('[aria-label="27 founders so far"]'), String(cohort)).not.toBeNull();
      act(() => root?.unmount());
      container?.remove();
      root = null;
    }
  });

  it("draws opted-in founders, then +N for everyone else", async () => {
    const el = await mountCohort({
      founders: { total: 12, shown: [{ name: "AL", avatar: "/api/hosted/founders/ada.png" }, { name: "KS" }] },
    });
    const row = el.querySelector('[aria-label="12 founders so far"]');
    expect(row).not.toBeNull();
    expect(row!.querySelector("img")?.getAttribute("src")).toBe("/api/hosted/founders/ada.png");
    expect(row!.textContent).toBe("KS+10");
    // Initials only: no name in a tooltip.
    expect(row!.querySelector("[title]")).toBeNull();
  });

  it("drops a label longer than three characters, so no name reaches the row", async () => {
    const el = await mountCohort({ founders: { total: 2, shown: [{ name: "Ada Lovelace" }, { name: "🐭M" }] } });
    expect(el.querySelector('[aria-label="2 founders so far"]')!.textContent).toBe("🐭M+1");
  });

  it("never hotlinks an avatar from another origin", async () => {
    // docs/specs/pricing.md -> The Hosted page: avatars come from this origin.
    const el = await mountCohort({
      founders: {
        total: 3,
        shown: [
          { name: "GH", avatar: "https://avatars.githubusercontent.com/u/1" },
          { name: "PR", avatar: "//lh3.googleusercontent.com/a" },
          { name: "BA", avatar: "/\\evil.example/a.png" },
        ],
      },
    });
    // The row's own images: the buy buttons' peeking dormice are the page's.
    const row = el.querySelector('[aria-label="3 founders so far"]')!;
    expect(row.querySelectorAll("img")).toHaveLength(0);
    expect(row.textContent).toBe("GHPRBA");
  });

  it.each([
    "/\t/evil.example/avatar.png",
    "/\n/evil.example/avatar.png",
    "/\r\\evil.example/avatar.png",
  ])("rejects avatar paths that normalize to another origin: %j", async (avatar) => {
    expect(new URL(avatar, "https://dormouse.sh").origin).toBe("https://evil.example");
    const el = await mountCohort({ founders: { total: 1, shown: [{ name: "AL", avatar }] } });
    const row = el.querySelector('[aria-label="1 founder so far"]')!;
    expect(row.querySelectorAll("img")).toHaveLength(0);
    expect(row.textContent).toBe("AL");
  });

  it("caps the row and folds the rest into +N", async () => {
    const shown = Array.from({ length: MAX_SHOWN_FOUNDERS + 5 }, (_, i) => ({ name: `F${i}` }));
    const el = await mountCohort({ founders: { total: 200, shown } });
    const row = el.querySelector('[aria-label="200 founders so far"]')!;
    expect(row.children).toHaveLength(MAX_SHOWN_FOUNDERS + 1);
    expect(row.textContent).toContain(`+${200 - MAX_SHOWN_FOUNDERS}`);
  });

  it("renders the card without either when the provider is unreachable", async () => {
    const el = await mount(async () => {
      throw new Error("ECONNREFUSED");
    });
    expect(el.textContent).not.toContain("seats left");
    expect(el.textContent).not.toMatch(/founders? so far/);
    // The prices are prerendered, so an outage costs the page nothing it sells.
    expect(el.textContent).toContain(`$${foundingTier().price}`);
    expect(buyLinks(el)).toHaveLength(2);
  });

  it("ignores a body that is not a whole count", async () => {
    const el = await mountCohort({ seatsLeft: "lots", founders: { total: -1, shown: [] } });
    expect(el.textContent).not.toContain("seats left");
    expect(el.querySelector("[aria-label$='so far']")).toBeNull();
  });
});

describe("the buy buttons", () => {
  it("link to the account's checkout carrying the visit's ref, and count the click", async () => {
    history.replaceState(null, "", "/hosted/?ref=settings-voice");
    const el = await mount(async () => new Response("{}", { status: 404 }));
    const links = buyLinks(el);
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      `${CHECKOUT_PAGE}?plan=monthly&ref=settings-voice`,
      `${CHECKOUT_PAGE}?plan=founding&ref=settings-voice`,
    ]);
    links[0]!.addEventListener("click", (event) => event.preventDefault());
    await act(async () => {
      links[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(analytics.trackEvent.mock.calls).toEqual([[{ name: "hosted plan clicked", plan: "monthly" }]]);
  });

  it("link without a ref when the visit had none", async () => {
    history.replaceState(null, "", "/hosted/");
    const el = await mount(async () => new Response("{}", { status: 404 }));
    const yearly = [...el.querySelectorAll("button")].find((b) => b.textContent === "Yearly")!;
    await act(async () => {
      yearly.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(el.querySelector('a[aria-label="Buy Hosted yearly"]')?.getAttribute("href")).toBe(`${CHECKOUT_PAGE}?plan=yearly`);
  });

  it("carry the reader's theme, which checkout's origin cannot read", async () => {
    const el = await mount(async () => new Response("{}", { status: 404 }));
    const [dark, light] = ["dark", "light"].map((type) => getBundledThemes().find((theme) => theme.type === type)!);
    for (const theme of [dark!, light!]) {
      act(() => applyTheme(theme));
      for (const link of buyLinks(el)) expect(new URL(link.href).searchParams.get("theme")).toBe(theme.id);
    }
  });
});
