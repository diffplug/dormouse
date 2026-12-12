/**
 * @vitest-environment jsdom
 *
 * The scan path through the whole `App`: the capability gate in front of it,
 * the parse, whether the token is spent on a registration or retired, the
 * two-digit waiting screen, and the connect a successful pairing continues
 * into.
 *
 * `App.test.tsx` covers the screens in isolation and `ScanInvitation.test.tsx`
 * the reader; neither can see the state machine between them, which is what
 * this file drives. The doubles stop at `App`'s own module boundary.
 */
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PAIRING_DEVICE_LABELS,
  generateNoiseKeyPair,
  toBase64Url,
  type PairingInvitation,
  type SetupBeginResponse,
} from 'remote-lib-common';

import App, {
  BURROW_REMOVED_COPY,
  CAMERA_BOOTSTRAP_MESSAGE,
  BURROWS_EMPTY,
  BURROWS_TITLE,
  FORGET_PHONE_CONFIRM,
  FORGET_PHONE_LABEL,
  FORGET_PHONE_TITLE,
  SCAN_LABEL,
} from './App';
import {
  CLASSICAL_SESSION_NOTICE,
  INSECURE_ORIGIN_TITLE,
  TRANSPORT_PATH_LABELS,
  TRANSPORT_RELAY_CAUSES,
  UNSUPPORTED_BROWSER_TITLE,
} from './views';
import type { ConnectResult, PairingResult } from '../client/pocket-client';
import {
  BURROW_UNAVAILABLE_MESSAGE,
  PAIRING_DENIAL_MESSAGES,
  SETUP_CODE_DEAD_MESSAGE,
  SETUP_CODE_OTHER_ACCOUNT_MESSAGE,
  RelayRefusalError,
  SessionExpiredError,
  SetupTokenInvalidError,
  PasskeyUnavailableError,
} from '../client/pocket-client';
import type { KnownBurrowV1 } from '../client/pocket-db';
import {
  alertText,
  buttonNamed,
  click,
  invitationUrl as sharedInvitationUrl,
  pairingCode,
  rowFor,
  settle,
} from './app-test-utils';
import { setNativeFieldValue } from '../../lib/dom';
import { POCKET_DEPLOYMENT_PATH, deploymentUnreachableMessage } from './deployment';

const fake = vi.hoisted(() => ({
  keyStorage: vi.fn<() => Promise<void>>(),
  noiseSupported: true as boolean,
  onGone: null as (() => void) | null,
  /** The path callback `App` registered, so a case can report a cutover. */
  onTransportPath: null as
    | ((path: 'relay' | 'direct', cause: 'unsupported' | 'declined' | 'failed' | null) => void)
    | null,
  hasPriorUse: false,
  sessionToken: null as string | null,
  accountId: 'owner' as string | null,
  setup: vi.fn<(credential: { setupToken: string; begin?: unknown }, label: string) => Promise<unknown>>(),
  beginSetup: vi.fn<(token: string) => Promise<SetupBeginResponse>>(),
  /** Whether the code's account holds a passkey this browser has used. */
  holdsCodeAccountCredential: true as boolean,
  signin: vi.fn<() => Promise<unknown>>(),
  signOut: vi.fn<() => void>(),
  getPushConfig: vi.fn<() => Promise<string | null>>(),
  retireSetupToken: vi.fn<(token: string) => Promise<void>>(),
  retirePendingDeletions: vi.fn<() => Promise<void>>(),
  listKnownBurrows: vi.fn<() => Promise<KnownBurrowV1[]>>(),
  listBurrows: vi.fn<() => Promise<Array<{ burrowId: string; label: string; online: boolean }>>>(),
  pair: vi.fn<
    (
      invitation: PairingInvitation,
      label: string,
      onCode?: (code: string) => void,
    ) => Promise<PairingResult>
  >(),
  connect: vi.fn<(burrowId: string) => Promise<ConnectResult>>(),
  forgetBurrow: vi.fn<(burrowId: string) => Promise<void>>(),
  forgetThisPhone: vi.fn<() => Promise<void>>(),
  unsubscribePush: vi.fn<() => Promise<void>>(),
  clientClose: vi.fn<() => void>(),
  hello: vi.fn<() => Promise<unknown>>(),
  adapterInit: vi.fn<() => Promise<void>>(),
  adapterDispose: vi.fn<() => void>(),
}));

// The one shared module that is doubled, and only for its probe: the gate has
// to be driven both ways, and nothing else in `remote-lib-common` may change.
vi.mock('remote-lib-common', async (importOriginal) => ({
  ...(await importOriginal<typeof import('remote-lib-common')>()),
  probeNoiseSupport: () => Promise.resolve(fake.noiseSupported),
}));

vi.mock('../client/install-state', () => ({ isInstalledWebApp: () => true }));

vi.mock('../client/push-subscribe', () => ({
  getPushAvailability: () => Promise.resolve('unsupported'),
  hasCurrentPushSubscription: () => Promise.resolve(false),
  needsHomeScreenInstall: () => false,
  subscribeToPushInBrowser: () => Promise.reject(new Error('not under test')),
  unsubscribeFromPushInBrowser: () => fake.unsubscribePush(),
}));

vi.mock('../client/pocket-db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../client/pocket-db')>()),
  requirePocketKeyStorage: () => fake.keyStorage(),
}));

// Only `PocketClient` is doubled: the error classes and their messages are the
// real ones, so a test asserting on what the screen says is asserting on what
// ships rather than on a string this file made up.
vi.mock('../client/pocket-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../client/pocket-client')>()),
  PocketClient: class {
    socketOpen = true;
    get sessionToken() {
      return fake.sessionToken;
    }
    get accountId() {
      return fake.accountId;
    }
    hasPriorUse = () => fake.hasPriorUse;
    registeredPushEndpoint = () => null;
    setOnBurrowGone = (fn: (() => void) | null) => { fake.onGone = fn; };
    setOnTransportChanged = (
      callback:
        | ((path: 'relay' | 'direct', cause: 'unsupported' | 'declined' | 'failed' | null) => void)
        | null,
    ) => {
      fake.onTransportPath = callback;
    };
    close = () => fake.clientClose();
    openSocket = async () => undefined;
    setup = (credential: { setupToken: string; begin?: unknown }, label: string) =>
      fake.setup(credential, label);
    beginSetup = (token: string) => fake.beginSetup(token);
    holdsAnyCredential = () => fake.holdsCodeAccountCredential;
    signin = () => fake.signin();
    signOut = () => fake.signOut();
    retireSetupToken = (token: string) => fake.retireSetupToken(token);
    retirePendingDeletions = () => fake.retirePendingDeletions();
    listKnownBurrows = () => fake.listKnownBurrows();
    listBurrows = () => fake.listBurrows();
    forgetBurrow = (burrowId: string) => fake.forgetBurrow(burrowId);
    forgetThisPhone = () => fake.forgetThisPhone();
    pair = (
      invitation: PairingInvitation,
      label: string,
      onCode?: (code: string) => void,
    ) => fake.pair(invitation, label, onCode);
    connect = (burrowId: string) => fake.connect(burrowId);
    hello = () => fake.hello();
    getPushConfig = () => fake.getPushConfig();
    listPushSubscribedBurrows = async () => [];
  },
}));

