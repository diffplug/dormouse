import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { clsx } from 'clsx';
import { SwitchRow } from './AlarmSettingsControls';
import { useAnchoredModalMotion } from './anchored-modal-motion';
import {
  INLINE_ACTION_CLASS,
  MODAL_OVERLAY_INSET,
  ModalCloseButton,
  ModalFrame,
  OnOffSwitch,
  SUBTLE_ACTION_COLOR_CLASS,
  SUBTLE_ACTION_INTERACTION_CLASS,
  TextInput,
  UNDER_SWITCH_INDENT,
  modalActionButton,
} from './design';
import { NetworkTopicLink, useManagedVoiceConfigured } from './ManagedVoiceSection';
import { hostOf, pathRefusalSentence, useBusyAction } from './remote-control-shared';
import { HeldEnrollment, RemoteControlSection } from './RemoteControlSection';
import { relayRefuses, type BurrowConsoleStatus } from '../host/remote/service-protocol';
import { HOSTED_VOICE_ORIGIN } from '../host/relay-origin';
import { getPlatform } from '../lib/platform';
import { CLOUDFLARE_STUN_HOST } from '../remote/direct/ice-servers';
import type { UpdatesPort, UpdatesSnapshot } from '../lib/platform/types';
import { getBurrowStatusSnapshot, subscribeToBurrowStatus } from '../remote/burrow/burrow-status-store';
import type { PathRefusal } from '../remote/direct/path-refusal';
import {
  changeNetworkPolicy,
  dismissPathRefusal,
  getNetworkPolicySnapshot,
  refreshNetworkPolicy,
  subscribeToNetworkPolicy,
} from '../remote/burrow/network-policy-store';
import {
  ALLOWED_NETWORK_REACH,
  burrowUsesStun,
  checksForUpdates,
  holdsToAllowedNetworks,
  networkingOnLevel,
  opensOneTimeLinks,
  phoneOnAnyNetwork,
  runsBurrow,
  type NetworkInterfaceInfo,
  type NetworkLevel,
  type NetworkPolicy,
  type NetworkPolicyResult,
  withAllowedNetworks,
} from '../remote/network-policy';

/**
 * Settings → Network (`docs/specs/remote-network.md` -> "Settings → Network"):
 * the networking switch and the phone restriction choose the level, and
 * {@link connectionsFor} lists exactly the connections it opens. Three parts,
 * each its own search group in the Settings dialog — {@link NetworkSettings}
 * (the switches, the list, the allowed networks) and {@link RemoteControlSettings}
 * under Remote control, {@link useUpdateChecks} for About — and all three render
 * nothing without a Burrow service, which holds the policy.
 *
 * **The service is the only writer.** Every change goes out as a whole policy
 * through `changeNetworkPolicy`, made from the service's latest answer, and what
 * renders is the store's mirror of it, never a local draft.
 */

/**
 * The Burrow service's two answers every part reads: the policy, and the build
 * it runs in. `error` carries the sentence to show.
 */
type NetworkView =
  | { kind: 'unsupported' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; network: NetworkPolicyResult; status: BurrowConsoleStatus };

function useNetworkView(): NetworkView {
  const network = useSyncExternalStore(subscribeToNetworkPolicy, getNetworkPolicySnapshot);
  const burrow = useSyncExternalStore(subscribeToBurrowStatus, getBurrowStatusSnapshot);
  if (network.kind === 'unsupported' || burrow.kind === 'unsupported') return { kind: 'unsupported' };
  if (network.kind === 'error') {
    return { kind: 'error', message: `Could not read this computer’s network setting: ${network.message}` };
  }
  if (burrow.kind === 'error') {
    return { kind: 'error', message: `Could not reach this computer’s remote-control service: ${burrow.message}` };
  }
  if (network.kind === 'loading' || burrow.kind === 'loading') return { kind: 'loading' };
  return { kind: 'ready', network: network.network, status: burrow.status };
}

type NetworkChange = Parameters<typeof changeNetworkPolicy>[0];

/**
 * A change sent to the service, and the refusal it answered, if any. `change`
 * reads the policy as the service last answered it, never as this render
 * showed it (`changeNetworkPolicy`).
 */
function useSave() {
  const { error, run } = useBusyAction();
  const save = useCallback((change: NetworkChange) => run(() => changeNetworkPolicy(change)), [run]);
  return { error, save };
}

/** The networking switch's label, which the pairing walkthrough clicks. */
export const NETWORKING_LABEL = 'Enable networking';

