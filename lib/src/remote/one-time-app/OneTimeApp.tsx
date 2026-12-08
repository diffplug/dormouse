/**
 * The one-time phone page (`docs/specs/one-time.md` -> "Phone page"), which
 * Hosted serves at `/connect/`: the link a computer showed, a Connect tap, two
 * digits to type on that computer, then Pocket's mobile wall over the direct
 * path — and nothing kept, on an origin of its own that holds no paired keys.
 *
 * The screens draw on Pocket's chrome and shared views; the session is a
 * {@link OneTimeClient}, whose `connectOnce` runs the whole ceremony and is the
 * only thing that opens a socket.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clsx } from 'clsx';
import {
  ONE_TIME_UNKNOWN_DEVICE_LABEL,
  linkAcceptsHybrid,
  parseOneTimeLinkUrl,
  probeNoiseSupport,
  type OneTimeDeviceLabel,
  type OneTimeLink,
} from 'remote-lib-common';

import { hostedDirectPeer } from '../client/browser-direct-peer';
import {
  ONE_TIME_ENDED_MESSAGE,
  OneTimeClient,
} from '../client/one-time-client';
import type { RemotePtyAdapter } from '../client/remote-adapter';
import type { RemoteWebSocket } from '../ws';
import { disposeAllSessions } from '../../lib/terminal-registry';
import { frameDomainFor } from '../pocket-app/deployment';
import { PocketWall, type PocketBrowsers } from '../pocket-app/PocketWall';
import type { FrameSession } from '../client/frame-client';
import { PK, pkButton } from '../pocket-app/pocket-chrome';
import { mountRemoteWall, type RemoteWallClient } from '../pocket-app/remote-wall';
import { ConnectionHeader, PairingCodeView, PocketScreen, Waiting } from '../pocket-app/views';

// --- Copy -------------------------------------------------------------------

/** The header on every screen but the wall, which names the computer instead. */
const ONE_TIME_HEADING = 'One-time connection';

export const ONE_TIME_UNSUPPORTED_TITLE = 'This browser cannot make a one-time connection';
const ONE_TIME_UNSUPPORTED_BODY =
  'A one-time connection needs X25519 in the Web Crypto API and WebRTC, which this browser ' +
  'does not have. Update it, or open the link in a newer browser.';

export const ONE_TIME_INVALID_TITLE = 'This link does not work';
export const ONE_TIME_INVALID_MESSAGE =
  'It may be incomplete, or copied wrong. Open a new link from your computer.';

/** Over every ending, and over a link that was dead on arrival: the message says which. */
export const ONE_TIME_NOT_CONNECTED_TITLE = 'Not connected';

export const ONE_TIME_READY_TITLE = 'Connect to your computer';
const ONE_TIME_ALLOWED_NETWORK =
  'Your phone must be on a network your computer allows in Settings → Network. Nothing is saved ' +
  'on this phone.';
export const ONE_TIME_CONNECT_LABEL = 'Connect';

const ONE_TIME_CODE_INSTRUCTION = 'Type these two digits on your computer.';

export const ONE_TIME_CONNECTING_TITLE = 'Connecting directly…';
const ONE_TIME_CONNECTING_BODY =
  'Keep this page open. Your phone must be on a network your computer allows.';

export const ONE_TIME_END_LABEL = 'End';

/** What {@link oneTimeDeviceLabel} reads of the browser; `navigator` satisfies it. */
export interface DeviceHints {
  readonly platform?: string;
  readonly userAgent?: string;
  readonly maxTouchPoints?: number;
  readonly userAgentData?: { readonly platform?: string };
}

/**
 * The label this page sends, which the laptop's approval modal shows beside
 * the digits: a coarse name for the device, always a member of
 * `ONE_TIME_DEVICE_LABELS` — the Burrow shows nothing else. Never Pocket's
 * `deviceLabel` — this page is not Pocket, and it holds no Client identity for
 * a Home Screen install to be told apart from.
 */