vi.mock('../client/remote-adapter', () => ({
  RemotePtyAdapter: class {
    init = () => fake.adapterInit();
    dispose = async () => fake.adapterDispose();
  },
}));

vi.mock('../client/webauthn', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../client/webauthn')>()),
  browserWebAuthn: {},
}));
vi.mock('./PocketWall', () => ({
  PocketWall: ({ onError, sessionsHeader, initialView }: { onError?: (error: unknown) => void; sessionsHeader?: React.ReactNode; initialView?: string }) => (
    <>
      <span data-initial-view={initialView} />
      {sessionsHeader}
      <button onClick={() => onError?.(new Error('terminal attach refused'))}>Fail attachment</button>
    </>
  ),
}));
vi.mock('../../lib/platform', () => ({ setPlatform: () => undefined }));
vi.mock('../../lib/terminal-registry', () => ({
  disposeAllSessions: () => undefined,
  initAlertStateReceiver: () => undefined,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** What `setupBegin` answers for a code minted under the signed-in account. */
const OWNER_BEGIN: SetupBeginResponse = {
  challenge: 'challenge',
  rpId: 'localhost',
  accountId: 'owner',
  existingCredentialIds: ['cred-1'],
};

/** The same, for a code minted under a second Hosted account. */
const OTHER_BEGIN: SetupBeginResponse = {
  ...OWNER_BEGIN,
  accountId: 'other',
  existingCredentialIds: ['cred-other'],
};

/** The label Pocket sends from an installed app; see `deviceLabel`. */
const DEVICE_LABEL = PAIRING_DEVICE_LABELS[0];

let container: HTMLDivElement;
let root: Root;

/** A record as a successful pairing writes one. */
async function knownBurrow(burrowId: string, label = 'First laptop', accountId = 'owner'): Promise<KnownBurrowV1> {
  const clientStatic = await generateNoiseKeyPair();
  return {
    burrowId,
    accountId,
    label,
    burrowStaticPublicKey: toBase64Url((await generateNoiseKeyPair()).publicKey),
    clientStaticKeyPair: {
      privateKey: clientStatic.privateKey as CryptoKey,
      publicKeyRaw: toBase64Url(clientStatic.publicKey),
    },
    passkeyCredentialId: 'cred-1',
    passkeyPublicKeyHash: 'hash-1',
    authorization: { state: 'paired', deliveryId: `delivery-${burrowId}`, approvedAt: 1 },
  };
}

/**
 * What this page's own origin answers at {@link POCKET_DEPLOYMENT_PATH}, one
 * per read; empty is a self-host Relay's shell.
 */
let deploymentAnswers: Array<() => Promise<Response>>;
const deploymentReads = vi.fn<() => void>();

/** A real pairing URL for the origin this app is served from. */
const invitationUrl = () => sharedInvitationUrl(location.origin);

beforeEach(() => {
  deploymentAnswers = [];
  deploymentReads.mockReset();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    if (String(input) !== POCKET_DEPLOYMENT_PATH) throw new Error(`unexpected fetch ${String(input)}`);
    deploymentReads();
    const answer = deploymentAnswers.shift();
    return answer ? answer() : new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });
  });
  fake.keyStorage.mockReset().mockResolvedValue(undefined);
  fake.noiseSupported = true;
  fake.hasPriorUse = false;
  fake.sessionToken = null;
  fake.accountId = 'owner';
  fake.setup.mockReset().mockImplementation(async () => {
    // Registering signs in: the Relay's finish carries the session.
    fake.hasPriorUse = true;
    fake.sessionToken = 'tok';
    return {};
  });
  fake.beginSetup.mockReset().mockResolvedValue(OWNER_BEGIN);
  fake.holdsCodeAccountCredential = true;
  fake.signin.mockReset().mockImplementation(async () => {
    fake.sessionToken = 'tok';
    return {};
  });
  fake.signOut.mockReset().mockImplementation(() => {
    fake.sessionToken = null;
  });
  fake.getPushConfig.mockReset().mockResolvedValue(null);
  fake.retireSetupToken.mockReset().mockResolvedValue(undefined);
  fake.retirePendingDeletions.mockReset().mockResolvedValue(undefined);
  fake.listKnownBurrows.mockReset().mockResolvedValue([]);
  fake.listBurrows.mockReset().mockResolvedValue([]);
  fake.pair.mockReset();
  fake.connect.mockReset().mockResolvedValue({ ok: true, burrowLabel: 'First laptop', classical: false });
  fake.forgetBurrow.mockReset().mockResolvedValue(undefined);
  fake.forgetThisPhone.mockReset().mockImplementation(async () => {
    fake.hasPriorUse = false;
    fake.sessionToken = null;
  });
  fake.unsubscribePush.mockReset().mockResolvedValue(undefined);
  fake.clientClose.mockReset();
  fake.hello.mockReset().mockResolvedValue({});
  fake.adapterInit.mockReset().mockResolvedValue(undefined);
  fake.adapterDispose.mockReset();
  fake.onTransportPath = null;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function boot(props: Partial<Parameters<typeof App>[0]> = {}): Promise<void> {
  act(() => {
    root.render(
      <StrictMode>
        <App {...props} />
      </StrictMode>,
    );
  });
  // The capability probe settles before anything is on screen.
  await settle();
}

/** Open the scanner and paste one code into it, as a user without a camera would. */
async function pasteCode(url: string): Promise<void> {
  await click(container, SCAN_LABEL);
  const input = container.querySelector<HTMLInputElement>('#pocket-paste-code')!;
  act(() => setNativeFieldValue(input, url));
  act(() => {
    container.querySelector('form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
  });
  await settle();
}

describe('the capability gate', () => {
  /**
   * Runtimes are gated, not degraded: every ceremony needs X25519, so a browser
   * without it gets a fixed upgrade requirement and performs no remote
   * operation at all.
   */
  it('shows a fixed upgrade requirement and asks the Relay nothing', async () => {
    fake.noiseSupported = false;

    await boot();

    expect(container.textContent).toContain(UNSUPPORTED_BROWSER_TITLE);
    expect(buttonNamed(container, 'Sign in with passkey')).toBeNull();
    expect(buttonNamed(container, SCAN_LABEL)).toBeNull();
    expect(fake.signin).not.toHaveBeenCalled();
    expect(fake.listBurrows).not.toHaveBeenCalled();
  });

  // Browsers withhold Web Crypto from a plain-http page, however current they are.
  it('names the insecure origin, not the browser, on a plain-http page', async () => {
    fake.noiseSupported = false;
    vi.stubGlobal('isSecureContext', false);

    await boot();

    expect(container.textContent).toContain(INSECURE_ORIGIN_TITLE);
    expect(container.textContent).not.toContain(UNSUPPORTED_BROWSER_TITLE);
    expect(fake.listBurrows).not.toHaveBeenCalled();
  });

  it('lets a capable runtime through to the auth screen', async () => {
    await boot();

    expect(container.textContent).not.toContain(UNSUPPORTED_BROWSER_TITLE);
    expect(buttonNamed(container, SCAN_LABEL)).not.toBeNull();
  });
});

describe('a first run, from the scan to the terminal', () => {
  it('stops failed key storage before registration, token retirement, or pairing', async () => {
    fake.keyStorage.mockRejectedValue(new Error('Private key storage is unavailable'));
    await boot();
    await pasteCode((await invitationUrl()).url);
    expect(alertText(container)).toContain('Private key storage is unavailable');
    expect(fake.setup).not.toHaveBeenCalled();
    expect(fake.signin).not.toHaveBeenCalled();
    expect(fake.retireSetupToken).not.toHaveBeenCalled();
    expect(fake.pair).not.toHaveBeenCalled();
  });
  it('registers with the scanned token, pairs, shows the code, and connects', async () => {
    const { url, invitation } = await invitationUrl();
    let releasePair!: (result: PairingResult) => void;
    fake.pair.mockImplementation((_invitation, _label, onCode) => {
      onCode?.('07');
      return new Promise<PairingResult>((resolve) => {
        releasePair = resolve;
      });
    });
    await boot();

    await pasteCode(url);

    // The token created the passkey, so there is nothing left to retire; the
    // registration signed in, so there is no sign-in prompt either.
    expect(fake.setup).toHaveBeenCalledWith({ setupToken: invitation.setupToken }, DEVICE_LABEL);
    expect(fake.signin).not.toHaveBeenCalled();
    expect(fake.retireSetupToken).not.toHaveBeenCalled();
    // The invitation reached `pair` as the parser produced it.
    expect(fake.pair.mock.calls[0]![0].inviteId).toBe(invitation.inviteId);
    // Under a label the Burrow shows, not as `Unknown device`.
    expect(fake.pair.mock.calls[0]![1]).toBe(DEVICE_LABEL);

    // The digits are on screen while the outcome is pending.
    // Matched on the live region's accessible name, not on the sentence beside
    // it: the identity of this screen is an accessibility contract, and the copy
    // around it is not (`PAIRING_CODE_LABEL`).
    expect(pairingCode(container)).toBe('07');

    const record = await knownBurrow(invitation.burrowId);
    releasePair({ ok: true, record });
    await settle();

    expect(fake.connect).toHaveBeenCalledWith(invitation.burrowId);
    // Approving on the laptop lands the phone in a terminal, not back on a list.
    expect(buttonNamed(container, `‹ ${BURROWS_TITLE}`)).not.toBeNull();
  });

  it('lists both computers after a signed-out scan connects straight to the second', async () => {
    fake.hasPriorUse = true;
    const { url, invitation } = await invitationUrl();
    const first = await knownBurrow('older', 'Old laptop');
    const second = await knownBurrow(invitation.burrowId, 'New laptop');
    fake.pair.mockResolvedValue({ ok: true, record: second });
    fake.listKnownBurrows.mockResolvedValue([first, second]);
    fake.listBurrows.mockResolvedValue([first, second].map(({ burrowId, label }) => ({ burrowId, label, online: true })));
    await boot();
    await pasteCode(url);
    expect(fake.connect).toHaveBeenCalledWith(invitation.burrowId);
    await click(container, `‹ ${BURROWS_TITLE}`);
    expect(container.textContent).toContain('Old laptop');
    expect(container.textContent).toContain('New laptop');
  });

  it('leaves the wall immediately on disconnect even while the scanned list is offline', async () => {
    const { url, invitation } = await invitationUrl();
    fake.pair.mockResolvedValue({ ok: true, record: await knownBurrow(invitation.burrowId) });
    const read = Promise.withResolvers<Awaited<ReturnType<typeof fake.listBurrows>>>();
    fake.listBurrows.mockReturnValue(read.promise);
    await boot();
    await pasteCode(url);
    expect(buttonNamed(container, `‹ ${BURROWS_TITLE}`)).not.toBeNull();
    act(() => fake.onGone!());
    expect(buttonNamed(container, 'Refresh')?.disabled).toBe(false);
    expect(rowFor(container, 'First laptop')).not.toBeNull();
    read.reject(new Error('offline'));
    await settle();
    expect(alertText(container)).toBe('The connection to the computer ended.');
  });

  it('reports a pairing the laptop refused, and lands on the Burrows list', async () => {
    const { url } = await invitationUrl();
    fake.pair.mockResolvedValue({
      ok: false,
      message: PAIRING_DENIAL_MESSAGES['user-denied'],
    });
    await boot();

    await pasteCode(url);

    expect(alertText(container)).toBe(PAIRING_DENIAL_MESSAGES['user-denied']);
    expect(fake.connect).not.toHaveBeenCalled();
    expect(buttonNamed(container, 'Refresh')).not.toBeNull();
  });

  it('reports the refusal even when re-reading the Burrows list fails', async () => {
    const { url } = await invitationUrl();
    fake.pair.mockResolvedValue({
      ok: false,
      message: PAIRING_DENIAL_MESSAGES['user-denied'],
    });
    await boot();
    fake.listBurrows.mockRejectedValue(new Error('offline'));

    await pasteCode(url);

    expect(alertText(container)).toBe(PAIRING_DENIAL_MESSAGES['user-denied']);
    expect(buttonNamed(container, 'Refresh')).not.toBeNull();
  });

  /**
   * `pair` reports denials as a result but *throws* for a Burrow-static mismatch,
   * a dismissed authenticator prompt, and a lost passkey cache. The two-digit
   * waiting screen renders no error, so a throw that left the user there would
   * hide the one sentence that path exists to deliver.
   */
  it('leaves the waiting screen for a throw, where the message can be read', async () => {
    const { url } = await invitationUrl();
    fake.pair.mockRejectedValue(
      new Error('This computer is presenting a different identity than the one this phone paired with.'),
    );
    await boot();

    await pasteCode(url);

    expect(alertText(container)).toBe(
      'This computer is presenting a different identity than the one this phone paired with.',
    );
    // The Burrows list, not the pairing screen: `Refresh` exists only there.
    expect(buttonNamed(container, 'Refresh')).not.toBeNull();
    expect(buttonNamed(container, 'Cancel')).toBeNull();
  });

  /**
   * The connect that follows an approved pairing runs with the two-digit screen
   * still up, so a Burrow that refuses it — busy, protocol-rejected — or a
   * dismissed biometric inside `connect` has the same nowhere-to-show problem
   * the pairing half had.
   */
  it('leaves the waiting screen when the connect after a pairing is refused', async () => {
    const { url, invitation } = await invitationUrl();
    fake.pair.mockResolvedValue({ ok: true, record: await knownBurrow(invitation.burrowId) });
    fake.connect.mockResolvedValue({
      ok: false,
      message: 'The computer is already handling as many phones as it can. Try again shortly.',
      pairingRequired: false,
    });
    await boot();

    await pasteCode(url);

    expect(alertText(container)).toBe(
      'The computer is already handling as many phones as it can. Try again shortly.',
    );
    expect(buttonNamed(container, 'Refresh')).not.toBeNull();
  });
});

describe('a phone that is already signed in', () => {
  it('leaves the sign-in screen, saying why, when the read after sign-in fails', async () => {
    fake.hasPriorUse = true;
    fake.listBurrows.mockRejectedValue(new Error('offline'));
    await boot();

    await click(container, 'Sign in with passkey');

    expect(alertText(container)).toBe('offline');
    expect(buttonNamed(container, 'Refresh')).not.toBeNull();
    expect(buttonNamed(container, 'Sign in with passkey')).toBeNull();
  });

  it('retires the scanned token rather than registering a second passkey', async () => {
    const { url, invitation } = await invitationUrl();
    fake.hasPriorUse = true;
    fake.pair.mockResolvedValue({
      ok: true,
      record: await knownBurrow(invitation.burrowId),
    });
    await boot();

    // Sign in first, as a returning browser does.
    await click(container, 'Sign in with passkey');
    await pasteCode(url);

    expect(fake.setup).not.toHaveBeenCalled();
    expect(fake.retireSetupToken).toHaveBeenCalledWith(invitation.setupToken);
  });

  /**
   * A code the Relay refuses is dead: pairing with it would fail at the Burrow
   * anyway, and the only recovery is a fresh one from the computer.
   */
  it('aborts on a refused retirement and says to scan a new code', async () => {
    const { url } = await invitationUrl();
    fake.hasPriorUse = true;
    fake.retireSetupToken.mockRejectedValue(new SetupTokenInvalidError());
    await boot();

    await click(container, 'Sign in with passkey');
    await pasteCode(url);

    expect(alertText(container)).toBe(SETUP_CODE_DEAD_MESSAGE);
    expect(fake.pair).not.toHaveBeenCalled();
  });

  it('says the code is another account’s when its retirement is refused but it is live', async () => {
    const { url, invitation } = await invitationUrl();
    fake.hasPriorUse = true;
    fake.retireSetupToken.mockRejectedValue(new SetupTokenInvalidError());
    fake.beginSetup.mockResolvedValue(OTHER_BEGIN);
    await boot();

    await click(container, 'Sign in with passkey');
    await pasteCode(url);

    expect(fake.beginSetup).toHaveBeenCalledWith(invitation.setupToken);
    expect(alertText(container)).toBe(SETUP_CODE_OTHER_ACCOUNT_MESSAGE);
    expect(fake.setup).not.toHaveBeenCalled();
    expect(fake.pair).not.toHaveBeenCalled();
  });

  it('keeps the dead-code message when the refused code is dead to the peek too', async () => {
    const { url } = await invitationUrl();
    fake.hasPriorUse = true;
    fake.retireSetupToken.mockRejectedValue(new SetupTokenInvalidError());
    fake.beginSetup.mockRejectedValue(new SetupTokenInvalidError());
    await boot();

    await click(container, 'Sign in with passkey');
    await pasteCode(url);

    expect(alertText(container)).toBe(SETUP_CODE_DEAD_MESSAGE);
  });

  it('registers, without signing in, when the code’s account holds none of this browser’s passkeys', async () => {
    // A Pocket used with account A, signed out, scanning a code from a
    // computer enrolled under account B: signing in could only reach A, under
    // which B's code cannot be spent.
    const { url, invitation } = await invitationUrl();
    fake.hasPriorUse = true;
    fake.beginSetup.mockResolvedValue(OTHER_BEGIN);
    fake.holdsCodeAccountCredential = false;
    fake.pair.mockResolvedValue({ ok: true, record: await knownBurrow(invitation.burrowId) });
    await boot();

    await pasteCode(url);

    expect(fake.signin).not.toHaveBeenCalled();
    // The peek's challenge is the one the registration answers.
    expect(fake.beginSetup).toHaveBeenCalledOnce();
    expect(fake.setup).toHaveBeenCalledWith(
      { setupToken: invitation.setupToken, begin: OTHER_BEGIN },
      DEVICE_LABEL,
    );
    expect(fake.retireSetupToken).not.toHaveBeenCalled();
    expect(fake.pair).toHaveBeenCalledOnce();
  });

  it('asks for no passkey when a signed-out scan’s code is dead', async () => {
    const { url } = await invitationUrl();
    fake.hasPriorUse = true;
    fake.beginSetup.mockRejectedValue(new SetupTokenInvalidError());
    await boot();

    await pasteCode(url);

    expect(alertText(container)).toBe(SETUP_CODE_DEAD_MESSAGE);
    expect(fake.signin).not.toHaveBeenCalled();
    expect(fake.setup).not.toHaveBeenCalled();
  });

  it('registers when the Relay has never heard of the credential this browser holds', async () => {
    // `setup` caches the passkey before `setupFinish`, so a first run whose
    // `finish` never reached the Relay leaves a browser that reads as
    // returning while holding a credential the account never got. Every later
    // scan would sign in, fail, and leave clearing site data as the only way
    // out — so the Relay's 404 outranks this browser's own record.
    const { url, invitation } = await invitationUrl();
    fake.hasPriorUse = true;
    fake.signin.mockReset().mockRejectedValueOnce(new RelayRefusalError('unknown credential', 404));
    fake.pair.mockResolvedValue({ ok: true, record: await knownBurrow(invitation.burrowId) });
    await boot();

    await pasteCode(url);

    expect(fake.setup).toHaveBeenCalledWith({ setupToken: invitation.setupToken }, DEVICE_LABEL);
    // Only the refused attempt: the registration signed in.
    expect(fake.signin).toHaveBeenCalledOnce();
    // The token made the passkey, so there is nothing left to retire, and the
    // scan carries on into the pairing it was for.
    expect(fake.retireSetupToken).not.toHaveBeenCalled();
    expect(fake.pair).toHaveBeenCalledOnce();
  });

  it('does not register when the sign-in failed for any other reason', async () => {
    // A dismissed authenticator prompt or a dead radio proves nothing about
    // what the Relay holds, so it must not spend the scanned token. Nor does
    // any *other* refusal: a signin challenge that expired while the user sat
    // at the Face ID prompt answers 400, a rejected assertion 401, and a
    // restarting self-hosted Relay 502 — registering on one of those would
    // spend the single-use setup token and mint a redundant second passkey.
    const { url } = await invitationUrl();
    fake.hasPriorUse = true;
    fake.signin.mockReset().mockRejectedValue(new Error('The operation was aborted.'));
    await boot();

    await pasteCode(url);

    expect(fake.setup).not.toHaveBeenCalled();
    expect(fake.pair).not.toHaveBeenCalled();
  });

  it.each([400, 401, 502])('does not register on a %i refusal either', async (status) => {
    const { url } = await invitationUrl();
    fake.hasPriorUse = true;
    fake.signin
      .mockReset()
      .mockRejectedValue(new RelayRefusalError('refused this attempt', status));
    await boot();

    await pasteCode(url);

    expect(fake.setup).not.toHaveBeenCalled();
    expect(fake.pair).not.toHaveBeenCalled();
  });

  it('signs in first when the browser holds a passkey but no session', async () => {
    const { url, invitation } = await invitationUrl();
    fake.hasPriorUse = true;
    fake.pair.mockResolvedValue({ ok: true, record: await knownBurrow(invitation.burrowId) });
    await boot();

    await pasteCode(url);

    expect(fake.signin).toHaveBeenCalledOnce();
    expect(fake.setup).not.toHaveBeenCalled();
    expect(fake.retireSetupToken).toHaveBeenCalledWith(invitation.setupToken);
  });
});

describe('a session kept from an earlier launch', () => {
  beforeEach(() => {
    fake.hasPriorUse = true;
    fake.sessionToken = 'stored';
  });

  it('lands on the Burrows list with no authenticator prompt', async () => {
    fake.listKnownBurrows.mockResolvedValue([await knownBurrow('burrow-1')]);
    fake.listBurrows.mockResolvedValue([{ burrowId: 'burrow-1', label: 'x', online: true }]);

    await boot();

    expect(rowFor(container, 'First laptop')).not.toBeNull();
    expect(fake.listBurrows).toHaveBeenCalledOnce();
    expect(fake.signin).not.toHaveBeenCalled();
    expect(fake.setup).not.toHaveBeenCalled();
  });

  it('reads nothing from the Relay in a runtime the gate refuses', async () => {
    fake.noiseSupported = false;

    await boot();

    expect(container.textContent).toContain(UNSUPPORTED_BROWSER_TITLE);
    expect(fake.listBurrows).not.toHaveBeenCalled();
    expect(fake.getPushConfig).not.toHaveBeenCalled();
  });

  it('drops to sign-in when the Relay no longer honors it', async () => {
    fake.listBurrows.mockImplementation(async () => {
      fake.sessionToken = null;
      throw new SessionExpiredError();
    });

    await boot();

    expect(alertText(container)).toBe(new SessionExpiredError().message);
    expect(buttonNamed(container, 'Sign in with passkey')).not.toBeNull();
  });

  it('lands on the list, saying why, when its first read fails for another reason', async () => {
    fake.listBurrows.mockRejectedValue(new Error('offline'));

    await boot();

    expect(alertText(container)).toBe('offline');
    expect(buttonNamed(container, 'Sign out')).not.toBeNull();
  });

  it('signs out to the auth screen', async () => {
    await boot();

    await click(container, 'Sign out');

    expect(fake.signOut).toHaveBeenCalledOnce();
    expect(buttonNamed(container, 'Sign in with passkey')).not.toBeNull();
    // The records, the passkey cache, and the push address all stay.
    expect(fake.forgetThisPhone).not.toHaveBeenCalled();
    expect(fake.forgetBurrow).not.toHaveBeenCalled();
    expect(fake.unsubscribePush).not.toHaveBeenCalled();
  });

  /**
   * A self-host Relay forgets every session on restart. Its session gate
   * refuses before the code is spent, so the same scan signs in and retires it.
   */
  it('signs in and spends the same code when a scan finds it stale', async () => {
    const { url, invitation } = await invitationUrl();
    fake.retireSetupToken.mockImplementationOnce(async () => {
      fake.sessionToken = null;
      throw new SessionExpiredError();
    });
    fake.pair.mockResolvedValue({ ok: true, record: await knownBurrow(invitation.burrowId) });
    await boot();

    await pasteCode(url);

    expect(fake.signin).toHaveBeenCalledOnce();
    expect(fake.setup).not.toHaveBeenCalled();
    expect(fake.retireSetupToken.mock.calls).toEqual([
      [invitation.setupToken],
      [invitation.setupToken],
    ]);
    expect(fake.pair).toHaveBeenCalledOnce();
  });
});

describe('the Burrows list', () => {
  it('shows the pinned records, labeled locally, with the Relay’s online state', async () => {
    fake.hasPriorUse = true;
    fake.listKnownBurrows.mockResolvedValue([
      await knownBurrow('burrow-1', 'First laptop'),
      await knownBurrow('burrow-2', 'Second laptop'),
    ]);
    fake.listBurrows.mockResolvedValue([
      { burrowId: 'burrow-1', label: 'a name the Relay holds', online: true },
      { burrowId: 'burrow-2', label: 'Second laptop', online: false },
      // Enrolled, but this phone has no record for it: not a row.
      { burrowId: 'burrow-3', label: 'Someone else’s', online: true },
    ]);
    await boot();

    await click(container, 'Sign in with passkey');

    expect(container.textContent).toContain('First laptop');
    expect(container.textContent).not.toContain('a name the Relay holds');
    expect(container.textContent).not.toContain('Someone else’s');
    expect(rowFor(container, 'Second laptop').textContent).toContain('Offline');
  });

  /**
   * **Which path carries the session is shown, never inferred**, so a relayed
   * fallback is visible rather than silent (`docs/specs/pocket-app.md`).
   */
  it('says which path carries the session, and re-reads it at the cutover', async () => {
    fake.hasPriorUse = true;
    fake.listKnownBurrows.mockResolvedValue([await knownBurrow('burrow-1', 'First laptop')]);
    fake.listBurrows.mockResolvedValue([{ burrowId: 'burrow-1', label: '', online: true }]);
    await boot();
    await click(container, 'Sign in with passkey');

    await click(container, 'Connect');

    // Every session starts on the relay and says so.
    expect(container.textContent).toContain(TRANSPORT_PATH_LABELS.relay.label);

    // An attempt that quietly stayed relayed changes only the reason, so the
    // label alone would say nothing had happened. **The reason rides the hover
    // text, never the label**: a third state for the common case would read as
    // a fault.
    act(() => fake.onTransportPath?.('relay', 'declined'));
    await settle();

    const note = container.querySelector(`[title="${TRANSPORT_PATH_LABELS.relay.title} ` +
      `${TRANSPORT_RELAY_CAUSES.declined}"]`);
    expect(note?.textContent).toBe(TRANSPORT_PATH_LABELS.relay.label);
    // A phone shows no hover text, so the reason is on the screen as well.
    expect(container.textContent).toContain(TRANSPORT_RELAY_CAUSES.declined);

    act(() => fake.onTransportPath?.('direct', null));
    await settle();

    expect(container.textContent).toContain(TRANSPORT_PATH_LABELS.direct.label);
    expect(container.textContent).not.toContain(TRANSPORT_PATH_LABELS.relay.label);
    // Nothing left to explain: the hover text is the path alone.
    expect(container.querySelector(`[title="${TRANSPORT_PATH_LABELS.direct.title}"]`)).not.toBeNull();
    expect(container.textContent).not.toContain(TRANSPORT_RELAY_CAUSES.declined);
  });

  it.each([true, false])('shows the classical-session notice exactly when the connect says classical: %s', async (classical) => {
    fake.hasPriorUse = true;
    fake.connect.mockResolvedValue({ ok: true, burrowLabel: 'First laptop', classical });
    fake.listKnownBurrows.mockResolvedValue([await knownBurrow('burrow-1', 'First laptop')]);
    fake.listBurrows.mockResolvedValue([{ burrowId: 'burrow-1', label: '', online: true }]);
    await boot();
    await click(container, 'Sign in with passkey');
    await click(container, 'Connect');
    expect(container.textContent).toContain(TRANSPORT_PATH_LABELS.relay.label);
    expect(container.textContent?.includes(CLASSICAL_SESSION_NOTICE)).toBe(classical);
    // A classical session opens on the Sessions screen, where the notice is.
    expect(container.querySelector('[data-initial-view]')?.getAttribute('data-initial-view'))
      .toBe(classical ? 'sessions' : 'terminal');
  });

  /**
   * An authenticated `pairing-required` removes local authorization without
   * discarding the pin, so the row offers *Pair again* — which starts at the
   * scanner, the only place a pairing can start.
   */
  it('turns a pairing-required denial into Pair again', async () => {
    fake.hasPriorUse = true;
    const paired = await knownBurrow('burrow-1');
    fake.listKnownBurrows.mockResolvedValueOnce([paired]).mockResolvedValue([
      { ...paired, authorization: { state: 'pairing-required' } },
    ]);
    fake.listBurrows.mockResolvedValue([{ burrowId: 'burrow-1', label: '', online: true }]);
    fake.connect.mockResolvedValue({
      ok: false,
      message: 'This computer no longer recognizes this phone. Scan a new code to pair again.',
      pairingRequired: true,
    });
    await boot();
    await click(container, 'Sign in with passkey');

    await click(container, 'Connect');

    expect(alertText(container)).toContain('no longer recognizes this phone');
    expect(buttonNamed(container, 'Pair again')).not.toBeNull();
    await click(container, 'Pair again');
    expect(container.querySelector('#pocket-paste-code')).not.toBeNull();
  });

  it('removes a record and re-reads the list', async () => {
    fake.hasPriorUse = true;
    fake.listKnownBurrows.mockResolvedValueOnce([await knownBurrow('burrow-1')]).mockResolvedValue([]);
    fake.listBurrows.mockResolvedValue([{ burrowId: 'burrow-1', label: '', online: true }]);
    await boot();
    await click(container, 'Sign in with passkey');

    await click(container, 'Remove');
    expect(fake.forgetBurrow).not.toHaveBeenCalled();
    act(() =>
      [...container.querySelector('[role="group"]')!.querySelectorAll('button')]
        .find((b) => b.textContent === 'Remove')!
        .click(),
    );
    await settle();

    expect(fake.forgetBurrow).toHaveBeenCalledWith('burrow-1');
    expect(container.textContent).toContain(BURROWS_EMPTY);
  });

  it('retries owed deletions on every visit to the list', async () => {
    fake.hasPriorUse = true;
    await boot();

    await click(container, 'Sign in with passkey');

    expect(fake.retirePendingDeletions).toHaveBeenCalled();
  });

  /**
   * The Burrow authorized the connection, so a session exists — and then the
   * adapter's first `directory.watch` failed and the user is back on a list
   * with no way to end anything. A session left up here is one the phone goes
   * on keepaliving while holding one of the Burrow's slots.
   */
  it('ends the session when the adapter cannot stand up on it', async () => {
    fake.hasPriorUse = true;
    fake.listKnownBurrows.mockResolvedValue([await knownBurrow('burrow-1')]);
    fake.listBurrows.mockResolvedValue([{ burrowId: 'burrow-1', label: '', online: true }]);
    fake.adapterInit.mockRejectedValue(new Error('the directory did not answer'));
    await boot();
    await click(container, 'Sign in with passkey');

    await click(container, 'Connect');

    expect(alertText(container)).toContain('the directory did not answer');
    expect(buttonNamed(container, 'Connect')).not.toBeNull();
    expect(fake.adapterDispose).toHaveBeenCalled();
    expect(fake.clientClose).toHaveBeenCalled();
  });

  it('ends an authorized session when hello fails before adapter creation', async () => {
    fake.hasPriorUse = true;
    fake.listKnownBurrows.mockResolvedValue([await knownBurrow('burrow-1')]);
    fake.listBurrows.mockResolvedValue([{ burrowId: 'burrow-1', label: '', online: true }]);
    fake.hello.mockRejectedValue(new Error('hello refused'));
    await boot();
    await click(container, 'Sign in with passkey');
    await click(container, 'Connect');

    expect(alertText(container)).toContain('hello refused');
    expect(buttonNamed(container, 'Connect')).not.toBeNull();
    expect(fake.adapterInit).not.toHaveBeenCalled();
    expect(fake.clientClose).toHaveBeenCalled();
  });

  it('returns to sign-in when the cached proof key disappears', async () => {
    fake.hasPriorUse = true;
    fake.listKnownBurrows.mockResolvedValue([await knownBurrow('burrow-1')]);
    fake.listBurrows.mockResolvedValue([{ burrowId: 'burrow-1', label: '', online: true }]);
    fake.connect.mockRejectedValue(new PasskeyUnavailableError());
    await boot();
    await click(container, 'Sign in with passkey');
    await click(container, 'Connect');

    expect(alertText(container)).toContain('Sign in again');
    expect(buttonNamed(container, 'Sign in with passkey')).not.toBeNull();
    expect(fake.clientClose).toHaveBeenCalled();
  });

  it('ends the session and reports a terminal attachment failure on the Burrows list', async () => {
    fake.hasPriorUse = true;
    fake.listKnownBurrows.mockResolvedValue([await knownBurrow('burrow-1')]);
    fake.listBurrows.mockResolvedValue([{ burrowId: 'burrow-1', label: '', online: true }]);
    await boot();
    await click(container, 'Sign in with passkey');
    await click(container, 'Connect');
    await click(container, 'Fail attachment');

    expect(alertText(container)).toContain('terminal attach refused');
    expect(buttonNamed(container, 'Connect')).not.toBeNull();
    expect(fake.adapterDispose).toHaveBeenCalled();
    expect(fake.clientClose).toHaveBeenCalled();
  });
});

describe('leaving the scanner', () => {
  it('returns a signed-out phone to the auth screen', async () => {
    await boot();

    await click(container, SCAN_LABEL);
    expect(container.querySelector('#pocket-paste-code')).not.toBeNull();

    await click(container, 'Cancel');

    expect(buttonNamed(container, SCAN_LABEL)).not.toBeNull();
    expect(container.querySelector('#pocket-paste-code')).toBeNull();
  });

  it('returns a signed-in phone to its Burrows list', async () => {
    fake.hasPriorUse = true;
    await boot();
    await click(container, 'Sign in with passkey');

    await click(container, SCAN_LABEL);
    await click(container, 'Cancel');

    expect(buttonNamed(container, 'Refresh')).not.toBeNull();
  });

  it('lands on the list, saying why, when the read on the way back fails', async () => {
    fake.hasPriorUse = true;
    await boot();
    await click(container, 'Sign in with passkey');
    fake.listBurrows.mockRejectedValue(new Error('offline'));

    await click(container, SCAN_LABEL);
    await click(container, 'Cancel');

    expect(alertText(container)).toBe('offline');
    expect(buttonNamed(container, 'Refresh')).not.toBeNull();
    expect(container.querySelector('#pocket-paste-code')).toBeNull();
  });

  /**
   * Cancelling the wait is not a failure to report at the user: the ceremony
   * they abandoned has nothing left to say to them.
   */
  it('reads the list on the way back, since the scan may have signed in', async () => {
    // `onScanned` signs in and only reads the Burrows list on a path that reaches
    // pairing, so a scan that failed after sign-in has a session and no list.
    // Cancelling into an empty list would be a lie.
    const { url } = await invitationUrl();
    fake.setup.mockRejectedValue(new Error(SETUP_CODE_DEAD_MESSAGE));
    fake.listKnownBurrows.mockResolvedValue([await knownBurrow('burrow-1')]);
    fake.listBurrows.mockResolvedValue([{ burrowId: 'burrow-1', label: '', online: true }]);
    await boot();
    await click(container, SCAN_LABEL);
    const input = container.querySelector<HTMLInputElement>('#pocket-paste-code')!;
    act(() => setNativeFieldValue(input, url));
    act(() => {
      container.querySelector('form')!.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
    });
    await settle();
    // Setup failed but sign-in did not run; give the phone a session anyway,
    // as a scan that got past setup and failed later would have.
    fake.sessionToken = 'tok';

    await click(container, 'Cancel');

    expect(container.textContent).toContain('First laptop');
    expect(container.textContent).not.toContain(BURROWS_EMPTY);
  });

  it.each([
    {
      error: new DOMException('The passkey prompt was dismissed.', 'NotAllowedError'),
      auth: false,
    },
    { error: new SessionExpiredError(), auth: true },
    { error: new PasskeyUnavailableError(), auth: true },
  ])('handles a late $error.name after cancelling the pairing wait', async ({ error, auth }) => {
    const { url } = await invitationUrl();
    let rejectPair!: (error: Error) => void;
    fake.pair.mockImplementation((_invitation, _label, onCode) => {
      onCode?.('42');
      return new Promise<PairingResult>((_resolve, reject) => {
        rejectPair = reject;
      });
    });
    await boot();
    await pasteCode(url);
    await click(container, 'Cancel');
    rejectPair(error);
    await settle();

    expect(alertText(container)).toBe(auth ? error.message : null);
    expect(buttonNamed(container, 'Refresh') !== null).toBe(!auth);
    if (!auth) expect(buttonNamed(container, 'Refresh')!.disabled).toBe(false);
  });

  it('leaves no error behind when the waiting screen is cancelled', async () => {
    const { url } = await invitationUrl();
    let releasePair!: (result: PairingResult) => void;
    fake.pair.mockImplementation((_invitation, _label, onCode) => {
      onCode?.('42');
      return new Promise<PairingResult>((resolve) => {
        releasePair = resolve;
      });
    });
    await boot();
    await pasteCode(url);
    expect(container.textContent).toContain('42');

    await click(container, 'Cancel');
    releasePair({ ok: false, message: 'The computer did not answer.' });
    await settle();

    expect(alertText(container)).toBeNull();
    expect(buttonNamed(container, 'Refresh')).not.toBeNull();
  });
});

it('never opens a camera on a screen that is gone', async () => {
  // The scanner's own teardown is `ScanInvitation.test.tsx`'s; this is the one
  // thing only the app can prove — that leaving the screen unmounts it.
  const stopped: number[] = [];
  const startScan = async (video: HTMLVideoElement) => {
    (video as unknown as { srcObject: unknown }).srcObject = {
      getTracks: () => [{ stop: () => stopped.push(1) }],
    };
    return { stop: () => stopped.push(1) };
  };
  await boot({ startScan });

  await click(container, SCAN_LABEL);
  await click(container, 'Cancel');

  expect(stopped.length).toBeGreaterThan(0);
});

it('leads with the camera-bootstrap copy when the fragment brought us here', async () => {
  await boot({ arrivedByCamera: true });

  expect(container.textContent).toContain(CAMERA_BOOTSTRAP_MESSAGE);
  // Nothing was spent: the run has no token, and no Relay call was made.
  expect(fake.setup).not.toHaveBeenCalled();
  expect(fake.retireSetupToken).not.toHaveBeenCalled();
});

it('says the camera code went unused on the list a kept session lands on', async () => {
  // A phone already paired with one computer is who scans a second.
  fake.hasPriorUse = true;
  fake.sessionToken = 'stored';
  fake.listKnownBurrows.mockResolvedValue([await knownBurrow('burrow-1')]);
  fake.listBurrows.mockResolvedValue([{ burrowId: 'burrow-1', label: 'x', online: true }]);
  await boot({ arrivedByCamera: true });

  expect(rowFor(container, 'First laptop')).not.toBeNull();
  expect(container.textContent).toContain(CAMERA_BOOTSTRAP_MESSAGE);

  // Moot once the scan it asks for has been opened here.
  await click(container, SCAN_LABEL);
  await click(container, 'Cancel');
  expect(rowFor(container, 'First laptop')).not.toBeNull();
  expect(container.textContent).not.toContain(CAMERA_BOOTSTRAP_MESSAGE);
});

describe('the deployment read', () => {
  /** Hosted's Pocket must never build a peer before it knows it is Hosted's. */
  it('fails a Connect it has not completed, retryably, and reads again on the next', async () => {
    deploymentAnswers.push(
      () => Promise.reject(new TypeError('offline')),
      () => Promise.reject(new TypeError('offline')),
    );
    fake.hasPriorUse = true;
    fake.listKnownBurrows.mockResolvedValue([await knownBurrow('burrow-1', 'First laptop')]);
    fake.listBurrows.mockResolvedValue([{ burrowId: 'burrow-1', label: '', online: true }]);
    await boot();
    await click(container, 'Sign in with passkey');
    const readsAtMount = deploymentReads.mock.calls.length;

    await click(container, 'Connect');
    expect(alertText(container)).toBe(deploymentUnreachableMessage(location.host));
    expect(fake.connect).not.toHaveBeenCalled();
    expect(deploymentReads.mock.calls.length).toBe(readsAtMount + 1);

    await click(container, 'Connect');
    expect(fake.connect).toHaveBeenCalledWith('burrow-1');
    expect(deploymentReads.mock.calls.length).toBe(readsAtMount + 2);
  });

  it('spends nothing on a scan before the read completes', async () => {
    deploymentAnswers.push(
      () => Promise.reject(new TypeError('offline')),
      () => Promise.reject(new TypeError('offline')),
    );
    await boot();
    await pasteCode((await invitationUrl()).url);
    expect(alertText(container)).toBe(deploymentUnreachableMessage(location.host));
    expect(fake.setup).not.toHaveBeenCalled();
    expect(fake.signin).not.toHaveBeenCalled();
    expect(fake.pair).not.toHaveBeenCalled();
  });
});

describe('a Burrow the Relay no longer lists', () => {
  const REMOVED = BURROW_REMOVED_COPY['self-host'];
  const actionsIn = (row: HTMLElement) => [...row.querySelectorAll('button')].map((b) => b.textContent);

  async function signedIn(listed: Array<{ burrowId: string; label: string; online: boolean }>) {
    fake.hasPriorUse = true;
    fake.listKnownBurrows.mockResolvedValue([
      await knownBurrow('burrow-1', 'First laptop'),
      await knownBurrow('burrow-2', 'Second laptop'),
    ]);
    fake.listBurrows.mockResolvedValue(listed);
    await boot();
    await click(container, 'Sign in with passkey');
  }

  it('reads a record the list does not name as removed, offering Forget alone; a listed offline one is unchanged', async () => {
    await signedIn([{ burrowId: 'burrow-1', label: 'First laptop', online: false }]);

    expect(rowFor(container, 'Second laptop').textContent).toContain(REMOVED);
    expect(actionsIn(rowFor(container, 'Second laptop'))).toEqual(['Forget']);
    expect(rowFor(container, 'First laptop').textContent).toContain('Offline');
    expect(rowFor(container, 'First laptop').textContent).not.toContain(REMOVED);
    expect(actionsIn(rowFor(container, 'First laptop'))).toEqual(['Connect', 'Remove']);

    await click(container, 'Forget');
    expect(fake.forgetBurrow).toHaveBeenCalledWith('burrow-2');
  });

  it('marks another account’s record unlisted by this session as the normal offline row', async () => {
    fake.hasPriorUse = true;
    fake.listKnownBurrows.mockResolvedValue([
      await knownBurrow('burrow-1', 'First laptop'),
      await knownBurrow('burrow-9', 'Work laptop', 'other-account'),
    ]);
    fake.listBurrows.mockResolvedValue([{ burrowId: 'burrow-1', label: 'First laptop', online: true }]);
    await boot();
    await click(container, 'Sign in with passkey');

    expect(rowFor(container, 'Work laptop').textContent).not.toContain(REMOVED);
    expect(rowFor(container, 'Work laptop').textContent).toContain('Offline');
    expect(actionsIn(rowFor(container, 'Work laptop'))).toEqual(['Connect', 'Remove']);
  });

  it('uses the account that requested the list when the signed-in account changes during its read', async () => {
    fake.hasPriorUse = true;
    fake.listKnownBurrows.mockResolvedValue([
      await knownBurrow('burrow-1', 'First laptop'),
      await knownBurrow('burrow-9', 'Work laptop', 'other-account'),
    ]);
    fake.listBurrows.mockImplementation(async () => {
      // The request used owner's session; another sign-in finishes before its response.
      fake.accountId = 'other-account';
      return [{ burrowId: 'burrow-1', label: 'First laptop', online: true }];
    });
    await boot();
    await click(container, 'Sign in with passkey');

    expect(rowFor(container, 'Work laptop').textContent).not.toContain(REMOVED);
    expect(actionsIn(rowFor(container, 'Work laptop'))).toEqual(['Connect', 'Remove']);
  });

  it('marks nothing removed off a list that failed', async () => {
    fake.hasPriorUse = true;
    fake.listKnownBurrows.mockResolvedValue([await knownBurrow('burrow-1', 'First laptop')]);
    fake.listBurrows.mockRejectedValue(new Error('Couldn’t reach the Relay.'));
    await boot();
    await click(container, 'Sign in with passkey');
    expect(container.textContent).not.toContain(REMOVED);
  });

  it('says a Connect left unanswered was to a Burrow since removed, and only then', async () => {
    await signedIn([
      { burrowId: 'burrow-1', label: 'First laptop', online: true },
      { burrowId: 'burrow-2', label: 'Second laptop', online: true },
    ]);
    fake.connect.mockResolvedValue({ ok: false, message: BURROW_UNAVAILABLE_MESSAGE, pairingRequired: false });

    // Still listed, merely not answering: the sentence it always was.
    fake.listBurrows.mockResolvedValue([
      { burrowId: 'burrow-1', label: 'First laptop', online: false },
      { burrowId: 'burrow-2', label: 'Second laptop', online: true },
    ]);
    act(() => rowFor(container, 'First laptop').querySelector('button')!.click());
    await settle();
    expect(alertText(container)).toBe(BURROW_UNAVAILABLE_MESSAGE);

    // Removed while the Connect was out: the re-read says so.
    fake.listBurrows.mockResolvedValue([{ burrowId: 'burrow-1', label: 'First laptop', online: false }]);
    act(() => rowFor(container, 'Second laptop').querySelector('button')!.click());
    await settle();
    expect(alertText(container)).toBe(REMOVED);
    expect(actionsIn(rowFor(container, 'Second laptop'))).toEqual(['Forget']);
  });

  it('keeps the unanswered sentence when the re-read fails', async () => {
    await signedIn([{ burrowId: 'burrow-1', label: 'First laptop', online: true }]);
    fake.connect.mockResolvedValue({ ok: false, message: BURROW_UNAVAILABLE_MESSAGE, pairingRequired: false });
    fake.listBurrows.mockRejectedValue(new Error('Couldn’t reach the Relay.'));
    act(() => rowFor(container, 'First laptop').querySelector('button')!.click());
    await settle();
    expect(alertText(container)).toBe(BURROW_UNAVAILABLE_MESSAGE);
  });
});

describe('forgetting this phone', () => {
  beforeEach(async () => {
    fake.hasPriorUse = true;
    fake.sessionToken = 'stored';
    fake.listKnownBurrows.mockResolvedValue([await knownBurrow('burrow-1')]);
    fake.listBurrows.mockResolvedValue([{ burrowId: 'burrow-1', label: 'x', online: true }]);
  });

  const confirmation = () => container.querySelector('[role="group"]');

  it('asks first, and Cancel forgets nothing', async () => {
    await boot();

    await click(container, FORGET_PHONE_LABEL);

    expect(confirmation()?.textContent).toContain(FORGET_PHONE_TITLE);
    expect(fake.forgetThisPhone).not.toHaveBeenCalled();
    // The question replaces both exits rather than sitting beside them.
    expect(buttonNamed(container, 'Sign out')).toBeNull();

    await click(container, 'Cancel');

    expect(confirmation()).toBeNull();
    expect(fake.forgetThisPhone).not.toHaveBeenCalled();
    expect(fake.unsubscribePush).not.toHaveBeenCalled();
    expect(rowFor(container, 'First laptop')).not.toBeNull();
  });

  it('forgets every record, drops the push subscription, and lands on the auth screen', async () => {
    await boot();

    await click(container, FORGET_PHONE_LABEL);
    await click(container, FORGET_PHONE_CONFIRM);

    expect(fake.forgetThisPhone).toHaveBeenCalledOnce();
    expect(fake.unsubscribePush).toHaveBeenCalledOnce();
    expect(container.textContent).not.toContain(BURROWS_TITLE);
    expect(buttonNamed(container, SCAN_LABEL)).not.toBeNull();
    expect(alertText(container)).toBeNull();
  });

  it('stays signed in on the list, saying why, when forgetting fails', async () => {
    fake.forgetThisPhone.mockRejectedValue(new Error('storage unavailable'));
    await boot();

    await click(container, FORGET_PHONE_LABEL);
    await click(container, FORGET_PHONE_CONFIRM);

    expect(alertText(container)).toBe('storage unavailable');
    expect(fake.unsubscribePush).not.toHaveBeenCalled();
    expect(container.textContent).toContain(BURROWS_TITLE);
    expect(buttonNamed(container, FORGET_PHONE_CONFIRM)).not.toBeNull();
  });
});