/** The phone restriction's label: Local networks when on, Anywhere when off. */
const RESTRICT_LABEL = 'Phones connect only from allowed networks';

/**
 * The change the networking switch makes, or none when it already reads so.
 * Turning it off records the level in `last`, so turning it on again while the
 * panel is open keeps a phone restriction rather than widening it. It keeps
 * `allowed` as it is: Local networks allows no network until its switch is
 * turned on, since an interface's name cannot tell a VPN from a LAN.
 */
const setNetworking = (on: boolean, last: { current: NetworkLevel | null }): NetworkChange => ({ policy, levels }) => {
  if (on === (policy.level !== 'nothing')) return null;
  if (!on) {
    last.current = policy.level;
    return { ...policy, level: 'nothing' };
  }
  return { ...policy, level: levelWhenOn(levels, last.current) };
};

/** The level the networking switch turns on at: `last`, where still offered. */
function levelWhenOn(levels: readonly NetworkLevel[], last: NetworkLevel | null): NetworkLevel {
  return last && levels.includes(last) ? last : networkingOnLevel(levels);
}

/** The change the phone restriction makes, under networking on alone. */
const setRestricted = (restricted: boolean): NetworkChange => ({ policy, levels }) => {
  const level: NetworkLevel = restricted ? 'local' : networkingOnLevel(levels);
  return policy.level === 'nothing' || policy.level === level ? null : { ...policy, level };
};

interface ConnectionRow {
  to: string;
  when: string;
  carries: string;
}

/** What {@link connectionsFor} reads. */
export interface NetworkFacts {
  policy: NetworkPolicy;
  /** The build's relay origin and mode, the enrollment, its relay socket, and its paired phones. */
  status: Pick<BurrowConsoleStatus, 'relayOrigin' | 'relayMode' | 'enrolled' | 'connection' | 'pairedClients'>;
  /** A managed-voice token is saved. */
  managedVoice: boolean;
  /** This build checks for its own updates ({@link updatesItself}). */
  updater: boolean;
}

const UPDATES_HOST = 'dormouse.sh';

/**
 * Whether this build checks for its own updates: not a self-host build, which
 * never does, nor one whose host updates Dormouse (`hostOwnsUpdates`). True in
 * every window of such a build, though only the main one holds the updater's
 * `updates` port (`docs/specs/auto-update.md` -> "Threading").
 */
function updatesItself(status: Pick<BurrowConsoleStatus, 'relayMode'>): boolean {
  return status.relayMode !== 'self-host' && !getPlatform().hostOwnsUpdates;
}

/**
 * What the relay socket carries under `policy`: one-time links only where one
 * opens, and under Local networks never terminal traffic, which a paired
 * phone's session may not take through the relay
 * (`docs/specs/remote-network.md` -> "Local networks").
 */
function persistentRelayCarries(policy: NetworkPolicy): string {
  const handshakes = opensOneTimeLinks(policy) ? 'Encrypted handshakes and one-time links' : 'Encrypted handshakes';
  const requests = `${handshakes}, requests for setup codes and the push device list`;
  return holdsToAllowedNetworks(policy.level)
    ? `${requests}. Never terminal traffic.`
    : `${requests}, and terminal traffic when a phone can’t connect directly.`;
}

/** Where the phone row says the phone is: on any network, an allowed one, or simply directly. */
function phoneRowFor(policy: NetworkPolicy, persistent: boolean): string {
  if (policy.level === 'relay') return 'Your phone, directly';
  if (phoneOnAnyNetwork(policy)) return persistent ? 'Your phone, directly' : 'Your phone, on any network';
  return persistent ? 'Your phone, directly, on an allowed network' : 'Your phone, on an allowed network';
}

/**
 * Every connection Dormouse opens on its own under `facts`, and nothing
 * else — each row backed by code (`docs/specs/remote-network.md` -> "Settings →
 * Network"). Terminals and browser panes reach whatever the user points them
 * at; those are the user's connections, not Dormouse's.
 */