export function oneTimeDeviceLabel(
  hints: DeviceHints = typeof navigator === 'undefined' ? {} : navigator,
): OneTimeDeviceLabel {
  // `||`, not `??`: an empty `userAgentData.platform` (a user-agent override)
  // says nothing, and must not hide `navigator.platform`.
  const platform = hints.userAgentData?.platform || hints.platform || '';
  if (/iPhone/i.test(platform)) return 'iPhone';
  // iPadOS Safari reports a Mac; only the touch screen tells them apart.
  if (/iPad/i.test(platform) || (platform === 'MacIntel' && (hints.maxTouchPoints ?? 0) > 1)) {
    return 'iPad';
  }
  // Without `userAgentData` (Firefox, Safari) Android's platform reads `Linux …`.
  if (/Android/i.test(platform)) return 'Android phone';
  if (!hints.userAgentData && /Android/i.test(hints.userAgent ?? '')) return 'Android phone';
  return ONE_TIME_UNKNOWN_DEVICE_LABEL;
}

/** How long a live link has left, to the minute and then to the second. */
export function expiresInText(remainingMs: number): string | null {
  // Never a remaining time the phone's clock says is gone.
  if (remainingMs <= 0) return null;
  const seconds = Math.max(1, Math.ceil(remainingMs / 1000));
  return seconds >= 60 ? `Expires in ${Math.ceil(seconds / 60)} min.` : `Expires in ${seconds} s.`;
}

// --- The client -------------------------------------------------------------

/** What the page drives: the ceremony, its ending, and the session the wall runs on. */
export type OneTimePageClient = RemoteWallClient & FrameSession &
  Pick<OneTimeClient, 'connectOnce' | 'setOnEnded' | 'close'>;

/**
 * The page's client: the rendezvous on this page's own origin — `wss:` on
 * Hosted, `ws:` on the loopback dev loop — the browser's own WebSocket, and
 * the direct-peer factory for a page Hosted serves. Building it opens nothing.
 */
function createOneTimePageClient(): OneTimePageClient {
  return new OneTimeClient({
    wsOrigin: location.origin.replace(/^http/, 'ws'),
    createWebSocket: (url) => new WebSocket(url) as unknown as RemoteWebSocket,
    createDirectPeer: hostedDirectPeer,
  });
}

/**
 * Everything a one-time connection needs of this browser: the Noise suite, and
 * WebRTC, since there is no relayed fallback to degrade to. Never throws.
 */
async function probeOneTimeSupport(): Promise<boolean> {
  return typeof RTCPeerConnection !== 'undefined' && (await probeNoiseSupport());
}

// --- The page ---------------------------------------------------------------

/** Which screen is up, carrying whatever only that screen has. */
type Phase =
  /** The capability probe and the parse, not yet settled. */
  | { readonly at: 'checking' }
  | { readonly at: 'unsupported' }
  | { readonly at: 'invalid' }
  /** A live link, waiting on the person's tap. */
  | { readonly at: 'ready'; readonly link: OneTimeLink }
  /** `code` is null between the tap and the handshake's two digits. */
  | { readonly at: 'code'; readonly code: string | null }
  | { readonly at: 'connecting' }
  | {
      readonly at: 'wall';
      readonly burrowLabel: string;
      readonly adapter: RemotePtyAdapter;
      readonly session: FrameSession;
      /** The link's `v` names a computer that answers only IK: see `ConnectResult.classical`. */
      readonly classical: boolean;
    }
  /** Terminal: fixed copy, and no way back but a new link. */
  | { readonly at: 'ended'; readonly message: string };

