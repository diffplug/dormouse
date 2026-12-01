/**
 * The plan cards: Free, then Hosted, then Founding, as `/hosted#pricing`
 * shows them and Hosted's `/enroll` sells them to an account with no plan.
 *
 * See docs/specs/pricing.md -> Plan cards.
 */
import { useState, type CSSProperties, type ReactNode } from "react";
import { CheckIcon, SparkleIcon } from "@phosphor-icons/react";
import {
  ACCENT_TEXT_CLASS,
  ACTION_CLASS,
  CARD_CLASS,
  CARD_MUTED_TEXT_CLASS,
  DASHED_ROW_CLASS,
  LINK_CLASS,
  siteButton,
} from "dormouse-lib/site/docs-tokens";
import tinyIconUrl from "../assets/icon-tiny-dark.png";
import type { Cohort, Founder, Founders } from "../lib/hosted-cohorts";
import {
  FOUNDING_COHORT_SIZE,
  HOSTED_MONTHLY,
  HOSTED_YEARLY,
  YEARLY_SAVING,
  foundingTier,
  type Tier,
} from "../lib/hosted-pricing";
import { POCKET_PLAYGROUND_PATH } from "../lib/playground-routing";
import { sitePath } from "../lib/site-meta";

/** What a plan buys, one ticked line each. */
function Includes({ items }: { items: ReactNode[] }) {
  return (
    <ul className="mt-4 text-sm">
      {items.map((item, i) => (
        <li
          key={i}
          className={`flex gap-2.5 py-2 leading-snug ${DASHED_ROW_CLASS}`}
        >
          <CheckIcon
            size={16}
            weight="bold"
            className={`mt-0.5 shrink-0 ${ACCENT_TEXT_CLASS}`}
            aria-hidden="true"
          />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * One plan, as a card in the row.
 *
 * The slots above and below the price are reserved on every card, but only
 * while the cards are a row: side by side, the three prices and the three
 * buttons each sit on one line; stacked, a reserve would be a blank gap.
 *
 * The lead card is the same size as the others, set apart by the caramel
 * edge `founding-glow` draws (site.css) and a sparkle beside its name.
 */
function PlanCard({
  name,
  lead = false,
  above,
  price,
  below,
  children,
  action,
  footnote,
}: {
  name: string;
  lead?: boolean;
  above?: ReactNode;
  price: ReactNode;
  below: ReactNode;
  children: ReactNode;
  action: ReactNode;
  footnote: string;
}) {
  return (
    <div className={`flex flex-col ${lead ? "founding-glow rounded-xl p-5 sm:p-6" : CARD_CLASS}`}>
      <h3 className="flex items-center gap-2 font-display text-2xl leading-none">
        {name}
        {lead ? <SparkleIcon size={20} weight="fill" aria-hidden="true" className="text-[var(--color-caramel)]" /> : null}
      </h3>
      <div className="mt-4 flex items-center @2xl:min-h-15">{above}</div>
      <p className="mt-3 flex flex-wrap items-baseline gap-x-2">{price}</p>
      <div className={`mt-1 text-sm @2xl:min-h-5 ${CARD_MUTED_TEXT_CLASS}`}>{below}</div>
      {children}
      {/* `mt-auto` lines the three buttons up however tall the cards run. */}
      <div className="mt-auto pt-5">
        {action}
        <p className={`mt-2 text-center text-sm ${CARD_MUTED_TEXT_CLASS}`}>{footnote}</p>
      </div>
    </div>
  );
}

function Price({ tier }: { tier: Pick<Tier, "price" | "per" | "listPrice"> }) {
  return (
    <>
      {tier.listPrice ? (
        <s className={`font-display text-2xl ${CARD_MUTED_TEXT_CLASS}`}>${tier.listPrice}</s>
      ) : null}
      <span className="font-display text-5xl leading-none">${tier.price}</span>
      {tier.per ? <span className={CARD_MUTED_TEXT_CLASS}>{tier.per}</span> : null}
    </>
  );
}

/** What a buy button does: `onBuy` on the click, then on to `href`, where there is one. */
export type Buy = { onBuy: (tier: Tier) => void; href: (tier: Tier) => string | null };

/**
 * The homepage download buttons' peek (`DownloadButton` in
 * website/src/pages/Home.tsx): on hover or focus the face tips on one top
 * corner and a dormouse looks out from behind the other. `dance` is the
 * founding button's: the face stays level and two dormice come up, one at
 * each corner, and dance (`dormouse-dance` in lib/src/site/site.css) while
 * the pointer stays. The face is painted opaque in the card's own tint, so a
 * mouse stays hidden until it peeks; all of it holds still for readers who
 * ask for less motion.
 */
const LIFT = "group-hover:-translate-y-4 group-focus-visible:-translate-y-4";
// Over a level face the dancers rise further, so their heads clear the edge, not just their ears.
const DANCE = "group-hover:-translate-y-6 group-focus-visible:-translate-y-6 group-hover:animate-[dormouse-dance_0.6s_ease-in-out_infinite] motion-reduce:group-hover:animate-none";
const AT_LEFT = "left-3 -rotate-6 group-hover:-rotate-12 group-focus-visible:-rotate-12 motion-reduce:group-hover:-rotate-6 motion-reduce:group-focus-visible:-rotate-6";
const AT_RIGHT = "right-3 rotate-6 group-hover:rotate-12 group-focus-visible:rotate-12 motion-reduce:group-hover:rotate-6 motion-reduce:group-focus-visible:rotate-6";
/** The founding button's chorus line: shoulder to shoulder across its top, each a beat behind its neighbour, so a wave runs along it. */
const DANCERS = 12;
type Mouse = { className: string; style?: CSSProperties };
const PEEK: Record<"left" | "right" | "dance", { face: string; mice: Mouse[] }> = {
  left: { face: "origin-top-right group-hover:-rotate-[1.5deg] group-focus-visible:-rotate-[1.5deg]", mice: [{ className: `${AT_LEFT} ${LIFT}` }] },
  right: { face: "origin-top-left group-hover:rotate-2 group-focus-visible:rotate-2", mice: [{ className: `${AT_RIGHT} ${LIFT}` }] },
  dance: {
    face: "",
    mice: Array.from({ length: DANCERS }, (_, i) => ({
      className: DANCE,
      style: { left: `calc(${i} * (100% - 1.5rem) / ${DANCERS - 1})`, animationDelay: `${(i - DANCERS) * 0.06}s` },
    })),
  },
};
const PEEK_EASE = "transition-transform duration-200 ease-[cubic-bezier(0.25,1,0.5,1)] motion-reduce:transition-none";

/** The class for a link or button that holds a {@link Peek}. */
const PEEK_HOST_CLASS =
  "group relative isolate block w-full rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--docs-accent)]";

/** A button face with its dormice behind it, inside a {@link PEEK_HOST_CLASS} link or button. */
function Peek({ peek, button, children }: { peek: keyof typeof PEEK; button: string; children: ReactNode }) {
  return (
    <>
      {PEEK[peek].mice.map((mouse, i) => (
        <img
          key={i}
          src={tinyIconUrl}
          alt=""
          aria-hidden="true"
          className={`pointer-events-none absolute top-1.5 z-0 size-6 ${PEEK_EASE} motion-reduce:group-hover:translate-y-0 motion-reduce:group-focus-visible:translate-y-0 ${mouse.className}`}
          style={mouse.style}
        />
      ))}
      <span
        className={`relative z-10 block rounded-md bg-[color-mix(in_srgb,var(--color-text)_4%,var(--color-bg))] ${PEEK_EASE} motion-reduce:group-hover:rotate-0 motion-reduce:group-focus-visible:rotate-0 ${PEEK[peek].face}`}
      >
        <span className={button}>{children}</span>
      </span>
    </>
  );
}

/**
 * "Buy" plus what it buys on the label a screen reader reads, since it hears
 * the buttons out of their cards. A link once checkout is open.
 */
function BuyButton({ tier, label, buy, lead = false, peek }: { tier: Tier; label: string; buy: Buy; lead?: boolean; peek: keyof typeof PEEK }) {
  const href = buy.href(tier);
  const face = <Peek peek={peek} button={lead ? siteButton({ tone: "primary" }) : ACTION_CLASS}>{label}</Peek>;
  return href ? (
    <a href={href} onClick={() => buy.onBuy(tier)} aria-label={`Buy ${tier.name}`} className={PEEK_HOST_CLASS}>
      {face}
    </a>
  ) : (
    <button type="button" onClick={() => buy.onBuy(tier)} aria-label={`Buy ${tier.name}`} className={PEEK_HOST_CLASS}>
      {face}
    </button>
  );
}

function BillingToggle({ yearly, onChange }: { yearly: boolean; onChange: (yearly: boolean) => void }) {
  const options = [
    { label: "Monthly", value: false },
    { label: "Yearly", value: true },
  ];
  return (
    <div
      role="group"
      aria-label="Billing period"
      className="inline-flex rounded-lg border border-[var(--color-text)]/15 p-0.5 text-sm"
    >
      {options.map(({ label, value }) => (
        <button
          key={label}
          type="button"
          aria-pressed={yearly === value}
          onClick={() => onChange(value)}
          className={`min-h-9 rounded-md px-4 font-display focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--docs-accent)] ${
            yearly === value ? "bg-[var(--color-text)]/15" : CARD_MUTED_TEXT_CLASS
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

const AVATAR_CLASS = "-ml-1.5 size-7 shrink-0 rounded-full ring-2 ring-[var(--color-bg)]";

function FounderAvatar({ founder }: { founder: Founder }) {
  // A proxied image can still 404 after its founder opts out; the initial
  // keeps their place in the row rather than leaving a broken-image glyph.
  const [broken, setBroken] = useState(false);
  if (founder.avatar && !broken) {
    return (
      <img
        src={founder.avatar}
        alt=""
        title={founder.name}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
        className={`${AVATAR_CLASS} bg-[var(--color-text)]/10 object-cover`}
      />
    );
  }
  return (
    <span
      title={founder.name}
      aria-hidden="true"
      className={`${AVATAR_CLASS} inline-flex items-center justify-center bg-[var(--color-text)]/15 font-display text-xs`}
    >
      {founder.name.charAt(0).toUpperCase()}
    </span>
  );
}

/**
 * The founders who opted in at checkout, then `+N` for everyone else.
 *
 * Absent until the endpoint answers, and absent for good when it cannot: an
 * empty row would read as "nobody has bought", which is a claim, not a gap.
 */
function FoundersRow({ founders }: { founders: Founders | null }) {
  if (!founders) return null;
  const rest = founders.total - founders.shown.length;
  return (
    <div
      role="img"
      aria-label={`${founders.total} ${founders.total === 1 ? "founder" : "founders"} so far`}
      className="mt-4 flex flex-wrap gap-y-1.5 pl-1.5"
    >
      {founders.shown.map((founder, i) => (
        <FounderAvatar key={i} founder={founder} />
      ))}
      {rest > 0 ? (
        <span
          className={`${AVATAR_CLASS} inline-flex w-auto min-w-7 items-center justify-center bg-[var(--color-text)] px-1.5 font-display text-[11px] text-[var(--color-bg)]`}
        >
          +{rest}
        </span>
      ) : null}
    </div>
  );
}

/** A link to a page of this site; from another origin (`site`), absolute and in a new tab. */
type SiteLink = (path: string) => { href: string; target?: string; rel?: string };

function FreeCard({ to, action, footnote }: { to: SiteLink; action: ReactNode; footnote: string }) {
  return (
    <PlanCard
      name="Free"
      above={
        <p className="text-sm leading-snug">
          The whole terminal is <span className="whitespace-nowrap">FSL-1.1-MIT</span>,{" "}
          <a
            href="https://github.com/diffplug/dormouse"
            className={LINK_CLASS}
            target="_blank"
            rel="noopener noreferrer"
          >
            easy to fork
          </a>
        </p>
      }
      price={<span className="font-display text-5xl leading-none">$0</span>}
      below="Forever. No account, no card."
      action={action}
      footnote={footnote}
    >
      <Includes
        items={[
          <>
            <a {...to(POCKET_PLAYGROUND_PATH)} className={LINK_CLASS}>Pocket</a> and push
            notifications on your phone with a{" "}
            <a {...to("/self-host")} className={LINK_CLASS}>self-hosted Relay</a>
          </>,
          "Spoken alarms in your system voice",
          "No network connection until you turn one on",
        ]}
      />
    </PlanCard>
  );
}

function HostedCard({ to, buy }: { to: SiteLink; buy: Buy }) {
  // Monthly is the prerendered default: it is the reference price every other
  // number on the page is read against.
  const [yearly, setYearly] = useState(false);
  const tier = yearly ? HOSTED_YEARLY : HOSTED_MONTHLY;
  return (
    <PlanCard
      name="Hosted"
      above={<BillingToggle yearly={yearly} onChange={setYearly} />}
      price={<Price tier={tier} />}
      below={
        yearly
          ? "Two months free against monthly"
          : `Save $${YEARLY_SAVING} by paying yearly`
      }
      action={<BuyButton tier={tier} label="Get Hosted" buy={buy} peek="right" />}
      footnote="30-day refund"
    >
      <Includes
        items={[
          <>
            <a {...to(POCKET_PLAYGROUND_PATH)} className={LINK_CLASS}>Pocket</a> and push
            notifications on your phone — we’ll run the server for you
          </>,
          "High-quality natural speech synthesis",
          "One account for your whole personal fleet of machines",
        ]}
      />
    </PlanCard>
  );
}

/**
 * The open cohort's seats, one square each, the sold ones filled. Live only:
 * absent until the endpoint answers for this cohort, as the count is.
 */
function SeatMap({ seatsLeft }: { seatsLeft: number }) {
  const sold = FOUNDING_COHORT_SIZE - seatsLeft;
  return (
    <div
      role="img"
      aria-label={`${sold} of ${FOUNDING_COHORT_SIZE} seats sold`}
      className="mt-4 grid grid-cols-[repeat(20,minmax(0,1fr))] gap-[3px]"
    >
      {Array.from({ length: FOUNDING_COHORT_SIZE }, (_, i) => (
        <span
          key={i}
          className={`aspect-square rounded-[2px] ${i < sold ? "bg-[var(--color-caramel)]" : "bg-[var(--color-text)]/15"}`}
        />
      ))}
    </div>
  );
}

function FoundingCard({ tier, cohort, buy }: { tier: Tier; cohort: Cohort; buy: Buy }) {
  return (
    <PlanCard
      name="Founding"
      lead
      // The live count reads into the price beside it: "63 of 100 seats left at $100 $50 /year".
      above={
        <p className="font-display text-base leading-snug text-balance">
          {cohort.seatsLeft !== null
            ? `${cohort.seatsLeft} of ${FOUNDING_COHORT_SIZE} seats left at`
            : "Your price, locked"}
        </p>
      }
      price={<Price tier={tier} />}
      below="For as long as you stay subscribed"
      action={<BuyButton tier={tier} label="Become a founder" buy={buy} lead peek="dance" />}
      footnote="30-day refund"
    >
      <Includes
        items={[
          "Everything in Hosted",
          "An optional place in the founders row",
        ]}
      />
      {cohort.seatsLeft !== null ? <SeatMap seatsLeft={cohort.seatsLeft} /> : null}
      <FoundersRow founders={cohort.founders} />
    </PlanCard>
  );
}

/**
 * Free, then Hosted, then Founding: side by side once their container is
 * `@2xl`, stacked in the same order below it.
 */
export function PlanCards({
  cohort,
  buy,
  founding = foundingTier(),
  free,
  site = "",
}: {
  cohort: Cohort;
  buy: Buy;
  /** Founding at the price it sells at; null leaves its card out. */
  founding?: Tier | null;
  /** The Free card's button, to a page of the site, and the line under it; the download by default. */
  free?: { label: string; path: string; footnote: string };
  /** The site's origin, for cards shown on another one. */
  site?: string;
}) {
  const to: SiteLink = (path) =>
    site ? { href: site + sitePath(path), target: "_blank", rel: "noopener" } : { href: sitePath(path) };
  return (
    <div className="@container">
      <div className={`grid gap-4 ${founding ? "@2xl:grid-cols-3" : "@2xl:grid-cols-2"}`}>
        <FreeCard
          to={to}
          action={
            free ? (
              <a {...to(free.path)} className={PEEK_HOST_CLASS}><Peek peek="left" button={ACTION_CLASS}>{free.label}</Peek></a>
            ) : (
              <a href={`${sitePath("/")}#download`} className={PEEK_HOST_CLASS}><Peek peek="left" button={ACTION_CLASS}>Download</Peek></a>
            )
          }
          footnote={free?.footnote ?? "Win/Mac/Linux or VS Code"}
        />
        <HostedCard to={to} buy={buy} />
        {founding && <FoundingCard tier={founding} cohort={cohort} buy={buy} />}
      </div>
    </div>
  );
}