export function connectionsFor(facts: NetworkFacts): ConnectionRow[] {
  const { policy, status } = facts;
  if (policy.level === 'nothing') return [];
  const relay = hostOf(status.relayOrigin);
  const rows: ConnectionRow[] = [];
  const oneTime = opensOneTimeLinks(policy);
  // The relay socket: a self-host build's, enrolled or about to be; a Hosted
  // build's once it is enrolled, the one-time links riding the same origin.
  // None while the Relay no longer takes this Burrow, which asks it nothing.
  const refused = status.enrolled && relayRefuses(status.connection);
  const persistent =
    runsBurrow(policy.level) && (status.relayMode === 'self-host' || status.enrolled) && !refused;
  if (persistent) {
    rows.push({
      to: relay,
      when: status.enrolled ? 'Always' : 'Always, once this computer is enrolled',
      carries: persistentRelayCarries(policy),
    });
  } else if (oneTime) {
    rows.push({
      to: relay,
      when: 'Only while a one-time link is open',
      carries: 'Encrypted handshakes. Never terminal traffic.',
    });
  }
  // The transport's own predicate, so the row and the gathering never disagree.
  if (oneTime && burrowUsesStun(policy.level)) {
    rows.push({
      to: CLOUDFLARE_STUN_HOST,
      when: 'When a phone connects',
      carries: 'A lookup that shows Cloudflare this computer’s public IP address.',
    });
  }
  // A phone reaches this computer directly wherever one can connect at all —
  // not under Local networks with nothing allowed, nor under `relay`
  // once that Relay refuses this Burrow.
  if (oneTime || (policy.level === 'relay' && !refused)) {
    rows.push({
      to: phoneRowFor(policy, persistent),
      when: 'While connected',
      carries: 'Terminal traffic, end-to-end encrypted.',
    });
  }
  // Whether push is on is the application's default and every Workspace's
  // own, some in other windows, so the row names the condition instead.
  if (persistent && status.pairedClients > 0) {
    rows.push({
      to: `${relay} → your phone’s push service`,
      when: 'When an alert goes unattended, where push is on',
      carries: 'An end-to-end encrypted notification.',
    });
  }
  if (facts.managedVoice && status.relayMode === 'hosted') {
    rows.push({
      to: hostOf(HOSTED_VOICE_ORIGIN),
      when: 'When an alert is spoken in Natural Voice',
      carries: 'The pane’s name and the voice id, which Hosted passes to ElevenLabs.',
    });
  }
  if (checksForUpdates(policy) && facts.updater) {
    rows.push({
      to: UPDATES_HOST,
      when: 'Each launch',
      carries: 'A request for the newest version number. Downloading one waits for you.',
    });
  }
  return rows;
}

const LABEL = 'text-sm text-foreground';
const HINT = 'mt-1 text-sm leading-relaxed text-muted';
const ERROR = 'mt-2 text-sm leading-relaxed text-error';

/**
 * The choice, what it connects to, and the allowed networks. The networking
 * switch sits on `heading`'s line; with networking off, the restriction shows
 * the level turning it on restores, and the allowed networks stay editable.
 */
export function NetworkSettings({ heading }: { heading?: ReactNode }) {
  const view = useNetworkView();
  const { error, save } = useSave();
  const managedVoice = useManagedVoiceConfigured();
  const lastOnLevel = useRef<NetworkLevel | null>(null);
  // The Baseboard keeps the store subscribed for the window's life, so this is
  // what re-reads the interfaces and recovers a first read that failed.
  useEffect(() => void refreshNetworkPolicy(), []);

  // Nothing, heading included: a topic shows only once its group renders text.
  if (view.kind === 'unsupported') return null;
  if (view.kind !== 'ready') {
    return (
      <>
        {heading}
        <div className={`mt-4 ${HINT}`}>{view.kind === 'loading' ? 'Checking…' : view.message}</div>
      </>
    );
  }
  const { network, status } = view;
  const { policy } = network;
  const rows = connectionsFor({ policy, status, managedVoice, updater: updatesItself(status) });
  const on = policy.level !== 'nothing';
  const restricted = holdsToAllowedNetworks(on ? policy.level : levelWhenOn(network.levels, lastOnLevel.current));
  return (
    <>
      <div className="flex items-center gap-3">
        {heading}
        <OnOffSwitch
          on={on}
          label={NETWORKING_LABEL}
          onEnable={() => void save(setNetworking(true, lastOnLevel))}
          onDisable={() => void save(setNetworking(false, lastOnLevel))}
        />
      </div>
      {error ? <div className={ERROR}>{error}</div> : null}
      <ConnectionSummary rows={rows} on={on} />
      {network.levels.includes('local') ? (
        <div className="mt-3">
          <SwitchRow
            label={RESTRICT_LABEL}
            on={restricted}
            disabled={!on}
            onChange={(next) => void save(setRestricted(next))}
          />
          <div className={`${UNDER_SWITCH_INDENT} ${HINT}`}>
            {restricted
              ? 'Directly, with both ends on an allowed network.'
              : 'From any network, relayed through Hosted when needed.'}
          </div>
        </div>
      ) : null}
      <AllowedNetworks network={network} on={on} phones={restricted} />
    </>
  );
}

