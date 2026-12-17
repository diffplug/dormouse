/**
 * @vitest-environment jsdom
 */
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BURROW_REMOVED_COPY,
  BURROWS_EMPTY,
  CAMERA_BOOTSTRAP_MESSAGE,
  BurrowsView,
  FORGET_PHONE_LABEL,
  PUSH_RELAY_DISABLED,
  SCAN_LABEL,
  SetupOrSignin,
  pushNoticeState,
  type BurrowView,
  type PushConfigStatus,
} from './App';
import type { PocketDeployment } from './deployment';
import { PairingCodeView } from './views';
import type { PushAvailability } from '../client/push-subscribe';
import {
  BURROWS,
  buttonNamed as buttonNamedIn,
  pairingCode as pairingCodeIn,
  rowFor as rowForIn,
} from './app-test-utils';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderBurrows(
  overrides: {
    burrows?: BurrowView[];
    busy?: string | null;
    isPushSubscribed?: (burrowId: string) => boolean;
    pushState?: PushAvailability | null;
    pushConfigStatus?: PushConfigStatus;
    onScan?: () => void;
    onConnect?: (burrow: BurrowView) => void;
    onForget?: (burrow: BurrowView) => void;
    onEnablePush?: () => void;
    onRetryPushConfig?: () => void;
    deployment?: PocketDeployment;
  } = {},
) {
  act(() => {
    root.render(
      <StrictMode>
        <BurrowsView
          burrows={overrides.burrows ?? BURROWS}
          deployment={overrides.deployment}
          busy={overrides.busy ?? null}
          error={null}
          isPushSubscribed={overrides.isPushSubscribed ?? (() => false)}
          // Not `??`: an explicit null is "the browser has not been asked yet",
          // which is one of the states under test.
          pushState={overrides.pushState !== undefined ? overrides.pushState : 'ready'}
          pushConfigStatus={overrides.pushConfigStatus ?? 'ready'}
          onRefresh={() => undefined}
          onScan={overrides.onScan ?? (() => undefined)}
          onConnect={overrides.onConnect ?? (() => undefined)}
          onForget={overrides.onForget ?? (() => undefined)}
          onEnablePush={overrides.onEnablePush ?? (() => undefined)}
          onRetryPushConfig={overrides.onRetryPushConfig ?? (() => undefined)}
          onSignOut={() => undefined}
          onForgetThisPhone={() => undefined}
        />
      </StrictMode>,
    );
  });
}

/** Two Burrows, the second of which the laptop has forgotten. */
const NEEDS_PAIRING: BurrowView[] = [
  BURROWS[0]!,
  { ...BURROWS[1]!, needsPairing: true },
];

/**
 * One Burrow's row, found through that Burrow's label rather than by document
 * order — the assertions are about which Burrow owns which state, so they must
 * not silently pass if the rows are reordered.
 */
function rowFor(label: string): HTMLElement {
  return rowForIn(container, label);
}

/** The labels of a row's action buttons, in order. */
function actionsIn(row: HTMLElement): string[] {
  return [...row.querySelectorAll('button')].map((button) => button.textContent ?? '');
}

/**
 * The one push card, found by its title. Both titles are matched, so a card
 * that rendered the wrong one still fails on its body rather than on absence.
 */
function pushCard(): HTMLElement | null {
  return (
    [...container.querySelectorAll<HTMLElement>('div.rounded-lg')].find((el) =>
      /^(Turn on push notifications|Push notifications are off)$/.test(
        el.firstElementChild?.textContent ?? '',
      ),
    ) ?? null
  );
}

