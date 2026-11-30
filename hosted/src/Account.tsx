import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { CaretRightIcon, CheckIcon } from "@phosphor-icons/react";
import { DOOR_SHAPE_CLASS } from "dormouse-lib/components/design";
import {
  ACCENT_TEXT_CLASS,
  CODE_CLASS,
  DASHED_ROW_CLASS,
  LINK_CLASS,
  MUTED_ACCENT_LINK_CLASS,
  MUTED_TEXT_CLASS,
  PAGE_INTRO_CLASS,
  PAGE_TITLE_CLASS,
  PANEL_CLASS,
  SECTION_CLASS,
  siteButton,
} from "dormouse-lib/site/docs-tokens";
import { providerNames, type Account as LinkedAccount, type Computer, type HostedVoice, type Passkey, type Provider, type Session } from "./api";
import { RECENT_LOGIN_WINDOW } from "../server/policy-constants";
import { PLAN_NAMES, planInterval } from "../../website/src/lib/hosted-pricing.ts";
import type { BillingSummary } from "../server/billing-summary";
import { BUTTON_CLASS, HEADING_CLASS, HELP_CLASS, LABEL_TEXT_CLASS, TEXT_BUTTON_CLASS } from "./classes";
import { perInterval } from "./Checkout";
import { CloseAccount } from "./Closure";
import { PlanSection, planStatus } from "./Plan";
import { ProviderIcon } from "./ProviderIcon";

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
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** A state already in words, ticked as the plan cards tick theirs. */
function Ticked({ children }: { children: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${MUTED_TEXT_CLASS}`}>
      <CheckIcon size={16} weight="bold" className={ACCENT_TEXT_CLASS} aria-hidden="true" />
      {children}
    </span>
  );
}

/** One page of the account, named by the `/account` fragment; none is the overview. */
export type AccountSection = "overview" | "plan" | "remote" | "voice" | "sign-in";
const SECTION_LABELS: Record<AccountSection, string> = {
  overview: "Overview",
  plan: "Plan",
  remote: "Remote control",
  voice: "Natural Voice",
  "sign-in": "Sign-in",
};
/** The strip's labels, short enough that a phone shows every tab. */
const SHORT_LABELS: Record<AccountSection, string> = { ...SECTION_LABELS, remote: "Remote", voice: "Voice" };
const fromHash = (): AccountSection => {
  const id = location.hash.slice(1);
  return Object.hasOwn(SECTION_LABELS, id) ? (id as AccountSection) : "overview";
};

export interface AccountProps {
  /** The section to open on, instead of the address bar's fragment (stories). */
  section?: AccountSection;
  /** The page's error and notice, above whichever section shows. */
  status: ReactNode;
  session: Session;
  enabled: Provider[];
  accounts: LinkedAccount[];
  hostedVoice: HostedVoice | null;
  turnOffDialog: RefObject<HTMLDialogElement | null>;
  computers: Computer[] | null;
  passkeys: Passkey[] | null;
  billing: BillingSummary | "closed" | null;
  /** The founders opt-in, for the plan section. */
  founders: ReactNode;
  noPlan: boolean;
  busy: string;
  fresh: boolean | null;
  act: (label: string, action: () => Promise<unknown>) => Promise<void>;
  signOut: () => Promise<void>;
  turnOffVoice: () => Promise<void>;
  removeOne: (burrowId: string) => Promise<void>;
  removeKey: (credentialId: string) => Promise<void>;
  social: (provider: Provider, linking: boolean) => Promise<void>;
  manageBilling: () => void;
  closeAccount: () => Promise<void>;
}

/**
 * The signed-in account: a rail of sections beside the one the fragment
 * names, so each concern is one short page and a link can name it.
 */
export function Account({
  section: initial,
  status,
  session,
  enabled,
  accounts,
  hostedVoice,
  turnOffDialog,
  computers,
  passkeys,
  billing,
  founders,
  noPlan,
  busy,
  fresh,
  act,
  signOut,
  turnOffVoice,
  removeOne,
  removeKey,
  social,
  manageBilling,
  closeAccount,
}: AccountProps) {
  const [picked, setPicked] = useState<AccountSection>(() => initial ?? fromHash());
  useEffect(() => {
    const follow = () => {
      setPicked(fromHash());
      // A section opens at its top, wherever the last one was scrolled to.
      window.scrollTo?.(0, 0);
    };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);

  // A lapsed account still sees, and may turn off, a Natural Voice left on.
  const voiceShown = !!hostedVoice && (hostedVoice.entitled || hostedVoice.on);
  // And one without a plan still sees, and may remove, what it enrolled.
  const shownComputers = computers && (!noPlan || computers.length > 0) ? computers : null;
  const shownPasskeys = passkeys && (!noPlan || passkeys.length > 0) ? passkeys : null;
  const summary = billing !== null && billing !== "closed" ? billing : null;
  const remoteShown = !!(shownComputers || shownPasskeys);
  const shown: Record<AccountSection, boolean> = {
    overview: true,
    plan: !!summary,
    remote: remoteShown,
    voice: voiceShown,
    "sign-in": true,
  };
  const sections = (Object.keys(SECTION_LABELS) as AccountSection[]).filter((each) => shown[each]);
  // A fragment naming a section this account does not have opens the overview.
  const section = shown[picked] ? picked : "overview";
  const linked = (provider: Provider) => accounts.some((account) => account.providerId === provider);
  const methods = [
    ...(session.user.email ? ["Email code"] : []),
    ...enabled.filter(linked).map((provider) => providerNames[provider]),
  ];
  const signedInAs = session.user.email ?? (methods.length ? `Signed in with ${methods.join(", ")}` : "Signed in");

  const go = (next: AccountSection) => () => setPicked(next);
  const navLink = (each: AccountSection, className: string, label = SECTION_LABELS[each]) => (
    <a
      key={each}
      href={`#${each}`}
      onClick={go(each)}
      aria-current={each === section ? "page" : undefined}
      className={className}
    >
      {label}
    </a>
  );

  /** An overview row: what a section holds at a glance, opening it. */
  const glance = (each: AccountSection, value: ReactNode, detail?: ReactNode) =>
    shown[each] && (
      <a key={each} href={`#${each}`} onClick={go(each)} className={`group ${ROW_CLASS} py-3`}>
        <span className="min-w-0">
          <span className={`block ${LABEL_TEXT_CLASS}`}>{SECTION_LABELS[each]}</span>
          <span className="block [overflow-wrap:anywhere]">{value}</span>
          {detail && <span className={DETAIL_CLASS}>{detail}</span>}
        </span>
        <CaretRightIcon size={16} className={`shrink-0 ${MUTED_TEXT_CLASS} group-hover:text-[var(--docs-accent)]`} aria-hidden="true" />
      </a>
    );

  const body: Record<AccountSection, () => ReactNode> = {
    overview: () => (
      <>
        <div>
          {summary &&
            glance(
              "plan",
              summary.plan
                ? `${PLAN_NAMES[summary.plan]}${summary.price ? ` · ${perInterval(summary.price, planInterval(summary.plan))}` : ""}`
                : summary.entitled
                  ? "Included with this account (admin)"
                  : "No plan yet",
              summary.plan ? planStatus(summary) : undefined,
            )}
          {glance(
            "remote",
            [
              shownComputers && count(shownComputers.length, "computer"),
              shownPasskeys && count(shownPasskeys.length, "passkey"),
            ]
              .filter(Boolean)
              .join(" · "),
          )}
          {voiceShown &&
            glance(
              "voice",
              hostedVoice.on ? "On" : "Off",
              hostedVoice.on && !hostedVoice.entitled ? "Alarms use the system voice until you have a plan." : undefined,
            )}
          {glance("sign-in", methods.join(", ") || "Connected providers", `Account ID ${session.user.id}`)}
        </div>
        {!(voiceShown && remoteShown) && (
          <p className={FOOTNOTE_CLASS}>
            {voiceShown ? "Remote control is" : remoteShown ? "Natural Voice is" : "Natural Voice and remote control are"} not
            available yet.
          </p>
        )}
      </>
    ),
    plan: () =>
      summary && (
        <>
          <PlanSection billing={summary} busy={busy} onManage={manageBilling}>
            {founders}
          </PlanSection>
          {summary.plan && (
            <p className={`mt-8 ${HELP_CLASS}`}>
              <a className={LINK_CLASS} href="/billing">Plan details</a>: what you agreed to, how to cancel, and refunds.
            </p>
          )}
        </>
      ),
    remote: () => (
      <>
        <p className={HELP_CLASS}>
          A phone reaches an enrolled computer through the Hosted Relay once paired by two digits typed at that computer.
          Remote control is in admin-only testing.
        </p>
        {shownComputers && (
          <section aria-labelledby="computers-title" className="mt-8">
            <h2 id="computers-title" className={HEADING_CLASS}>Computers</h2>
            {shownComputers.length === 0 && (
              <p className={HELP_CLASS}>
                No computers yet. To enroll one, open Dormouse on that computer and go to Settings → Network → Phones →
                Hosted Relay → Enroll remote control.
              </p>
            )}
            {shownComputers.map((computer) => (
              <div className={ROW_CLASS} key={computer.burrowId}>
                <span className="min-w-0 wrap-anywhere">
                  {computer.label ?? "Computer"}
                  <span className={DOOR_CLASS}>{shortId(computer.burrowId)}</span>
                  <span className={DETAIL_CLASS}>Enrolled {new Date(computer.enrolledAt).toLocaleDateString()}</span>
                </span>
                <button className={BUTTON_CLASS} disabled={!!busy} onClick={() => void removeOne(computer.burrowId)}>
                  {busy === `remove-${computer.burrowId}` ? "Removing…" : "Remove"}
                </button>
              </div>
            ))}
          </section>
        )}
        {shownPasskeys && (
          <section aria-labelledby="passkeys-title" className={SECTION_CLASS}>
            <h2 id="passkeys-title" className={HEADING_CLASS}>Passkeys</h2>
            <p className={HELP_CLASS}>
              Each passkey signs a phone in to every computer above. A computer&rsquo;s setup code adds one. Remove any you
              do not recognize: that phone can no longer sign in, and each of your computers unpairs it the next time it is
              online.
            </p>
            {shownPasskeys.length === 0 && <p className={HELP_CLASS}>No passkeys yet.</p>}
            {shownPasskeys.map((passkey) => (
              <div className={ROW_CLASS} key={passkey.credentialId}>
                <span>
                  {passkey.label || "Unnamed passkey"}
                  <span className={DETAIL_CLASS}>
                    Added {new Date(passkey.createdAt).toLocaleDateString()}
                    {passkey.burrowId ? ` from ${computerName(passkey.burrowId, computers)}` : ""}
                  </span>
                </span>
                <button className={BUTTON_CLASS} disabled={!!busy} onClick={() => void removeKey(passkey.credentialId)}>
                  {busy === `passkey-${passkey.credentialId}` ? "Removing…" : "Remove"}
                </button>
              </div>
            ))}
          </section>
        )}
      </>
    ),
    voice: () =>
      hostedVoice && (
        <>
          {hostedVoice.on ? (
            <>
              <p className={HELP_CLASS}>
                {hostedVoice.entitled
                  ? "Alarms use Natural Voice on the computers where you turned it on."
                  : "Natural Voice is on for your computers, but your account has no Hosted plan, so alarms use the system voice."}{" "}
                Natural Voice is in admin-only testing.
              </p>
              <button className={BUTTON_CLASS} disabled={!!busy} onClick={() => turnOffDialog.current?.showModal()}>
                Turn off Natural Voice
              </button>
            </>
          ) : (
            <p className={HELP_CLASS}>
              To turn on Natural Voice, open Dormouse on your computer and go to Settings → Notifications. Natural Voice is
              in admin-only testing.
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
                Every computer where you turned it on goes back to the system voice. To use Natural Voice again, turn it on
                in Dormouse on each computer.
              </p>
              <div className="mt-6 flex justify-end gap-2">
                <button className={BUTTON_CLASS} disabled={!!busy} onClick={() => turnOffDialog.current?.close()}>
                  Cancel
                </button>
                <button className={siteButton({ size: "fit" })} disabled={!!busy} onClick={() => void turnOffVoice()}>
                  {busy === "voice-off" ? "Turning off…" : "Turn off"}
                </button>
              </div>
            </div>
          </dialog>
        </>
      ),
    "sign-in": () => (
      <>
        <dl>
          <dt className={LABEL_TEXT_CLASS}>Email</dt>
          <dd className="[overflow-wrap:anywhere]">{session.user.email ?? "No email shared"}</dd>
          <dt className={`mt-4 ${LABEL_TEXT_CLASS}`}>Account ID</dt>
          <dd className="[overflow-wrap:anywhere]"><code className={CODE_CLASS}>{session.user.id}</code></dd>
          <dt className={`mt-4 ${LABEL_TEXT_CLASS}`}>This browser</dt>
          <dd className={MUTED_TEXT_CLASS}>
            Signed in until {new Date(session.session.expiresAt).toLocaleString()}. Signing in elsewhere keeps it signed in.
          </dd>
        </dl>
        {!session.user.email && (
          <p className={`mt-4 ${HELP_CLASS}`}>
            Use a connected provider to sign in. This account has no email recovery method.
          </p>
        )}
        <section aria-labelledby="methods-title" className={SECTION_CLASS}>
          <h2 id="methods-title" className={HEADING_CLASS}>Sign-in methods</h2>
          <p className={HELP_CLASS}>
            Connecting a provider lets you use it to sign in to this account, even with a different email address.
          </p>
          {session.user.email && (
            <div className={ROW_CLASS}>
              <span className="flex items-center gap-3"><ProviderIcon provider="email" />Email code</span>
              <Ticked>Available</Ticked>
            </div>
          )}
          {enabled.map((provider) => (
            <div className={ROW_CLASS} key={provider}>
              <span className="flex items-center gap-3"><ProviderIcon provider={provider} />{providerNames[provider]}</span>
              {linked(provider) ? (
                <Ticked>Connected</Ticked>
              ) : (
                <button
                  className={BUTTON_CLASS}
                  disabled={!!busy || !fresh}
                  onClick={() => void act(provider, () => social(provider, true))}
                >
                  {busy === provider ? "Connecting…" : `Connect ${providerNames[provider]}`}
                </button>
              )}
            </div>
          ))}
          {!fresh && enabled.some((provider) => !linked(provider)) && (
            <p className={`mt-4 ${HELP_CLASS}`}>
              To connect another provider, sign out and sign in again. Connections require a login from the last{" "}
              {RECENT_LOGIN_WINDOW}.
            </p>
          )}
        </section>
        <section aria-labelledby="close" className={SECTION_CLASS}>
          <CloseAccount billing={billing} fresh={!!fresh} busy={busy} onClose={closeAccount} />
        </section>
      </>
    ),
  };

  return (
    <div className="grid gap-x-12 lg:grid-cols-[11rem_minmax(0,33rem)]">
      <nav aria-label="Account" className="hidden lg:block">
        <div className="sticky top-28 flex flex-col gap-1 pt-3">
          {sections.map((each) =>
            navLink(each, `block py-1.5 font-display text-sm ${each === section ? ACCENT_TEXT_CLASS : MUTED_ACCENT_LINK_CLASS}`),
          )}
        </div>
      </nav>
      <div className="min-w-0">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4">
          <h1 className={`text-balance leading-tight ${PAGE_TITLE_CLASS}`}>
            {section === "overview" ? "Your account" : SECTION_LABELS[section]}
          </h1>
        </div>
        <div className={`mb-8 flex flex-wrap items-center gap-x-3 ${PAGE_INTRO_CLASS}`}>
          <span className="min-w-0 [overflow-wrap:anywhere]">{signedInAs}</span>
          <span aria-hidden="true" className="opacity-40">·</span>
          <button type="button" className={TEXT_BUTTON_CLASS} disabled={!!busy} onClick={() => void signOut()}>
            {busy === "logout" ? "Signing out…" : "Sign out"}
          </button>
        </div>
        {/* Below the rail's breakpoint the sections run as a strip of tabs. */}
        <nav
          aria-label="Account sections"
          className="-mx-6 mb-8 flex gap-5 overflow-x-auto border-b border-[var(--color-text)]/15 px-6 lg:hidden"
        >
          {sections.map((each) =>
            navLink(
              each,
              `-mb-px shrink-0 whitespace-nowrap border-b-2 py-2.5 font-display text-sm ${
                each === section ? `border-[var(--docs-accent)] ${ACCENT_TEXT_CLASS}` : `border-transparent ${MUTED_ACCENT_LINK_CLASS}`
              }`,
              SHORT_LABELS[each],
            ),
          )}
        </nav>
        {status}
        {body[section]()}
      </div>
    </div>
  );
}