export function OneTimeApp({
  linkUrl,
  createClient = createOneTimePageClient,
}: {
  /** The URL the page arrived at, taken before its fragment was erased; null with no fragment. */
  linkUrl: string | null;
  /** Test/story seam for the client; see {@link createOneTimePageClient}. */
  createClient?: () => OneTimePageClient;
}): React.ReactElement {
  const [phase, setPhase] = useState<Phase>({ at: 'checking' });
  const clientRef = useRef<OneTimePageClient | null>(null);
  const adapterRef = useRef<RemotePtyAdapter | null>(null);
  /** Set by the first ending: nothing after it moves the page. */
  const endedRef = useRef(false);

  // Gated, not degraded: no link is parsed and nothing is offered until the
  // probe answers, and a browser that fails it gets a fixed requirement.
  useEffect(() => {
    let live = true;
    void (async () => {
      if (!(await probeOneTimeSupport())) {
        if (live) setPhase({ at: 'unsupported' });
        return;
      }
      // Never refused on this phone's clock: the room and the computer say
      // when a link has expired.
      const link = await parseOneTimeLinkUrl(linkUrl, location.origin);
      if (!live) return;
      setPhase(link === null ? { at: 'invalid' } : { at: 'ready', link });
    })();
    return () => {
      live = false;
    };
  }, [linkUrl]);

  /** Release the wall's adapter and every terminal it built. */
  const disposeWall = useCallback(() => {
    const adapter = adapterRef.current;
    adapterRef.current = null;
    if (!adapter) return;
    void adapter.dispose();
    disposeAllSessions();
  }, []);

  /** Every way the page ends: once, releasing everything, on fixed copy. */
  const end = useCallback(
    (message: string) => {
      if (endedRef.current) return;
      endedRef.current = true;
      disposeWall();
      clientRef.current?.close();
      setPhase({ at: 'ended', message });
    },
    [disposeWall],
  );

  // A page torn down mid-session leaves nothing running.
  useEffect(
    () => () => {
      disposeWall();
      clientRef.current?.close();
    },
    [disposeWall],
  );

  /**
   * **The person's tap, and the only place a socket can come from**: the client
   * is built here and `connectOnce` runs here, so a link-preview crawler that
   * loads the page spends nothing.
   */
  const connect = useCallback(
    async (link: OneTimeLink) => {
      if (clientRef.current) return;
      const client = createClient();
      clientRef.current = client;
      // Before the ceremony, so an ending right after the switch is heard.
      client.setOnEnded(end);
      setPhase({ at: 'code', code: null });
      const result = await client.connectOnce(
        link,
        oneTimeDeviceLabel(),
        (code) => {
          if (!endedRef.current) setPhase({ at: 'code', code });
        },
        () => {
          if (!endedRef.current) setPhase({ at: 'connecting' });
        },
      );
      if (!result.ok) {
        end(result.message);
        return;
      }
      let adapter: RemotePtyAdapter;
      try {
        adapter = await mountRemoteWall(client, pageFrameDomain() ? { frames: true } : undefined);
      } catch {
        end(ONE_TIME_ENDED_MESSAGE);
        return;
      }
      adapterRef.current = adapter;
      // Ended while the wall stood up: the ending already ran, so this is the
      // one adapter it could not see.
      if (endedRef.current) {
        disposeWall();
        return;
      }
      setPhase({
        at: 'wall',
        burrowLabel: result.burrowLabel,
        adapter,
        session: client,
        classical: !linkAcceptsHybrid(link.version),
      });
    },
    [createClient, disposeWall, end],
  );

  const endNow = useCallback(() => end(ONE_TIME_ENDED_MESSAGE), [end]);

  switch (phase.at) {
    case 'checking':
      return <Waiting />;
    case 'unsupported':
      return (
        <PocketScreen heading={ONE_TIME_HEADING}>
          <p className={PK.title}>{ONE_TIME_UNSUPPORTED_TITLE}</p>
          <p className={PK.lead}>{ONE_TIME_UNSUPPORTED_BODY}</p>
        </PocketScreen>
      );
    case 'invalid':
      return <OneTimeNotice title={ONE_TIME_INVALID_TITLE} message={ONE_TIME_INVALID_MESSAGE} />;
    case 'ready':
      return <LiveReady link={phase.link} onConnect={() => void connect(phase.link)} />;
    case 'code':
      return <OneTimeCode code={phase.code} onCancel={endNow} />;
    case 'connecting':
      return <OneTimeConnecting onCancel={endNow} />;
    case 'wall':
      return (
        <OneTimeWall
          burrowLabel={phase.burrowLabel}
          adapter={phase.adapter}
          session={phase.session}
          classical={phase.classical}
          onEnd={endNow}
        />
      );
    case 'ended':
      return <OneTimeNotice title={ONE_TIME_NOT_CONNECTED_TITLE} message={phase.message} />;
  }
}

/**
 * {@link OneTimeReady} with its clock. The countdown is a hint and stops at
 * zero: the expiry is the computer's clock, not this phone's, so only the room
 * or the computer ends a link, and Connect stays live.
 */
function LiveReady({ link, onConnect }: { link: OneTimeLink; onConnect: () => void }): React.ReactElement {
  const [now, setNow] = useState(() => Date.now());
  const counting = link.expiry * 1000 > now;
  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [counting]);
  return <OneTimeReady expiresInMs={link.expiry * 1000 - now} onConnect={onConnect} />;
}