/**
 * Where the level sends things, at a glance: each destination by name, and
 * Details for when and what, so the allowed networks stay beside the level.
 */
function ConnectionSummary({ rows, on }: { rows: ConnectionRow[]; on: boolean }) {
  const [open, setOpen] = useState(false);
  const details = useRef<HTMLButtonElement>(null);
  return (
    <div className="mt-2 text-sm leading-relaxed text-muted">
      {rows.length === 0 ? `Connects to nothing on its own${on ? '' : ', so phones can’t reach this computer'}.` : (
        <>
          Connects to{' '}
          {rows.map((row, position) => (
            <Fragment key={position}>
              {position > 0 ? ' · ' : null}
              <span className="text-foreground">{row.to}</span>
            </Fragment>
          ))}
          .
        </>
      )}{' '}
      <button ref={details} type="button" aria-haspopup="dialog" className={INLINE_ACTION_CLASS} onClick={() => setOpen(true)}>
        Details
      </button>
      {open ? <ConnectionDetails rows={rows} anchorRef={details} onClosed={() => setOpen(false)} /> : null}
    </div>
  );
}

const CONNECTIONS_TITLE_ID = 'network-connections-title';

/** Every connection the level opens: to where, when, and carrying what. */
function ConnectionDetails({ rows, anchorRef, onClosed }: {
  rows: ConnectionRow[];
  anchorRef: RefObject<HTMLElement | null>;
  onClosed: () => void;
}) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const close = useAnchoredModalMotion(surfaceRef, anchorRef, () => {
    onClosed();
    anchorRef.current?.focus();
  });
  return (
    <ModalFrame
      titleId={CONNECTIONS_TITLE_ID}
      layer="app"
      overlayClassName={MODAL_OVERLAY_INSET}
      className="w-full max-w-lg"
      surfaceRef={surfaceRef}
      initialFocusRef={closeRef}
      onEscape={close}
      onOutsideClick={close}
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id={CONNECTIONS_TITLE_ID} className="text-sm font-semibold text-foreground">What Dormouse connects to</h2>
        <ModalCloseButton ref={closeRef} onClick={close} />
      </div>
      {rows.length === 0 ? (
        <div className={HINT}>
          Nothing. Terminals, browser panes, and agents still reach whatever you open in them,
          including those Dormouse restores at launch.
        </div>
      ) : (
        <dl className="mt-2 grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-4 text-sm">
          {rows.map((row, position) => (
            <div key={position} className="col-span-2 grid grid-cols-subgrid border-t border-border py-1 first:border-t-0">
              <dt className="break-words text-foreground">{row.to}</dt>
              <dd className="leading-relaxed text-muted">{row.when}. {row.carries}</dd>
            </div>
          ))}
        </dl>
      )}
    </ModalFrame>
  );
}

/** A loose CIDR shape check to enable Add; the service's canonical check is the gate. */
function looksLikeCidr(text: string): boolean {
  return /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(text) || /^[0-9a-f:]+\/\d{1,3}$/i.test(text);
}

/** Whether every prefix of `item` is allowed, which is when its switch reads On. */
function allOn(item: NetworkInterfaceInfo, allowed: readonly string[]): boolean {
  return item.prefixes.every((cidr) => allowed.includes(cidr));
}

/**
 * `phones`: the allowed networks also hold phones, now or once networking is
 * on; `on`: networking is on, so the list is in force.
 */
