import { useEffect, useRef, type Dispatch, type FormEvent, type RefObject, type SetStateAction } from "react";
import { HOSTED_REFS, type HostedRef } from "dormouse-lib/lib/hosted-links";
import {
  CARD_BASE_CLASS,
  CARD_CLASS,
  LINK_CLASS,
  MUTED_TEXT_CLASS,
  PAGE_INTRO_CLASS,
  PAGE_TITLE_CLASS,
  STATUS_BAD_TEXT_CLASS,
  siteButton,
} from "dormouse-lib/site/docs-tokens";
import { providerNames, type Account as LinkedAccount, type Computer, type HostedVoice, type Passkey, type Provider, type Session } from "./api";
import { CHECKOUT_CLOSED, RECENT_LOGIN_WINDOW, TERMS_VERSION, type Plan } from "../server/policy-constants";
import {
  BUTTON_CLASS,
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  PRIMARY_CLASS,
  TEXT_BUTTON_CLASS,
} from "./classes";
import { Account, type AccountSection } from "./Account";
import { ConfirmDigits } from "./ConfirmDigits";
import { HostedShell } from "./HostedShell";
import { NoPlanOffer } from "./NoPlanOffer";
import { ProviderIcon } from "./ProviderIcon";
import { PLAN_NAMES } from "../../website/src/lib/hosted-pricing.ts";
import type { BillingSummary } from "../server/billing-summary";
import { Checkout } from "./Checkout";
import { AccountClosed } from "./Closure";
import { ChoosePlan, FoundersOptIn, ManageBilling, PlanConfirmation } from "./Plan";
import { WithdrawalAcknowledgement, WithdrawalFunction } from "./Withdrawal";
import type { Enrollment } from "./enrollment";
import type { Notice, PageError } from "./settle";

// The mark sits at the button's start, so the names centre on one axis.
const PROVIDER_BUTTON_CLASS = `${siteButton({ tone: "neutral" })} relative px-12`;

/** Which page of the account app, past enrollment, this is. */
export type View = "account" | "checkout" | "billing" | "closed";

/** App's existing values and callbacks; the controller owns their lifecycle. */
export interface HostedPageProps {
  view?: View;
  /** The account section to open on, instead of the address bar's fragment (stories). */
  section?: AccountSection;
  /** The account's plan, `closed` until checkout opens, null when unread. */
  billing?: BillingSummary | "closed" | null;
  /** The plan a checkout link named. */
  checkoutPlan?: Plan | null;
  /** Back from Stripe with a checkout this page just confirmed. */
  confirmed?: boolean;
  purchase?: (plan: Plan, price: number, ref?: HostedRef) => void;
  manageBilling?: () => void;
  saveFounder?: (shown: boolean, name: string) => void;
  /** Leaves checkout or billing for the account page. */
  leaveBilling?: () => void;
  /** Withdraws from the contract a subscription names. */
  withdraw?: (subscription: string) => void;
  closeAccount?: () => Promise<void>;
  session: Session | null;
  enabled: Provider[];
  accounts: LinkedAccount[];
  hostedVoice: HostedVoice | null;
  turnOffDialog: RefObject<HTMLDialogElement | null>;
  computers: Computer[] | null;
  passkeys: Passkey[] | null;
  enrolling: Enrollment | null;
  /** This account has no plan, so it cannot approve a computer. */
  noPlan: boolean;
  loading: boolean;
  busy: string;
  error: PageError | null;
  notice: Notice | null;
  email: string;
  code: string;
  enterCode: boolean;
  fresh: boolean | null;
  /** The docs pages' theme control. Off in story frames, whose theme the
   * control (which paints the top-level document) cannot reach. */
  themeControl?: boolean;
  act: (label: string, action: () => Promise<unknown>) => Promise<void>;
  refresh: () => Promise<unknown>;
  approve: (code: string, confirmDigits: string) => Promise<void>;
  signOut: () => Promise<void>;
  clearEnrollment: () => void;
  turnOffVoice: () => Promise<void>;
  removeOne: (burrowId: string) => Promise<void>;
  removeKey: (credentialId: string) => Promise<void>;
  submit: (event: FormEvent) => void;
  setEmail: Dispatch<SetStateAction<string>>;
  setCode: Dispatch<SetStateAction<string>>;
  haveCode: () => void;
  sendCode: () => Promise<void>;
  noteContinued: () => void;
  social: (provider: Provider, linking: boolean) => Promise<void>;
  changeEmail: () => void;
}

const idle = () => {};

