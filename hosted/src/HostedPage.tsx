import { useEffect, useRef, type Dispatch, type FormEvent, type RefObject, type SetStateAction } from "react";
import { CheckIcon } from "@phosphor-icons/react";
import { DOOR_SHAPE_CLASS } from "dormouse-lib/components/design";
import { HOSTED_REFS, type HostedRef } from "dormouse-lib/lib/hosted-links";
import {
  ACCENT_TEXT_CLASS,
  CARD_BASE_CLASS,
  CARD_CLASS,
  CODE_CLASS,
  DASHED_ROW_CLASS,
  LINK_CLASS,
  MUTED_TEXT_CLASS,
  PAGE_INTRO_CLASS,
  PAGE_TITLE_CLASS,
  PANEL_CLASS,
  SECTION_CLASS,
  STATUS_BAD_TEXT_CLASS,
  siteButton,
} from "dormouse-lib/site/docs-tokens";
import { providerNames, type Account, type Computer, type HostedVoice, type Passkey, type Provider, type Session } from "./api";
import { CHECKOUT_CLOSED, RECENT_LOGIN_WINDOW, TERMS_VERSION, type Plan } from "../server/policy-constants";
import {
  BUTTON_CLASS,
  HEADING_CLASS,
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  LABEL_TEXT_CLASS,
  PRIMARY_CLASS,
  TEXT_BUTTON_CLASS,
} from "./classes";
import { ConfirmDigits } from "./ConfirmDigits";
import { HostedShell } from "./HostedShell";
import { NoPlanOffer } from "./NoPlanOffer";
import { ProviderIcon } from "./ProviderIcon";
import { PLAN_NAMES } from "../../website/src/lib/hosted-pricing.ts";
import type { BillingSummary } from "../server/billing-summary";
import { Checkout } from "./Checkout";
import { AccountClosed, CloseAccount } from "./Closure";
import { ChoosePlan, FoundersOptIn, ManageBilling, PlanConfirmation, PlanSection } from "./Plan";
import { WithdrawalAcknowledgement, WithdrawalFunction } from "./Withdrawal";
import type { Enrollment } from "./enrollment";
import type { Notice, PageError } from "./settle";

const ROW_CLASS = `flex min-h-14 items-center justify-between gap-4 py-1.5 ${DASHED_ROW_CLASS}`;
const DETAIL_CLASS = `block text-sm ${MUTED_TEXT_CLASS}`;
const FOOTNOTE_CLASS = `mt-10 text-sm ${MUTED_TEXT_CLASS}`;
const shortId = (burrowId: string) => burrowId.slice(0, 8);
/** The name a computer enrolled under, or its short id before it sent one. */
function computerName(burrowId: string, computers: Computer[] | null): string {
  return computers?.find((computer) => computer.burrowId === burrowId)?.label ?? `Computer ${shortId(burrowId)}`;
}
/** A computer's id in the shape the app draws a minimized Pane: a door. */
const DOOR_CLASS = `${DOOR_SHAPE_CLASS} ml-1.5 inline-flex items-center justify-center border-b border-[var(--color-text)]/30 bg-[var(--color-text)]/[0.12] px-2.5`;

// The mark sits at the button's start, so the names centre on one axis.
const PROVIDER_BUTTON_CLASS = `${siteButton({ tone: "neutral" })} relative px-12`;

/** The divider between provider sign-in and the email code. */
function OrRule() {
  return (
    <div className={`my-6 flex items-center gap-3 text-sm ${MUTED_TEXT_CLASS}`} aria-hidden="true">
      <span className="h-px flex-1 bg-[var(--color-text)]/15" />
      or
      <span className="h-px flex-1 bg-[var(--color-text)]/15" />
    </div>
  );
}