function AllowedNetworks({ network, on, phones }: { network: NetworkPolicyResult; on: boolean; phones: boolean }) {
  const [draft, setDraft] = useState('');
  const [adding, setAdding] = useState(false);
  const { error, save } = useSave();
  const { interfaces, policy: { allowed } } = network;
  // **Every allowed range is shown**: one no switch reading On covers — typed,
  // or part of an interface only partly allowed — gets a row of its own.
  const covered = new Set(interfaces.filter((item) => allOn(item, allowed)).flatMap((item) => item.prefixes));
  const listed = allowed.filter((cidr) => !covered.has(cidr));
  // Each against the service's latest answer, so quick clicks compose.
  const change = (next: (allowed: string[]) => string[]) =>
    save(({ policy: latest }) => ({ ...latest, allowed: next(latest.allowed) }));
  const add = (cidrs: string[]) => save(({ policy: latest }) => withAllowedNetworks(latest, cidrs));
  const remove = (cidr: string) => change((now) => now.filter((other) => other !== cidr));
  // Off removes every range of its interface, one another interface shares
  // included, so the switch always reads Off after; the other then reads as
  // partly allowed. Two interfaces on one LAN report the same ranges.
  const switchOff = (item: NetworkInterfaceInfo) =>
    change((now) => now.filter((cidr) => !item.prefixes.includes(cidr)));
  const range = draft.trim().toLowerCase();

  return (
    <section className="mt-6" aria-labelledby="network-allowed-label">
      <div id="network-allowed-label" className={LABEL}>Allowed networks</div>
      <div className={HINT}>
        {phones
          ? 'Phones connect only from these networks, and iframe panes preview pages on them'
          : 'Iframe panes preview pages on these networks'}
        {on ? '.' : ' once networking is on.'} {ALLOWED_NETWORK_REACH}
      </div>
      {on && phones && network.refusal ? <PathRefusalNotice refusal={network.refusal} /> : null}
      <div className="mt-2 flex flex-col gap-1.5">
        {interfaces.map((item) => (
          <NetworkRow
            key={item.id}
            control={<OnOffSwitch
              on={allOn(item, allowed)}
              label={`Allow ${item.label} ${item.id}`}
              onEnable={() => void add(item.prefixes)}
              onDisable={() => void switchOff(item)}
            />}
            name={`${item.label} · ${item.id}`}
            prefixes={item.prefixes}
          />
        ))}
        {listed.map((cidr) => {
          const owner = interfaces.find((item) => item.prefixes.includes(cidr));
          return (
            <NetworkRow
              key={cidr}
              control={<button
                type="button"
                aria-label={`Remove ${cidr}`}
                className={clsx('h-6 w-15 shrink-0 rounded px-1 text-left text-sm', SUBTLE_ACTION_COLOR_CLASS, SUBTLE_ACTION_INTERACTION_CLASS)}
                onClick={() => void remove(cidr)}
              >
                Remove
              </button>}
              // No interface lists it as its own, which says nothing about
              // being connected: this compares strings, not ranges, and a
              // typed supernet can hold a connected interface's range.
              name={owner ? `Part of ${owner.label} · ${owner.id}` : 'Added range'}
              prefixes={[cidr]}
            />
          );
        })}
      </div>
      {on && phones && allowed.length === 0 ? (
        <div className={`${UNDER_SWITCH_INDENT} ${ERROR}`}>
          No network is allowed, so no phone can connect.
        </div>
      ) : null}
      {/* Typing a range is rare; the switches above are the usual way. */}
      <div className={UNDER_SWITCH_INDENT}>
        {adding ? (
          <>
            <form
              className="mt-2 flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!looksLikeCidr(range)) return;
                void add([range]).then((saved) => {
                  if (saved) setDraft('');
                });
              }}
            >
              <TextInput
                value={draft}
                onChange={setDraft}
                placeholder="e.g. 10.8.0.0/24"
                aria-label="Add an allowed network range"
                className="text-sm"
                autoFocus
              />
              <button type="submit" disabled={!looksLikeCidr(range)} className={modalActionButton()}>Add</button>
            </form>
            <div className={HINT}>
              A range matches any network using the same addresses, so another Wi-Fi on 192.168.1.x matches
              192.168.1.0/24 too. Pairing still decides which phones may connect, and pages on the internet never
              preview.
            </div>
          </>
        ) : (
          <button type="button" className={`mt-2 text-sm ${INLINE_ACTION_CLASS}`} onClick={() => setAdding(true)}>
            Add a range…
          </button>
        )}
      </div>
      {/* A switch's refusal too, so it shows with the form folded. */}
      {error ? <div className={`${UNDER_SWITCH_INDENT} ${ERROR}`}>{error}</div> : null}
    </section>
  );
}

/** The accessible name of the line saying the path ended a phone's session. */
export const PATH_REFUSAL_LABEL = 'Last refused phone';