function renderAuth(
  overrides: {
    hasPriorUse?: boolean;
    arrivedByCamera?: boolean;
    passkeyAlreadyRegistered?: boolean;
    needsInstall?: boolean;
    busy?: string | null;
    error?: string | null;
    onScan?: () => void;
    onSignin?: () => void;
  } = {},
) {
  act(() => {
    root.render(
      <StrictMode>
        <SetupOrSignin
          busy={overrides.busy ?? null}
          error={overrides.error ?? null}
          hasPriorUse={overrides.hasPriorUse ?? false}
          arrivedByCamera={overrides.arrivedByCamera ?? false}
          passkeyAlreadyRegistered={overrides.passkeyAlreadyRegistered ?? false}
          needsInstall={overrides.needsInstall ?? false}
          onScan={overrides.onScan ?? (() => undefined)}
          onSignin={overrides.onSignin ?? (() => undefined)}
        />
      </StrictMode>,
    );
  });
}

function buttonNamed(label: string | RegExp): HTMLButtonElement | null {
  return buttonNamedIn(container, label);
}

/**
 * The install guidance block, found by its heading. Matched on containment
 * rather than the exact string so a reworded title cannot turn the negative
 * assertions below into vacuous passes.
 */
function installNotice(): HTMLElement | null {
  return (
    [...container.querySelectorAll<HTMLElement>('div')].find((el) =>
      /Home Screen/.test(el.firstElementChild?.textContent ?? ''),
    ) ?? null
  );
}

describe('SetupOrSignin: scanning versus signing in', () => {
  /**
   * There is no setup password and no typed credential left: pointing the
   * phone at the computer is both the account setup and the pairing, so a
   * browser holding nothing has exactly one thing it can do.
   */
  it('leads with the scanner when this browser holds no passkey material', () => {
    const onScan = vi.fn();
    renderAuth({ hasPriorUse: false, onScan });

    expect(container.textContent).toContain('Set up this phone');
    expect(container.textContent).not.toContain('Welcome back');
    expect(container.querySelector('input')).toBeNull();

    act(() => buttonNamed(SCAN_LABEL)!.click());
    expect(onScan).toHaveBeenCalledOnce();
  });

  it('keeps sign-in reachable on a first run, for a passkey that synced here', () => {
    const onSignin = vi.fn();
    renderAuth({ hasPriorUse: false, onSignin });

    act(() => buttonNamed('Sign in with passkey')!.click());

    expect(onSignin).toHaveBeenCalledOnce();
  });

  it('leads with sign-in on a return visit, and still offers the scanner', () => {
    const onScan = vi.fn();
    renderAuth({ hasPriorUse: true, onScan });

    expect(container.textContent).toContain('Welcome back');
    // A signed-in phone still scans — to pair a computer it has not met.
    act(() => buttonNamed(SCAN_LABEL)!.click());
    expect(onScan).toHaveBeenCalledOnce();
  });

  /**
   * `excludeCredentials` carries what the *Relay* holds, so an authenticator
   * refusing over it is proof a sign-in from this device works — where an empty
   * store is merely unproven.
   */
  it('lets a registered passkey outrank an empty store', () => {
    renderAuth({ hasPriorUse: false, passkeyAlreadyRegistered: true });

    expect(container.textContent).toContain('Welcome back');
  });

  it('locks every action while a ceremony this screen started is running', () => {
    renderAuth({ busy: 'pair' });

    expect(buttonNamed(SCAN_LABEL)).toBeNull();
    expect(buttonNamed('…')!.disabled).toBe(true);
    expect(buttonNamed('Sign in with passkey')!.disabled).toBe(true);
  });
});

describe('SetupOrSignin after a native-camera arrival', () => {
  /**
   * The fragment is already erased and its token unspent, so the only thing
   * this run can do is say where the scan actually has to happen — on iOS the
   * installed app is a different storage partition from the tab a camera opens.
   */
  it('says to scan again from inside Pocket', () => {
    renderAuth({ arrivedByCamera: true });

    expect(container.textContent).toContain(CAMERA_BOOTSTRAP_MESSAGE);
    expect(buttonNamed(SCAN_LABEL)).not.toBeNull();
  });

  it('says it on a returning browser too, where sign-in still leads', () => {
    renderAuth({ arrivedByCamera: true, hasPriorUse: true });

    expect(container.textContent).toContain(CAMERA_BOOTSTRAP_MESSAGE);
    expect(container.textContent).toContain('Welcome back');
  });

  it('stays quiet on an ordinary visit', () => {
    renderAuth({ arrivedByCamera: false });

    expect(container.textContent).not.toContain(CAMERA_BOOTSTRAP_MESSAGE);
  });
});

