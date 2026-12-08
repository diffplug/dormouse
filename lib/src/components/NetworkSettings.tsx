import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { clsx } from 'clsx';
import { SwitchRow } from './AlarmSettingsControls';
import { useAnchoredModalMotion } from './anchored-modal-motion';
import {
  INLINE_ACTION_CLASS,
  MODAL_OVERLAY_INSET,
  ModalCloseButton,
  ModalFrame,
  OnOffSwitch,
  SETTINGS_SECTION,
  SUBTLE_ACTION_COLOR_CLASS,
  SUBTLE_ACTION_INTERACTION_CLASS,
  TextInput,
  UNDER_SWITCH_INDENT,
  modalActionButton,
} from './design';
import { stepFocus } from './focus-step';
import { useManagedVoiceConfigured } from './ManagedVoiceSection';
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
 * one choice decides every connection Dormouse opens on its own, and
 * {@link connectionsFor} lists exactly those connections. Three parts, each its
 * own search group in the Settings dialog — {@link NetworkSettings} (the
 * choice, the list, the allowed networks), {@link NetworkPhones}, and
 * {@link NetworkUpdates} — and all three render nothing without a Burrow
 * service, which holds the policy.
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

/**
 * The change choosing `level` makes, or none when it is already the level. It
 * keeps `allowed` as it is: Local networks allows no network until its switch
 * is turned on, since an interface's name cannot tell a VPN from a LAN.
 */
const chooseLevel = (level: NetworkLevel): NetworkChange => (network) =>
  network.policy.level === level ? null : { ...network.policy, level };

interface LevelChoice {
  level: NetworkLevel;
  title: string;
  detail: string;
}

/** How the self-host level's title opens, ahead of the Relay's host. */
export const RELAY_LEVEL_PREFIX = 'Anywhere, through ';

/**
 * What the picker says for `level`: what the level is for. What it connects to
 * is {@link connectionsFor}'s alone.
 */
function choiceFor(level: NetworkLevel, relayOrigin: string): Omit<LevelChoice, 'level'> {
  switch (level) {
    case 'nothing':
      return { title: 'Nowhere', detail: 'Dormouse opens no connections on its own, and phones can’t reach it.' };
    case 'local':
      return {
        title: 'Local networks only',
        detail:
          'Phones reach your terminals only over networks you choose. Phone and spoken alerts send a pane’s ' +
          'name from any network.',
      };
    case 'anywhere':
      return {
        title: 'Anywhere',
        detail: 'Phones reach your terminals from any network, directly when they can, otherwise relayed through Hosted.',
      };
    case 'relay':
      return {
        title: `${RELAY_LEVEL_PREFIX}${hostOf(relayOrigin)}`,
        detail: 'Directly when they can, otherwise through your Relay.',
      };
  }
}

/** The choices the service offers, in its order. */
function choicesFor(network: NetworkPolicyResult, status: BurrowConsoleStatus): LevelChoice[] {
  return network.levels.map((level) => ({ level, ...choiceFor(level, status.relayOrigin) }));
}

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

/** The choice, what it connects to, and the allowed networks. */
export function NetworkSettings() {
  const view = useNetworkView();
  const { error, save } = useSave();
  const managedVoice = useManagedVoiceConfigured();
  // The Baseboard keeps the store subscribed for the window's life, so this is
  // what re-reads the interfaces and recovers a first read that failed.
  useEffect(() => void refreshNetworkPolicy(), []);

  if (view.kind === 'unsupported') return null;
  if (view.kind === 'loading') return <div className={`mt-4 ${HINT}`}>Checking…</div>;
  if (view.kind === 'error') return <div className={`mt-4 ${HINT}`}>{view.message}</div>;
  const { network, status } = view;
  const { policy } = network;
  const rows = connectionsFor({ policy, status, managedVoice, updater: updatesItself(status) });
  return (
    <div className="mt-4">
      <LevelPicker
        choices={choicesFor(network, status)}
        level={policy.level}
        onLevel={(level) => void save(chooseLevel(level))}
      />
      {error ? <div className={ERROR}>{error}</div> : null}
      <ConnectionSummary rows={rows} />
      <AllowedNetworks network={network} />
    </div>
  );
}

