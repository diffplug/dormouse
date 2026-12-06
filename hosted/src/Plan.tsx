import { SparkleIcon, UserIcon } from "@phosphor-icons/react";
import { useEffect, useState, type FocusEvent, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { CARD_BASE_CLASS, CARD_CLASS, CARD_MUTED_TEXT_CLASS, LINK_CLASS } from "dormouse-lib/site/docs-tokens";
import { FOUNDER_INITIALS_MAX, TERMS_VERSION, initialsOf, isFounderInitials, termsArchiveUrl } from "../server/policy-constants";
import { truncateText } from "dormouse-lib/lib/osc-sanitize";
import { canonicalUrl } from "../../website/src/lib/site-meta.ts";
import { PLAN_NAMES, planInterval } from "../../website/src/lib/hosted-pricing.ts";
import type { BillingSummary } from "../server/billing-summary";
import { refundWindow } from "../server/disclosure";
import { day } from "./billing";
import { BUTTON_CLASS, CHECK_CLASS, HELP_CLASS, INPUT_CLASS, LABEL_CLASS } from "./classes";
import { Facts, ModelForm, SupportLink } from "./Withdrawal";

/** The plan's name and, when it has one, its price per interval. */
export function planLabel(billing: BillingSummary & { plan: NonNullable<BillingSummary["plan"]> }): string {
  return `${PLAN_NAMES[billing.plan]}${billing.price ? ` · $${billing.price}/${planInterval(billing.plan)}` : ""}`;
}

/**
 * The held plan's state in one sentence. A lapsed plan with `entitled` still
 * true can only be the `ADMIN_EMAIL` comp (hosted/server/entitlement.ts).
 */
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
 * shown may always leave. The row draws the account's profile picture, or
 * initials when it has none or the founder asks for them; the initials
 * start from the account's name. Each change saves as it is made: a tick, or
 * typed initials once focus leaves the card (a tick carries them too).
 */
export function FoundersOptIn({
  billing,
  defaultName,
  busy,
  onJoin,
  onLeave,
}: {
  billing: BillingSummary;
  /** The account's own name, whose initials are offered. */
  defaultName: string;
  busy: string;
  onJoin: (name: string, useInitials: boolean) => void;
  onLeave: () => void;
}) {
  const { offered, name: shownAs, picture, useInitials: heldInitials } = billing.founder;
  const [shown, setShown] = useState(shownAs !== null);
  const [useInitials, setUseInitials] = useState(heldInitials);
  const [initials, setInitials] = useState(() => {
    // A picture founder's stored fallback is no initials they chose.
    if (shownAs !== null && shownAs !== FALLBACK_INITIALS) return shownAs;
    const offer = initialsOf(defaultName);
    return isFounderInitials(offer) ? offer : "";
  });
  const saving = busy === "founder";
  // Once a save settles, the boxes show what the server holds, so a failed
  // join unticks them again. A tick waiting on usable initials has saved nothing.
  useEffect(() => {
    if (saving) return;
    setShown(shownAs !== null);
    setUseInitials(heldInitials);
  }, [saving, shownAs, heldInitials]);
  if (!offered && shownAs === null) return null;
  // Without a picture the row always draws initials.
  const drawsInitials = !picture || useInitials;
  const typed = initials.trim();
  const usable = isFounderInitials(typed);
  const valid = !shown || !drawsInitials || usable;
  function save(nextShown: boolean, nextInitials: boolean) {
    if (busy) return;
    if (!nextShown) {
      if (shownAs !== null) onLeave();
      return;
    }
    if (!usable && (!picture || nextInitials)) return;
    // Behind a picture the initials only stand in should it fail to load, so a placeholder does.
    const name = usable ? typed : FALLBACK_INITIALS;
    if (shownAs === null || name !== shownAs || nextInitials !== heldInitials) onJoin(name, nextInitials);
  }
  function tick(checked: boolean) {
    setShown(checked);
    save(checked, useInitials);
  }
  function tickInitials(checked: boolean) {
    setUseInitials(checked);
    save(true, checked);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    save(shown, useInitials);
  }
  function blur(event: FocusEvent<HTMLFormElement>) {
    // Typed initials save once focus leaves the card, so a box tabbed to
    // first can still carry them in its own tick. Without the field there are none.
    if (shown && drawsInitials && !event.currentTarget.contains(event.relatedTarget)) save(shown, useInitials);
  }
  function keepFieldFocus(event: MouseEvent) {
    // A press on a box or its label would blur the field with no relatedTarget
    // (labels aren't focusable; Safari doesn't focus a clicked box), and that
    // save would refuse the tick that follows. Keep focus; the tick saves both.
    if ((event.target as Element).ownerDocument.activeElement?.id === "founder-initials") event.preventDefault();
  }
  if (!offered)
    return (
      <div className="mt-6">
        <p className={HELP_CLASS}>You are in the founders row.</p>
        <button className={BUTTON_CLASS} disabled={!!busy} onClick={onLeave}>
          {busy === "founder" ? "Saving…" : "Leave the founders row"}
        </button>
      </div>
    );
  return (
    <form className={`${CARD_BASE_CLASS} founding-glow mt-6`} onSubmit={submit} onBlur={blur} aria-label="Founders row">
      <h3 className="flex items-center gap-2 font-display text-xl leading-tight">
        {shownAs === null ? "Take your seat in the founders row" : "You're in the founders row"}
        <SparkleIcon size={20} weight="fill" aria-hidden="true" className="founding-twinkle shrink-0 text-[var(--color-caramel)]" />
      </h3>
      <p className={`mt-2 ${CARD_MUTED_TEXT_CLASS}`}>
        The{" "}
        <a className={LINK_CLASS} href={HOSTED_PAGE} target="_blank" rel="noopener">
          Hosted page
        </a>{" "}
        shows every founder who opts in,{" "}
        {picture
          ? "with the profile picture from the account you signed in with."
          : "but the account you signed in with has no profile picture we can show, so the row shows your initials."}{" "}
        Untick to leave at any time.
      </p>
      <RowPreview initials={typed} shown={shown} drawsInitials={drawsInitials} />
      <label
        onMouseDown={keepFieldFocus}
        className={`mt-5 flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors ${
          shown
            ? "border-[var(--color-caramel)] bg-[var(--color-caramel)]/[0.12]"
            : "border-[var(--color-caramel)]/45 hover:bg-[var(--color-caramel)]/[0.06]"
        }`}
      >
        <input
          id="founder-shown"
          type="checkbox"
          className="mt-0.5 size-5 shrink-0 cursor-pointer accent-[var(--color-caramel)]"
          checked={shown}
          disabled={!!busy}
          onChange={(event) => tick(event.target.checked)}
        />
        <span className="font-display">
          {picture
            ? "Show my profile picture or initials in the founders row on the Hosted page"
            : "Show my initials in the founders row on the Hosted page"}
        </span>
        <span aria-live="polite" className={`ml-auto shrink-0 text-sm ${CARD_MUTED_TEXT_CLASS}`}>
          {saving ? "Saving…" : ""}
        </span>
      </label>
      {shown && picture && (
        <label onMouseDown={keepFieldFocus} className="mt-4 flex cursor-pointer items-start gap-3 pl-3">
          <input
            id="founder-use-initials"
            type="checkbox"
            className={`${CHECK_CLASS} cursor-pointer`}
            checked={useInitials}
            disabled={!!busy}
            onChange={(event) => tickInitials(event.target.checked)}
          />
          <span>Use my initials instead</span>
        </label>
      )}
      {shown && drawsInitials && (
        <>
          <label htmlFor="founder-initials" className={LABEL_CLASS}>
            Initials
          </label>
          <input
            id="founder-initials"
            className={INPUT_CLASS}
            value={initials}
            autoComplete="off"
            disabled={!!busy}
            // Code points, not `maxLength`'s UTF-16 units, so an emoji counts as one.
            onChange={(event) => setInitials(truncateText(event.target.value, FOUNDER_INITIALS_MAX))}
          />
          {!valid && <p className={`mt-2 ${CARD_MUTED_TEXT_CLASS}`}>Use 1 to 3 characters.</p>}
        </>
      )}
    </form>
  );
}

/** Where the founders row is shown. */
const HOSTED_PAGE = canonicalUrl("/hosted");

/** What a picture founder stores for initials when their name offers none. */
const FALLBACK_INITIALS = "?";

const SEAT_CLASS = "-ml-1.5 size-7 shrink-0 rounded-full ring-2 ring-[var(--docs-card-tint)]";

/**
 * A sketch of the public row with this account in it: lit while ticked, a
 * dashed empty seat while not. Decorative; the checkbox carries the choice.
 */
function RowPreview({ initials, shown, drawsInitials }: { initials: string; shown: boolean; drawsInitials: boolean }) {
  return (
    <div aria-hidden="true" className="mt-4 flex items-center pl-1.5">
      {[0.25, 0.18, 0.12].map((alpha) => (
        <span key={alpha} className={`${SEAT_CLASS} bg-[var(--color-text)]`} style={{ opacity: alpha }} />
      ))}
      <span
        className={`relative ${SEAT_CLASS} inline-flex items-center justify-center font-display text-xs transition-[scale,background-color,box-shadow,color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          shown
            ? "scale-110 motion-reduce:scale-100 bg-[var(--color-caramel)] text-[var(--color-bg)] shadow-[0_0_12px_var(--color-caramel)]"
            : "border border-dashed border-[var(--color-caramel)] bg-transparent text-[var(--color-caramel)]"
        }`}
      >
        {!shown ? "?" : drawsInitials ? initials || "?" : <UserIcon size={16} weight="fill" />}
        {shown && (
          <SparkleIcon size={12} weight="fill" className="founding-twinkle absolute -top-1.5 -right-1.5 text-[var(--color-caramel)]" />
        )}
      </span>
      <span className={`ml-3 font-display text-sm ${CARD_MUTED_TEXT_CLASS}`}>{shown ? "That's you" : "Your seat"}</span>
    </div>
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