/** A state already in words, ticked as the plan cards tick theirs. */
function Ticked({ children }: { children: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${MUTED_TEXT_CLASS}`}>
      <CheckIcon size={16} weight="bold" className={ACCENT_TEXT_CLASS} aria-hidden="true" />
      {children}
    </span>
  );
}

/** Which page of the account app, past enrollment, this is. */
export type View = "account" | "checkout" | "billing" | "closed";

/** App's existing values and callbacks; the controller owns their lifecycle. */
export interface HostedPageProps {
  view?: View;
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
  accounts: Account[];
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

export function HostedPage({
  view = "account", billing = null, checkoutPlan = null, confirmed = false,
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
  // A lapsed account still sees, and may turn off, a Natural Voice left on.
  const voiceShown = !!hostedVoice && (hostedVoice.entitled || hostedVoice.on);
  // And one without a plan still sees, and may remove, what it enrolled.
  const shownComputers = computers && (!noPlan || computers.length > 0) ? computers : null;
  const shownPasskeys = passkeys && (!noPlan || passkeys.length > 0) ? passkeys : null;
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

  const providersFirst = enabled.length > 0 && !enrolling;
  // Waiting for an emailed code, the page asks for that code alone; Change email goes back.
  const signInProviders = enabled.length > 0 && !enterCode && (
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
        </button>
      ))}
    </section>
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
            : session
              ? "Your account"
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
            : session
              ? "Manage how you sign in."
              : "One account for Dormouse’s hosted services."}
        </p>
        {loading ? (
          <p role="status">Checking your account…</p>
        ) : (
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
            ) : session ? (
              <>
                <dl>
                  <dt className={LABEL_TEXT_CLASS}>Email</dt>
                  <dd className="[overflow-wrap:anywhere]">{session.user.email ?? "No email shared"}</dd>
                  <dt className={`mt-4 ${LABEL_TEXT_CLASS}`}>Account ID</dt>
                  <dd className="[overflow-wrap:anywhere]"><code className={CODE_CLASS}>{session.user.id}</code></dd>
                </dl>
                {!session.user.email && (
                  <p className={`mt-4 ${HELP_CLASS}`}>
                    Use a connected provider to sign in. This account has no
                    email recovery method.
                  </p>
                )}
                {summary && (
                  <section aria-labelledby="plan" className={SECTION_CLASS}>
                    <PlanSection billing={summary} busy={busy} onManage={manageBilling}>
                      {founders}
                    </PlanSection>
                  </section>
                )}
                <section aria-labelledby="methods" className={SECTION_CLASS}>
                  <h2 id="methods" className={HEADING_CLASS}>Sign-in methods</h2>
                  <p className={HELP_CLASS}>
                    Connecting a provider lets you use it to sign in to this
                    account, even with a different email address.
                  </p>
                  {session.user.email && (
                    <div className={ROW_CLASS}>
                      <span className="flex items-center gap-3"><ProviderIcon provider="email" />Email code</span>
                      <Ticked>Available</Ticked>
                    </div>
                  )}
                  {enabled.map((provider) => {
                    const linked = accounts.some(
                      (account) => account.providerId === provider,
                    );
                    return (
                      <div className={ROW_CLASS} key={provider}>
                        <span className="flex items-center gap-3"><ProviderIcon provider={provider} />{providerNames[provider]}</span>
                        {linked ? (
                          <Ticked>Connected</Ticked>
                        ) : (
                          <button
                            className={BUTTON_CLASS}
                            disabled={!!busy || !fresh}
                            onClick={() =>
                              void act(provider, () => social(provider, true))
                            }
                          >
                            {busy === provider
                              ? "Connecting…"
                              : `Connect ${providerNames[provider]}`}
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {!fresh &&
                    enabled.some(
                      (provider) =>
                        !accounts.some(
                          (account) => account.providerId === provider,
                        ),
                    ) && (
                      <p className={`mt-4 ${HELP_CLASS}`}>
                        To connect another provider, sign out and sign in again.
                        Connections require a login from the last{" "}
                        {RECENT_LOGIN_WINDOW}.
                      </p>
                    )}
                </section>
                {voiceShown && (
                  <section aria-labelledby="voice" className={SECTION_CLASS}>
                    <h2 id="voice" className={HEADING_CLASS}>Natural Voice</h2>
                    {hostedVoice.on ? (
                      <>
                        <p className={HELP_CLASS}>
                          {hostedVoice.entitled
                            ? "Alarms use Natural Voice on the computers where you turned it on."
                            : "Natural Voice is on for your computers, but your account has no Hosted plan, so alarms use the system voice."}{" "}
                          Natural Voice is in admin-only testing.
                        </p>
                        <button
                          className={BUTTON_CLASS}
                          disabled={!!busy}
                          onClick={() => turnOffDialog.current?.showModal()}
                        >
                          Turn off Natural Voice
                        </button>
                      </>
                    ) : (
                      <p className={HELP_CLASS}>
                        To turn on Natural Voice, open Dormouse on your computer
                        and go to Settings → Notifications. Natural Voice is in
                        admin-only testing.
                      </p>
                    )}
                    <dialog
                      ref={turnOffDialog}
                      aria-labelledby="voice-off-title"
                      className="m-auto w-[calc(100%-2rem)] max-w-lg bg-transparent p-0 backdrop:bg-black/70"
                      onCancel={(event) => busy && event.preventDefault()}
                    >
                      <div className={PANEL_CLASS}>
                        <h2 id="voice-off-title" className="mb-2 font-display text-2xl">Turn off Natural Voice?</h2>
                        <p className={MUTED_TEXT_CLASS}>
                          Every computer where you turned it on goes back to the
                          system voice. To use Natural Voice again, turn it on in
                          Dormouse on each computer.
                        </p>
                        <div className="mt-6 flex justify-end gap-2">
                          <button
                            className={BUTTON_CLASS}
                            disabled={!!busy}
                            onClick={() => turnOffDialog.current?.close()}
                          >
                            Cancel
                          </button>
                          <button
                            className={siteButton({ size: "fit" })}
                            disabled={!!busy}
                            onClick={() => void turnOffVoice()}
                          >
                            {busy === "voice-off" ? "Turning off…" : "Turn off"}
                          </button>
                        </div>
                      </div>
                    </dialog>
                  </section>
                )}
                {shownComputers && (
                  <section aria-labelledby="computers" className={SECTION_CLASS}>
                    <h2 id="computers" className={HEADING_CLASS}>Computers</h2>
                    <p className={HELP_CLASS}>
                      A phone reaches an enrolled computer through the Hosted Relay
                      once paired by two digits typed at that computer. Remote control
                      is in admin-only testing.
                    </p>
                    {shownComputers.length === 0 && (
                      <p className={HELP_CLASS}>
                        No computers yet. To enroll one, open Dormouse on that
                        computer and go to Settings → Network → Phones →
                        Hosted Relay → Enroll remote control.
                      </p>
                    )}
                    {shownComputers.map((computer) => (
                      <div className={ROW_CLASS} key={computer.burrowId}>
                        <span className="min-w-0 wrap-anywhere">
                          {computer.label ?? "Computer"}
                          <span className={DOOR_CLASS}>{shortId(computer.burrowId)}</span>
                          <span className={DETAIL_CLASS}>
                            Enrolled{" "}
                            {new Date(computer.enrolledAt).toLocaleDateString()}
                          </span>
                        </span>
                        <button
                          className={BUTTON_CLASS}
                          disabled={!!busy}
                          onClick={() => void removeOne(computer.burrowId)}
                        >
                          {busy === `remove-${computer.burrowId}`
                            ? "Removing…"
                            : "Remove"}
                        </button>
                      </div>
                    ))}
                  </section>
                )}
                {shownPasskeys && (
                  <section aria-labelledby="passkeys" className={SECTION_CLASS}>
                    <h2 id="passkeys" className={HEADING_CLASS}>Passkeys</h2>
                    <p className={HELP_CLASS}>
                      Each passkey signs a phone in to every computer above. A
                      computer&rsquo;s setup code adds one. Remove any you do not
                      recognize: that phone can no longer sign in, and each of
                      your computers unpairs it the next time it is online.
                    </p>
                    {shownPasskeys.length === 0 && (
                      <p className={HELP_CLASS}>No passkeys yet.</p>
                    )}
                    {shownPasskeys.map((passkey) => (
                      <div className={ROW_CLASS} key={passkey.credentialId}>
                        <span>
                          {passkey.label || "Unnamed passkey"}
                          <span className={DETAIL_CLASS}>
                            Added{" "}
                            {new Date(passkey.createdAt).toLocaleDateString()}
                            {passkey.burrowId
                              ? ` from ${computerName(passkey.burrowId, computers)}`
                              : ""}
                          </span>
                        </span>
                        <button
                          className={BUTTON_CLASS}
                          disabled={!!busy}
                          onClick={() => void removeKey(passkey.credentialId)}
                        >
                          {busy === `passkey-${passkey.credentialId}`
                            ? "Removing…"
                            : "Remove"}
                        </button>
                      </div>
                    ))}
                  </section>
                )}
                <section className={SECTION_CLASS}>
                  <h2 className={HEADING_CLASS}>Signed in on this browser</h2>
                  <p className={HELP_CLASS}>
                    Signing in elsewhere keeps this browser signed in. This
                    login expires{" "}
                    {new Date(session.session.expiresAt).toLocaleString()}.
                  </p>
                  <button className={BUTTON_CLASS} disabled={!!busy} onClick={() => void signOut()}>
                    {busy === "logout" ? "Signing out…" : "Sign out"}
                  </button>
                </section>
                <section aria-labelledby="close" className={SECTION_CLASS}>
                  <CloseAccount billing={billing} fresh={!!fresh} busy={busy} onClose={closeAccount} />
                </section>
                {!(voiceShown && shownComputers) && (
                  <p className={FOOTNOTE_CLASS}>
                    {voiceShown
                      ? "Remote control is"
                      : shownComputers
                        ? "Natural Voice is"
                        : "Natural Voice and remote control are"}{" "}
                    not available yet.
                  </p>
                )}
              </>
            ) : (
              <>
                {/* Providers lead, as most visitors use one; an enrollment
                    leads with email, the one way that keeps its code. */}
                {providersFirst && signInProviders}
                {providersFirst && signInProviders && <OrRule />}
                <form onSubmit={submit}>
                  <label htmlFor="email" className={LABEL_CLASS}>Email address</label>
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
                {!providersFirst && signInProviders && <OrRule />}
                {!providersFirst && signInProviders}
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
                {enrolling && signInProviders ? (
                  <p className={HELP_CLASS}>
                    Signing in with a provider leaves this page. Afterwards,
                    open the link from Dormouse again.
                  </p>
                ) : (
                  <p className={HELP_CLASS}>
                    Already have an account? Use your existing sign-in method,
                    then connect other providers from your account.
                  </p>
                )}
                {!enrolling && view !== "checkout" && (
                  <p className={FOOTNOTE_CLASS}>
                    Natural Voice and remote control are not available yet.
                  </p>
                )}
              </>
            )}
          </>
        )}
    </HostedShell>
  );
}