function LevelPicker({ choices, level, onLevel }: {
  choices: LevelChoice[];
  level: NetworkLevel;
  onLevel: (level: NetworkLevel) => void;
}) {
  const group = useRef<HTMLDivElement>(null);
  // Arrows only move focus, so passing a level on the way never writes it;
  // Enter, Space, or a click commits.
  const move = (event: KeyboardEvent) => {
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1
      : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    stepFocus([...(group.current?.children ?? [])] as HTMLElement[], step);
    event.preventDefault();
  };
  return (
    <div>
      <div id="network-level-label" className={LABEL}>End-to-end encrypted terminal data may travel</div>
      <div ref={group} role="radiogroup" aria-labelledby="network-level-label" className="mt-1.5 flex flex-col gap-1">
        {choices.map((choice) => {
          const selected = choice.level === level;
          return (
            <button
              key={choice.level}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-labelledby={`network-level-${choice.level}`}
              aria-describedby={`network-level-${choice.level}-detail`}
              tabIndex={selected ? 0 : -1}
              onClick={() => onLevel(choice.level)}
              onKeyDown={move}
              className="flex items-start gap-2 rounded px-1 py-1 text-left hover:bg-current/10 focus-visible:outline focus-visible:outline-focus-ring"
            >
              <span
                aria-hidden
                className={clsx(
                  'mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full',
                  selected ? 'bg-link/25' : 'bg-foreground/10',
                )}
              >
                {selected ? <span className="h-2 w-2 rounded-full bg-link" /> : null}
              </span>
              <span className="min-w-0">
                <span
                  id={`network-level-${choice.level}`}
                  className={clsx('block text-sm text-foreground', selected && 'font-semibold')}
                >
                  {choice.title}
                </span>
                <span id={`network-level-${choice.level}-detail`} className="block text-sm leading-relaxed text-muted">
                  {choice.detail}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Where the level sends things, at a glance: each destination by name, and
 * Details for when and what, so the allowed networks stay beside the level.
 */
function ConnectionSummary({ rows }: { rows: ConnectionRow[] }) {
  const [open, setOpen] = useState(false);
  const details = useRef<HTMLButtonElement>(null);
  return (
    <div className="mt-2 text-sm leading-relaxed text-muted">
      {rows.length === 0 ? 'Connects to nothing on its own.' : (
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

function AllowedNetworks({ network }: { network: NetworkPolicyResult }) {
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
  // Browser panes read the list under every level; phones only under Local networks.
  const phones = holdsToAllowedNetworks(network.policy.level);

  return (
    <section className={SETTINGS_SECTION} aria-labelledby="network-allowed-label">
      <div id="network-allowed-label" className={LABEL}>Allowed networks</div>
      <div className={HINT}>
        {phones
          ? 'A phone connects only when both ends of its connection are on one of these, and iframe panes preview pages on them.'
          : 'Browser panes preview pages on these networks. Under Local networks only, phones connect over them too.'}{' '}
        {ALLOWED_NETWORK_REACH}
      </div>
      {phones && network.refusal ? <PathRefusalNotice refusal={network.refusal} /> : null}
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
      {phones && allowed.length === 0 ? (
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
      <div className="min-w-0 pt-0.5 text-sm">
        <div className="text-foreground">{name}</div>
        <div className="break-all text-muted">{prefixes.join('  ')}</div>
      </div>
    </div>
  );
}

/**
 * The ways a phone reaches this computer: under any level but Nothing, the
 * Remote control choices; under Nothing, a pointer to the level picker, and
 * Disconnect for an enrollment held meanwhile.
 */
export function NetworkPhones() {
  const view = useNetworkView();
  if (view.kind !== 'ready') return null;
  const { network, status } = view;
  return (
    <section className={SETTINGS_SECTION} aria-labelledby="network-phones-label">
      <div id="network-phones-label" className={LABEL}>Phones</div>
      {network.policy.level === 'nothing' ? (
        <>
          <div className={HINT}>Choose a level other than Nowhere above to connect a phone.</div>
          {status.enrolled ? <HeldEnrollment relayOrigin={status.relayOrigin} /> : null}
        </>
      ) : (
        <RemoteControlSection />
      )}
    </section>
  );
}

/** The updater's snapshot, or `null` where this window has no port. */
function useUpdates(port: UpdatesPort | undefined): UpdatesSnapshot | null {
  const subscribe = useCallback((listener: () => void) => port?.subscribe(listener) ?? (() => {}), [port]);
  const snapshot = useCallback(() => port?.getSnapshot() ?? null, [port]);
  return useSyncExternalStore(subscribe, snapshot);
}

/**
 * Update checks: the switch under any level but Nothing, and — where this
 * window has the updater's port — the last check and Check now. A self-host
 * build and VS Code have no updater of Dormouse's to show.
 */
export function NetworkUpdates() {
  const view = useNetworkView();
  const { error, save } = useSave();
  const port = getPlatform().updates;
  const updates = useUpdates(port);
  if (view.kind !== 'ready') return null;
  const { policy } = view.network;

  if (!updatesItself(view.status)) {
    return (
      <section className={SETTINGS_SECTION}>
        <div className={LABEL}>Updates</div>
        <div className={HINT}>
          {view.status.relayMode === 'self-host'
            ? 'This build never updates itself. Rebuild it from source to update.'
            : 'VS Code installs Dormouse updates from the Marketplace, following its own extension update setting.'}
        </div>
      </section>
    );
  }
  const off = policy.level === 'nothing';
  const auto = checksForUpdates(policy);
  return (
    <section className={SETTINGS_SECTION}>
      {off ? (
        <div className={LABEL}>Updates</div>
      ) : (
        <SwitchRow
          label="Check for updates automatically"
          on={policy.autoUpdate}
          onChange={(autoUpdate) => void save(({ policy: latest }) => ({ ...latest, autoUpdate }))}
        />
      )}
      <div className={off ? HINT : `${UNDER_SWITCH_INDENT} ${HINT}`}>
        {auto ? 'Checked at each launch.' : 'Checked only when you ask.'}
        {port && updates ? (
          <>
            {' '}
            {updates.checkedAt === null
              ? 'Never checked on this computer.'
              : `Last checked ${daysAgo(updates.checkedAt)}.`}{' '}
            <button
              type="button"
              disabled={updates.checking}
              className={INLINE_ACTION_CLASS}
              onClick={() => port.checkNow()}
            >
              {updates.checking ? 'Checking…' : 'Check now'}
            </button>
            <div>The bottom bar reminds you after a week without a successful check.</div>
          </>
        ) : null}
        {error ? <div className={ERROR}>{error}</div> : null}
      </div>
    </section>
  );
}

function daysAgo(at: number): string {
  const days = Math.floor((Date.now() - at) / 86_400_000);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}