/** The last session the path ended, above the allowed networks it names, until dismissed. */
function PathRefusalNotice({ refusal }: { refusal: PathRefusal }) {
  const { busy, error, run } = useBusyAction();
  return (
    <div role="status" aria-label={PATH_REFUSAL_LABEL} className="mt-2 text-sm leading-relaxed text-foreground">
      {pathRefusalSentence(refusal, 'network-panel')}{' '}
      <button type="button" disabled={busy} className={INLINE_ACTION_CLASS} onClick={() => void run(dismissPathRefusal)}>
        Dismiss
      </button>
      {error ? <div className={ERROR}>{error}</div> : null}
    </div>
  );
}

function NetworkRow({ control, name, prefixes }: { control: ReactNode; name: string; prefixes: string[] }) {
  return (
    <div className="flex items-start gap-3">
      {control}
      <div className="flex min-w-0 flex-wrap gap-x-3 pt-0.5 text-sm">
        <span className="text-foreground">{name}</span>
        <span className="break-all text-muted">{prefixes.join('  ')}</span>
      </div>
    </div>
  );
}

/**
 * Settings → Remote control: the ways a phone reaches this computer. With
 * networking on, the Remote control choices; with it off, a pointer to the
 * switch, and Disconnect for an enrollment held meanwhile.
 */
export function RemoteControlSettings({ onShowNetwork }: { onShowNetwork?: () => void }) {
  const view = useNetworkView();
  if (view.kind !== 'ready') return null;
  const { network, status } = view;
  return (
    <div>
      {network.policy.level === 'nothing' ? (
        <>
          <div className={HINT}>Turn on networking in <NetworkTopicLink onShow={onShowNetwork} /> to connect a phone.</div>
          {status.enrolled ? <HeldEnrollment relayOrigin={status.relayOrigin} /> : null}
        </>
      ) : (
        <RemoteControlSection />
      )}
    </div>
  );
}

/** The updater's snapshot, or `null` where this window has no port. */
function useUpdates(port: UpdatesPort | undefined): UpdatesSnapshot | null {
  const subscribe = useCallback((listener: () => void) => port?.subscribe(listener) ?? (() => {}), [port]);
  const snapshot = useCallback(() => port?.getSnapshot() ?? null, [port]);
  return useSyncExternalStore(subscribe, snapshot);
}

/** What About shows of update checks: controls beside the version, and a note under it. */
export interface UpdateChecks {
  controls: ReactNode;
  note: ReactNode;
}

/**
 * Update checks, for About: Check for updates now where this window has the
 * updater's port, and the automatic switch with networking on. VS Code has no
 * updater of Dormouse's to show, and a self-host build's About already says it
 * never updates itself.
 */
export function useUpdateChecks(onShowNetwork?: () => void): UpdateChecks | null {
  const view = useNetworkView();
  const { error, save } = useSave();
  const port = getPlatform().updates;
  const updates = useUpdates(port);
  if (view.kind !== 'ready' || view.status.relayMode === 'self-host') return null;
  if (!updatesItself(view.status)) {
    return {
      controls: null,
      note: 'VS Code installs Dormouse updates from the Marketplace, following its own extension update setting.',
    };
  }
  const { policy } = view.network;
  const off = policy.level === 'nothing';
  return {
    controls: (
      <div className="ml-auto flex shrink-0 items-center gap-3">
        {port && updates ? (
          <button
            type="button"
            disabled={updates.checking}
            className={modalActionButton({ tone: 'secondary' })}
            onClick={() => port.checkNow()}
          >
            {/* Short beside the version; whole for search and screen readers. */}
            {updates.checking ? 'Checking…' : <>Check<span className="sr-only"> for updates</span> now</>}
          </button>
        ) : null}
        {/* Off, it stays where it is, greyed, as Network's restriction does. */}
        <SwitchRow
          label={AUTO_CHECK_LABEL}
          on={policy.autoUpdate && !off}
          disabled={off}
          onChange={(autoUpdate) => void save(({ policy: latest }) => ({ ...latest, autoUpdate }))}
        />
      </div>
    ),
    note: (
      <>
        {off ? <>Networking is off in <NetworkTopicLink onShow={onShowNetwork} />, so updates are checked only when you ask. </> : null}
        {port && updates ? (
          <>
            {updates.checkedAt === null ? 'Never checked on this computer.' : `Last checked ${daysAgo(updates.checkedAt)}.`}{' '}
            The bottom bar reminds you after a week without a successful check.
          </>
        ) : null}
        {error ? <div className={ERROR}>{error}</div> : null}
      </>
    ),
  };
}

export const AUTO_CHECK_LABEL = 'Check automatically';

function daysAgo(at: number): string {
  const days = Math.floor((Date.now() - at) / 86_400_000);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}