describe('SetupOrSignin install guidance', () => {
  it('warns before the scan, not after it, when iOS needs the install first', () => {
    // The point of putting it here: the passkey a scan mints lands in whichever
    // partition creates it.
    renderAuth({ hasPriorUse: false, needsInstall: true });

    const notice = installNotice();
    const scan = buttonNamed(SCAN_LABEL);
    expect(notice).not.toBeNull();
    // Strictly before, not merely "not after": a notice that *contained* the
    // action would also satisfy FOLLOWING while saying nothing about order.
    expect(notice!.compareDocumentPosition(scan!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notice!.contains(scan!)).toBe(false);
  });

  it('warns before the camera notice too, the one arrival that shows both', () => {
    // iOS Safari, opened by the phone's own camera: the camera notice sends the
    // reader to the scan button, and scanning here before installing mints the
    // passkey in the wrong partition — the trap the install notice exists for.
    renderAuth({ hasPriorUse: false, needsInstall: true, arrivedByCamera: true });

    const notice = installNotice();
    const camera = [...container.querySelectorAll<HTMLElement>('div')].find(
      (el) => el.textContent === CAMERA_BOOTSTRAP_MESSAGE,
    );
    expect(notice).not.toBeNull();
    expect(camera).not.toBeUndefined();
    expect(notice!.compareDocumentPosition(camera!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('stays quiet on a return visit, which mints no passkey', () => {
    renderAuth({ hasPriorUse: true, needsInstall: true });

    expect(installNotice()).toBeNull();
  });

  it('stays advice rather than a gate — the scan is still offered', () => {
    const onScan = vi.fn();
    renderAuth({ hasPriorUse: false, needsInstall: true, onScan });

    const scan = buttonNamed(SCAN_LABEL)!;
    expect(scan.disabled).toBe(false);
    act(() => scan.click());
    expect(onScan).toHaveBeenCalledOnce();
  });

  it('says nothing when the app is installed', () => {
    renderAuth({ hasPriorUse: false, needsInstall: false });

    expect(installNotice()).toBeNull();
  });
});

describe('the two-digit waiting screen', () => {
  /**
   * The laptop's modal tells the user to cancel if the phone is showing no
   * code, so this screen is the one that has to be unmistakable.
   */
  it('shows the digits and what to do with them', () => {
    act(() => {
      root.render(
        <StrictMode>
          <PairingCodeView code="07" onCancel={() => undefined} />
        </StrictMode>,
      );
    });

    // Matched on the live region's accessible name, not on the sentence beside
    // it: the identity of this screen is an accessibility contract, and the copy
    // around it is not (`PAIRING_CODE_LABEL`).
    expect(pairingCodeIn(container)).toBe('07');
  });

  it('offers a way out while the outcome is still pending', () => {
    const onCancel = vi.fn();
    act(() => {
      root.render(
        <StrictMode>
          <PairingCodeView code="42" onCancel={onCancel} />
        </StrictMode>,
      );
    });

    act(() => buttonNamed('Cancel')!.click());

    expect(onCancel).toHaveBeenCalledOnce();
  });
});

describe('BurrowsView actions', () => {
  it('offers Connect on a paired row and Pair again where authorization is gone', () => {
    renderBurrows({ burrows: NEEDS_PAIRING });

    expect(actionsIn(rowFor('First laptop'))).toEqual(['Connect', 'Remove']);
    expect(actionsIn(rowFor('Second laptop'))).toEqual(['Pair again', 'Remove']);
  });

  it('sends Pair again to the scanner, which is where pairing starts', () => {
    const onScan = vi.fn();
    const onConnect = vi.fn();
    renderBurrows({ burrows: NEEDS_PAIRING, onScan, onConnect });

    act(() => rowFor('Second laptop').querySelector('button')!.click());

    expect(onScan).toHaveBeenCalledOnce();
    expect(onConnect).not.toHaveBeenCalled();
  });

  it('routes Connect to the Burrow whose row it belongs to', () => {
    const onConnect = vi.fn();
    renderBurrows({ onConnect });

    act(() => rowFor('Second laptop').querySelector('button')!.click());

    expect(onConnect).toHaveBeenCalledWith(BURROWS[1]);
  });

  it('removes a record locally, whatever the Burrow is doing', () => {
    const onForget = vi.fn();
    const offline: BurrowView[] = [{ ...BURROWS[0]!, online: false }];
    renderBurrows({ burrows: offline, onForget });

    const remove = [...rowFor('First laptop').querySelectorAll('button')].at(-1)!;
    expect(remove.disabled).toBe(false);
    act(() => remove.click());
    // Remove sits beside Connect and cannot be undone from the phone.
    expect(onForget).not.toHaveBeenCalled();
    const confirm = container.querySelector('[role="group"]')!;
    expect(confirm.textContent).toContain('Remove First laptop from this phone?');

    act(() => [...confirm.querySelectorAll('button')].find((b) => b.textContent === 'Remove')!.click());

    expect(onForget).toHaveBeenCalledWith(offline[0]);
  });

  it('keeps the record when the Remove question is cancelled', () => {
    const onForget = vi.fn();
    renderBurrows({ onForget });

    act(() => [...rowFor('Second laptop').querySelectorAll('button')].at(-1)!.click());
    act(() => buttonNamed('Cancel')!.click());

    expect(container.querySelector('[role="group"]')).toBeNull();
    expect(onForget).not.toHaveBeenCalled();
  });

  it('focuses Remove\'s Cancel, and Esc cancels back to the Remove that asked', () => {
    const onForget = vi.fn();
    renderBurrows({ onForget });

    const remove = [...rowFor('Second laptop').querySelectorAll('button')].at(-1)!;
    act(() => remove.click());
    expect(document.activeElement).toBe(buttonNamed('Cancel'));

    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    expect(container.querySelector('[role="group"]')).toBeNull();
    expect(document.activeElement).toBe(remove);
    expect(onForget).not.toHaveBeenCalled();
  });

  it('focuses Forget this phone\'s Cancel, and Esc returns focus to its opener', () => {
    renderBurrows();

    act(() => buttonNamed(FORGET_PHONE_LABEL)!.click());
    expect(document.activeElement).toBe(buttonNamed('Cancel'));

    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    expect(container.querySelector('[role="group"]')).toBeNull();
    expect(document.activeElement).toBe(buttonNamed(FORGET_PHONE_LABEL));
  });

  it('leaves Connect and Pair again tappable on a row read as offline', () => {
    // The online flag is only as fresh as the last list read: a computer that
    // woke since must not need a Refresh before it can be reached.
    const onConnect = vi.fn();
    const offline: BurrowView[] = [
      { ...BURROWS[0]!, online: false },
      { ...BURROWS[1]!, online: false, needsPairing: true },
    ];
    renderBurrows({ burrows: offline, onConnect });

    expect(rowFor('First laptop').textContent).toContain('Offline');
    expect(rowFor('First laptop').querySelector('button')!.disabled).toBe(false);
    expect(rowFor('Second laptop').querySelector('button')!.disabled).toBe(false);
    act(() => rowFor('First laptop').querySelector('button')!.click());
    expect(onConnect).toHaveBeenCalledWith(offline[0]);
  });

  it('offers a removed row Forget alone, enabled offline, naming who removed it', () => {
    const onForget = vi.fn();
    const removed: BurrowView[] = [{ ...BURROWS[0]!, online: false, removed: true }];
    for (const deployment of ['hosted', 'self-host'] as const) {
      renderBurrows({ burrows: removed, onForget, deployment });
      expect(rowFor('First laptop').textContent).toContain(BURROW_REMOVED_COPY[deployment]);
      expect(actionsIn(rowFor('First laptop'))).toEqual(['Forget']);
    }
    act(() => rowFor('First laptop').querySelector('button')!.click());
    expect(onForget).toHaveBeenCalledWith(removed[0]);
  });

  it('offers the scanner from the list, paired Burrows or none', () => {
    const onScan = vi.fn();
    renderBurrows({ burrows: [], onScan });

    expect(container.textContent).toContain(BURROWS_EMPTY);
    act(() => buttonNamed(SCAN_LABEL)!.click());
    expect(onScan).toHaveBeenCalledOnce();
  });
});

describe('the one push card on the Burrows view', () => {
  it('offers once for the whole device, not once per Burrow', () => {
    // The permission prompt and the PushSubscription belong to the whole
    // service-worker scope, so asking per Burrow asks for the same thing twice.
    renderBurrows();

    expect(
      [...container.querySelectorAll('button')].filter(
        (b) => b.textContent === 'Enable push notifications',
      ),
    ).toHaveLength(1);
  });

  it('registers every paired Burrow from the one tap', () => {
    const onEnablePush = vi.fn();
    renderBurrows({ onEnablePush });

    act(() => buttonNamed('Enable push notifications')!.click());

    // No Burrow argument to get wrong: the handler reads the paired set itself.
    expect(onEnablePush).toHaveBeenCalledOnce();
    expect(onEnablePush).toHaveBeenCalledWith();
  });

  it('keeps offering while any paired Burrow still lacks a Relay row', () => {
    // A PushSubscription is scope-wide, so a browser that can receive push says
    // nothing about which Burrows hold a row. The row marker is what names the
    // Burrow the card is still offering to register.
    renderBurrows({ isPushSubscribed: (burrowId) => burrowId === 'burrow-1' });

    expect(buttonNamed('Enable push notifications')).not.toBeNull();
    expect(rowFor('First laptop').textContent).toContain('Push on');
    expect(rowFor('Second laptop').textContent).not.toContain('Push on');
  });

  it('settles to one line once every paired Burrow holds a row', () => {
    renderBurrows({ isPushSubscribed: () => true });

    expect(container.textContent).toContain('Push notifications on.');
    expect(pushCard()).toBeNull();
    expect(buttonNamed('Enable push notifications')).toBeNull();
  });

  it('counts only paired Burrows, which are the only ones with a row to hold', () => {
    renderBurrows({
      burrows: NEEDS_PAIRING,
      isPushSubscribed: (burrowId) => burrowId === 'burrow-1',
    });

    expect(container.textContent).toContain('Push notifications on.');
    expect(buttonNamed('Enable push notifications')).toBeNull();
  });

  it('says nothing at all until something is paired', () => {
    renderBurrows({ burrows: NEEDS_PAIRING.map((h) => ({ ...h, needsPairing: true })) });

    expect(pushCard()).toBeNull();
    expect(container.textContent).not.toContain('Push notifications on.');
  });

  it('explains an unavailable reason instead of offering a tap that cannot work', () => {
    renderBurrows({ pushState: 'denied' });

    expect(pushCard()!.textContent).toContain('blocked');
    expect(buttonNamed('Enable push notifications')).toBeNull();
  });

  it('reports a Relay with push disabled rather than the browser state', () => {
    renderBurrows({ pushConfigStatus: 'disabled' });

    expect(pushCard()!.textContent).toContain(PUSH_RELAY_DISABLED);
    expect(buttonNamed('Enable push notifications')).toBeNull();
  });

  it('leaves needs-install to the install notice rather than doubling it', () => {
    // The card for that state would have said "see above" and nothing else.
    renderBurrows({ pushState: 'needs-install' });

    expect(container.textContent).toContain('Add Dormouse to your Home Screen');
    expect(pushCard()).toBeNull();
  });

  it('does not advise installing when the Relay cannot push at all', () => {
    // The install ritual the notice describes would end at the same "push is
    // disabled" copy — advice and card must not contradict each other.
    renderBurrows({ pushState: 'needs-install', pushConfigStatus: 'disabled' });

    expect(container.textContent).not.toContain('Add Dormouse to your Home Screen');
    expect(pushCard()!.textContent).toContain(PUSH_RELAY_DISABLED);
  });

  it('does not offer Enable until the VAPID key is cached', () => {
    renderBurrows({ pushConfigStatus: 'loading' });

    expect(pushCard()!.textContent).toContain('Checking whether this Relay can send push');
    expect(buttonNamed('Enable push notifications')).toBeNull();
  });

  it('retries config separately from the permission-triggering Enable tap', () => {
    const onRetryPushConfig = vi.fn();
    renderBurrows({ pushConfigStatus: 'error', onRetryPushConfig });

    expect(pushCard()!.textContent).toContain('Could not check');
    expect(buttonNamed('Enable push notifications')).toBeNull();
    act(() => buttonNamed('Retry')!.click());
    expect(onRetryPushConfig).toHaveBeenCalledOnce();
  });

  it('locks the tap while a subscribe is in flight', () => {
    renderBurrows({ busy: 'push' });

    expect(buttonNamed('Enable push notifications')).toBeNull();
    expect(buttonNamed('…')!.disabled).toBe(true);
  });
});

/** `pushNoticeState`'s inputs, with an eligible unregistered device as the base. */
function noticeState(
  overrides: Partial<Parameters<typeof pushNoticeState>[0]> = {},
): ReturnType<typeof pushNoticeState> {
  return pushNoticeState({
    pairedBurrowIds: ['burrow-1'],
    isPushSubscribed: () => false,
    availability: 'ready',
    configStatus: 'ready',
    ...overrides,
  });
}

describe('pushNoticeState', () => {
  /**
   * The wall banner and the Burrow row used to restate the same availability and
   * config gate side by side, staying equal only by parallel edits — while the
   * spec claimed they matched exactly. One card reads one predicate; this is
   * the matrix that pins every cell of it.
   */
  it('offers only where a tap could reach the permission prompt', () => {
    const availabilities: (PushAvailability | null)[] = [
      'ready',
      'denied',
      'unsupported',
      'no-worker',
      'needs-install',
      null,
    ];
    for (const availability of availabilities) {
      for (const configStatus of ['ready', 'loading', 'disabled', 'error'] as const) {
        const offers = noticeState({ availability, configStatus })?.kind === 'offer';
        expect(offers).toBe(availability === 'ready' && configStatus === 'ready');

        // And the card renders exactly what the predicate decided.
        renderBurrows({ pushState: availability, pushConfigStatus: configStatus });
        expect(buttonNamed('Enable push notifications') !== null).toBe(offers);
      }
    }
  });

  it('says nothing before the browser has been asked, in either direction', () => {
    // Unprobed is not "cannot", and it is not permission to ask either.
    expect(noticeState({ availability: null })).toBeNull();
    expect(noticeState({ availability: null, isPushSubscribed: () => true })).toBeNull();
  });

  it('lets a push-disabled Relay outrank a Relay row this device still holds', () => {
    // The rows survive a Relay restarted without VAPID keys; the delivery does
    // not, so "Push notifications on." would be a lie.
    expect(noticeState({ configStatus: 'disabled', isPushSubscribed: () => true })).toEqual({
      kind: 'blocked',
      reason: PUSH_RELAY_DISABLED,
    });
  });

  it('settles only when every paired Burrow holds a row', () => {
    const isPushSubscribed = (burrowId: string) => burrowId === 'burrow-1';
    expect(noticeState({ isPushSubscribed })?.kind).toBe('on');
    expect(noticeState({ pairedBurrowIds: ['burrow-1', 'burrow-2'], isPushSubscribed })?.kind).toBe(
      'offer',
    );
  });
});