// --- Screens ----------------------------------------------------------------

/** A link that cannot be used, or a connection that is over: no action, just what to do next. */
export function OneTimeNotice({ title, message }: { title: string; message: string }): React.ReactElement {
  return (
    <PocketScreen heading={ONE_TIME_HEADING}>
      <p className={PK.title}>{title}</p>
      <p className={PK.lead} role="status">
        {message}
      </p>
    </PocketScreen>
  );
}

/** A live link: what it does, how long it has, and the tap that spends it. */
export function OneTimeReady({
  expiresInMs,
  onConnect,
}: {
  expiresInMs: number;
  onConnect: () => void;
}): React.ReactElement {
  const expiresIn = expiresInText(expiresInMs);
  return (
    <PocketScreen heading={ONE_TIME_HEADING}>
      <p className={PK.title}>{ONE_TIME_READY_TITLE}</p>
      <p className={PK.lead}>{ONE_TIME_ALLOWED_NETWORK}</p>
      <button type="button" className={pkButton({ block: true })} onClick={onConnect}>
        {ONE_TIME_CONNECT_LABEL}
      </button>
      {expiresIn ? <p className={clsx(PK.fieldLabel, 'text-center')}>{expiresIn}</p> : null}
    </PocketScreen>
  );
}

/** The two digits, on Pocket's own screen for them; see {@link PairingCodeView}. */
export function OneTimeCode({
  code,
  onCancel,
}: {
  code: string | null;
  onCancel: () => void;
}): React.ReactElement {
  return (
    <PairingCodeView
      code={code}
      onCancel={onCancel}
      heading={ONE_TIME_HEADING}
      instruction={ONE_TIME_CODE_INSTRUCTION}
    />
  );
}

/** Confirmed on the computer; the direct path is forming. */
export function OneTimeConnecting({ onCancel }: { onCancel: () => void }): React.ReactElement {
  return (
    <PocketScreen heading={ONE_TIME_HEADING}>
      <p className={PK.title} role="status">
        {ONE_TIME_CONNECTING_TITLE}
      </p>
      <p className={PK.lead}>{ONE_TIME_CONNECTING_BODY}</p>
      <button type="button" className={pkButton({ tone: 'outline', block: true })} onClick={onCancel}>
        Cancel
      </button>
    </PocketScreen>
  );
}

/** Where this page frames pages: Hosted's own, as Pocket's. */
const pageFrameDomain = () => frameDomainFor('hosted', location.origin);
/** In a frame's origin where Pocket names a Burrow; the salt alone keeps it apart. */
const ONE_TIME_FRAME_SCOPE = 'one-time';

/**
 * The session: the computer's label, the path — always direct here, since
 * the wall mounts only after the switch — and End, over Pocket's mobile wall.
 */
function OneTimeWall({
  burrowLabel,
  adapter,
  session,
  classical,
  onEnd,
}: {
  burrowLabel: string;
  adapter: RemotePtyAdapter;
  session: FrameSession;
  classical: boolean;
  /** End, and a wall that fails under the session, both end the page. */
  onEnd: () => void;
}): React.ReactElement {
  // Its frames' origins last as long as this wall: nothing here can reach them again.
  const browsers = useMemo<PocketBrowsers | undefined>(() => {
    const frameDomain = pageFrameDomain();
    if (!frameDomain) return undefined;
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(32));
    return {
      session,
      burrowId: ONE_TIME_FRAME_SCOPE,
      frameDomain,
      salt: () => salt,
      transport: { path: 'direct', cause: null },
      onReconnect: onEnd,
    };
  }, [onEnd, session]);
  return (
    <PocketWall
      adapter={adapter}
      browsers={browsers}
      onError={onEnd}
      persist={false}
      // A classical session opens on its notice.
      initialView={classical ? 'sessions' : 'terminal'}
      sessionsHeader={(
        <ConnectionHeader
          title={burrowLabel}
          transport={{ path: 'direct', cause: null }}
          classical={classical}
          trailing={(
            <button type="button" className={pkButton({ tone: 'ghost', size: 'sm' })} onClick={onEnd}>
              {ONE_TIME_END_LABEL}
            </button>
          )}
        />
      )}
    />
  );
}