/** The sign-in method this browser last used: pgstencil's readable hint, never an identity. */
function lastUsed(): string | undefined {
  const name = `${location.protocol === "https:" ? "__Host-" : ""}pgstencil.last_login_method=`;
  return document.cookie.split("; ").find((each) => each.startsWith(name))?.slice(name.length);
}

const LAST_USED = <span className={`text-xs ${MUTED_TEXT_CLASS}`}>Last used</span>;

export function HostedPage({
  view = "account", section, billing = null, checkoutPlan = null, confirmed = false,
  purchase = idle, manageBilling = idle, saveFounder = idle, leaveBilling = idle, withdraw = idle,
  closeAccount = async () => {},
  session, enabled, accounts, hostedVoice, turnOffDialog, computers, passkeys,
  enrolling, noPlan, loading, busy, error, notice, email, code, enterCode,
  fresh, themeControl = false, act, refresh, approve, signOut, clearEnrollment, turnOffVoice,
  removeOne, removeKey, submit, setEmail, setCode, haveCode, changeEmail,
  sendCode, noteContinued, social,
}: HostedPageProps) {
  const codeInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (enterCode) codeInput.current?.focus();
  }, [enterCode]);
  const summary = billing !== null && billing !== "closed" ? billing : null;
  const founders = summary && (
    <FoundersOptIn billing={summary} defaultName={session?.user.name ?? ""} busy={busy} onSave={saveFounder} />
  );
  const backToAccount = (
    <button type="button" className={`mt-6 flex ${TEXT_BUTTON_CLASS}`} disabled={!!busy} onClick={leaveBilling}>
      Go to your account
    </button>
  );
  /** What checkout and billing say before they have a plan to show. */
  const billingUnread =
    billing === "closed" ? (
      <p className={HELP_CLASS}>{CHECKOUT_CLOSED}</p>
    ) : (
      <>
        <p className={HELP_CLASS}>Billing could not load. Retry, or come back to this page later.</p>
        <button className={BUTTON_CLASS} disabled={!!busy} onClick={() => void act("retry", refresh)}>
          Retry
        </button>
      </>
    );

  /**
   * Checkout for `plan`, or why it cannot show. With `ref`, overriding the one
   * this load arrived with, the plan was picked on a card.
   */
  const checkoutFor = (plan: Plan | null, ref?: HostedRef) =>
    !summary ? (
      billingUnread
    ) : summary.plan ? (
      <>
        <p className={HELP_CLASS}>This account already has {PLAN_NAMES[summary.plan]}.</p>
        <ManageBilling busy={busy} onManage={manageBilling} />
      </>
    ) : (
      // A new founding step asks for agreement again, both boxes unticked.
      <Checkout
        key={summary.founding?.cohort ?? "closed"}
        billing={summary}
        plan={plan}
        picked={!!ref}
        busy={busy}
        onPurchase={ref ? (chosen, price) => purchase(chosen, price, ref) : purchase}
      />
    );
  // An account with no plan, sent to approve a computer, is offered the plans.
  const offering = !!(enrolling?.code && session && noPlan);
  const last = lastUsed();

  /** The page's error and notice, above whatever it shows. */
  const status = (
    <>
      {error && (
        <div className={`mb-6 [overflow-wrap:anywhere] ${STATUS_BAD_TEXT_CLASS}`} role="alert">
          <p>{error.message}</p>
          {!error.wait && (
            <button
              type="button"
              className={TEXT_BUTTON_CLASS}
              disabled={!!busy}
              onClick={() => void act("retry", refresh)}
            >
              Retry connection
            </button>
          )}
        </div>
      )}
      {notice && (
        <p
          role={notice.error ? "alert" : "status"}
          className={notice.error
            ? `${CARD_BASE_CLASS} mb-2 border-[var(--docs-status-bad)]/50 ${STATUS_BAD_TEXT_CLASS}`
            : `${CARD_CLASS} mb-2`}
        >
          {notice.text}
        </p>
      )}
    </>
  );

  if (session && view === "account" && !enrolling)
    return (
      <HostedShell themeControl={themeControl} mainWidth="max-w-[50rem]">
        <Account
          section={section} status={status} session={session} enabled={enabled} accounts={accounts}
          hostedVoice={hostedVoice} turnOffDialog={turnOffDialog} computers={computers} passkeys={passkeys}
          billing={billing} founders={founders} noPlan={noPlan} busy={busy} fresh={fresh} act={act}
          signOut={signOut} turnOffVoice={turnOffVoice} removeOne={removeOne} removeKey={removeKey}
          social={social} manageBilling={manageBilling} closeAccount={closeAccount}
        />
      </HostedShell>
    );
  if (view === "closed")
    return (
      <HostedShell themeControl={themeControl}>
        <AccountClosed />
      </HostedShell>
    );

  return (
    // The plan cards sit side by side, as on the Hosted page.
    <HostedShell themeControl={themeControl} mainWidth={offering ? "max-w-4xl" : undefined}>
        <h1 className={`mb-3 text-balance leading-tight ${PAGE_TITLE_CLASS}`}>
          {enrolling
            ? enrolling.purpose === "voice"
              ? "Turn on Natural Voice"
              : "Enroll remote control"
            : view === "checkout"
              ? session
                ? "Subscribe to Dormouse Hosted"
                : "Sign in to subscribe"
            : view === "billing" && session
              ? confirmed && summary?.plan
                ? "You’re subscribed"
                : "Billing"
            : "Sign in to Dormouse Hosted"}
        </h1>
        <p className={`mb-10 ${PAGE_INTRO_CLASS}`}>
          {enrolling
            ? !enrolling.code
              ? "This link cannot be approved."
              : session
                ? noPlan
                  ? enrolling.purpose === "voice"
                    ? "Dormouse asked to turn on Natural Voice, but this account has no Hosted plan yet."
                    : "Dormouse asked to enroll remote control, but this account has no Hosted plan yet."
                  : enrolling.purpose === "voice"
                    ? "Dormouse asked to turn on Natural Voice with this account."
                    : "Dormouse asked to enroll remote control with this account."
                : "Sign in to approve the computer that sent you here."
            : view === "checkout"
              ? session
                ? "Natural Voice and the Hosted Relay on every computer you sign in on."
                : "Sign in or create your account first. Your plan stays chosen."
            : view === "billing"
              ? session
                ? confirmed && summary?.plan
                  ? "Thank you. This page keeps the details of your plan; come back to it any time from your account."
                  : "Your Hosted plan."
                : "Sign in to see your plan."
            : "One account for Dormouse’s hosted services."}
        </p>
        {loading ? (
          <p role="status">Checking your account…</p>
        ) : (
          <>
            {status}
            {enrolling && (session || !enrolling.code) ? (
              <section aria-label="Computer to approve">
                {enrolling.code ? (
                  noPlan ? (
                    <>
                      <NoPlanOffer billing={summary} checkout={(plan) => checkoutFor(plan, HOSTED_REFS.hostedNoPlan)} />
                      <p className={`mt-8 mb-2 ${MUTED_TEXT_CLASS}`}>
                        Subscribed with another account? Sign in with it; this
                        code stays on this page.
                      </p>
                      <div>
                        <button
                          className={BUTTON_CLASS}
                          disabled={!!busy}
                          onClick={() => void signOut()}
                        >
                          {busy === "logout" ? "Signing out…" : "Use another account"}
                        </button>
                      </div>
                    </>
                  ) : !fresh ? (
                    <>
                      <p className={HELP_CLASS}>
                        Approving a computer needs a login from the last{" "}
                        {RECENT_LOGIN_WINDOW}. Sign in again; this code stays
                        on this page.
                      </p>
                      <button
                        className={PRIMARY_CLASS}
                        disabled={!!busy}
                        onClick={() => void signOut()}
                      >
                        {busy === "logout" ? "Signing out…" : "Sign in again"}
                      </button>
                    </>
                  ) : (
                    <ConfirmDigits
                      busy={busy}
                      onApprove={(digits) => void approve(enrolling.code!, digits)}
                    />
                  )
                ) : (
                  <p className={HELP_CLASS}>
                    This link has no valid code. Start again from Dormouse on
                    your computer.
                  </p>
                )}
                <button
                  type="button"
                  className={`mt-2 flex ${TEXT_BUTTON_CLASS}`}
                  disabled={!!busy}
                  onClick={clearEnrollment}
                >
                  {enrolling.code
                    ? "Don’t approve"
                    : session
                      ? "Go to your account"
                      : "Sign in"}
                </button>
              </section>
            ) : session && view === "checkout" ? (
              <section aria-label="Checkout">
                {checkoutFor(checkoutPlan)}
                {backToAccount}
              </section>
            ) : session && view === "billing" ? (
              <section aria-label="Billing">
                {summary?.withdrawn && <WithdrawalAcknowledgement withdrawn={summary.withdrawn} />}
                {!summary ? (
                  billingUnread
                ) : summary.plan ? (
                  <>
                    {/* Checkout from `/enroll` lands here without its code. */}
                    {confirmed && (
                      <p className={HELP_CLASS}>Buying to approve a computer? Open the link from Dormouse on it again.</p>
                    )}
                    {/* A founder's one choice, ahead of the plan's details. */}
                    <div className="mb-6 empty:hidden">{founders}</div>
                    <PlanConfirmation billing={{ ...summary, plan: summary.plan }} busy={busy} onManage={manageBilling} />
                    {summary.withdrawal && (
                      <WithdrawalFunction offer={summary.withdrawal} plan={summary.plan} busy={busy} onWithdraw={withdraw} />
                    )}
                  </>
                ) : (
                  <>
                    <p className={HELP_CLASS}>This account has no plan.</p>
                    <ChoosePlan />
                    {founders}
                  </>
                )}
                {backToAccount}
              </section>
            ) : (
              <>
                {/* Waiting for an emailed code, the page asks for that code alone; Change email goes back. */}
                {enabled.length > 0 && !enterCode && (
                  <>
                    <section aria-label="Sign in with a provider" className="flex flex-col gap-2">
                      {enabled.map((provider) => (
                        <button
                          key={provider}
                          className={PROVIDER_BUTTON_CLASS}
                          disabled={!!busy}
                          onClick={() =>
                            void act(provider, () => {
                              noteContinued();
                              return social(provider, false);
                            })
                          }
                        >
                          <ProviderIcon provider={provider} className="absolute left-4" />
                          {busy === provider ? "Opening…" : `Continue with ${providerNames[provider]}`}
                          {last === provider && <span className="absolute -top-2 right-3 bg-[var(--color-bg)] px-1 leading-none">{LAST_USED}</span>}
                        </button>
                      ))}
                    </section>
                    <div className={`my-6 flex items-center gap-3 text-sm ${MUTED_TEXT_CLASS}`} aria-hidden="true">
                      <span className="h-px flex-1 bg-[var(--color-text)]/15" />
                      or
                      <span className="h-px flex-1 bg-[var(--color-text)]/15" />
                    </div>
                  </>
                )}
                <form onSubmit={submit}>
                  <label htmlFor="email" className={LABEL_CLASS}>
                    Email address{last === "email" && <> · {LAST_USED}</>}
                  </label>
                  <input
                    id="email"
                    type="email"
                    autoComplete="email"
                    required
                    maxLength={254}
                    value={email}
                    readOnly={enterCode}
                    disabled={!!busy}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="you@example.com"
                    className={INPUT_CLASS}
                  />
                  {enterCode && (
                    <>
                      <label htmlFor="code" className={LABEL_CLASS}>8-digit sign-in code</label>
                      <input
                        ref={codeInput}
                        id="code"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        pattern="[0-9]{8}"
                        minLength={8}
                        maxLength={8}
                        required
                        value={code}
                        disabled={!!busy}
                        onChange={(event) =>
                          setCode(event.target.value.replace(/\D/g, ""))
                        }
                        className={INPUT_CLASS}
                      />
                    </>
                  )}
                  <button className={PRIMARY_CLASS} disabled={!!busy} type="submit">
                    {busy === "email"
                      ? "Sending code…"
                      : busy === "verify"
                        ? "Signing in…"
                        : enterCode
                          ? "Sign in"
                          : "Email me a code"}
                  </button>
                  <div className="mt-1 flex justify-between gap-4">
                    {enterCode ? (
                      <>
                        <button
                          type="button"
                          className={TEXT_BUTTON_CLASS}
                          disabled={!!busy}
                          onClick={changeEmail}
                        >
                          Change email
                        </button>
                        <button
                          type="button"
                          className={TEXT_BUTTON_CLASS}
                          disabled={!!busy}
                          onClick={() => void sendCode()}
                        >
                          Send a new code
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className={TEXT_BUTTON_CLASS}
                        disabled={!!busy}
                        onClick={(event) => {
                          const field = event.currentTarget.form?.elements.namedItem("email");
                          if ((field as HTMLInputElement | null)?.reportValidity())
                            haveCode();
                        }}
                      >
                        I already have a code
                      </button>
                    )}
                  </div>
                </form>
                <p className={`mt-8 ${HELP_CLASS}`}>
                  By continuing, you agree to the{" "}
                  <a
                    href="https://dormouse.sh/terms/"
                    target="_blank"
                    rel="noreferrer"
                    className={LINK_CLASS}
                  >
                    Terms
                  </a>{" "}
                  (version {TERMS_VERSION}) and acknowledge the{" "}
                  <a
                    href="https://dormouse.sh/privacy/"
                    target="_blank"
                    rel="noreferrer"
                    className={LINK_CLASS}
                  >
                    Privacy policy
                  </a>
                  .
                </p>
                <p className={HELP_CLASS}>
                  Already have an account? Use your existing sign-in method,
                  then connect other providers from your account.
                </p>
              </>
            )}
          </>
        )}
    </HostedShell>
  );
}
