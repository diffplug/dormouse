/**
 * @vitest-environment jsdom
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPlatform, setPlatform } from '../lib/platform';
import { FakePtyAdapter } from '../lib/platform/fake-adapter';
import { MANAGED_VOICES } from '../lib/platform/managed-voice-types';
import { makeStubManagedVoicePort } from '../lib/platform/test-ports';
import {
  UNENROLLED_STATUS,
  enrolledStatus,
  makeStubBurrowLink,
  type PrimedBurrow,
} from '../host/remote/test-burrow-link';
import { DEFAULT_RELAY_ORIGIN } from '../host/relay-origin';
import type { BurrowConsoleStatus } from '../host/remote/service-protocol';
import { networkPolicyResult, nothingPolicy } from '../remote/network-policy';
import { HOSTED_APPROVAL_ENDED_COPY, HOSTED_ENROLLMENT_CODE_LABEL } from './HostedEnrollment';
import { MANAGED_VOICE_DISCLOSURE, ManagedVoiceSection, NO_PLAN_COPY } from './ManagedVoiceSection';
import { AlarmSettingsSection } from './SettingsDialog';
import { EscapeLayers, escapeTopLayer } from './escape-layers';
import { stubResizeObserver } from './wall/wall-test-utils';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

const text = () => container.textContent ?? '';
const button = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);

/** A Hosted build's Burrow, enrolled with Hosted and connected. */
const ENROLLED: BurrowConsoleStatus = enrolledStatus({
  relayOrigin: DEFAULT_RELAY_ORIGIN,
  relayMode: 'hosted',
  accountOrigin: 'https://hosted.dormouse.sh',
});

/** Render with a managed-voice port and a Burrow service, recording every command it hears. */
async function render(
  primed: PrimedBurrow,
  voice = makeStubManagedVoicePort(true),
  onShowNetwork?: () => void,
) {
  const link = makeStubBurrowLink(primed);
  const command = vi.spyOn(link, 'command');
  const adapter = Object.assign(new FakePtyAdapter(), { managedVoice: voice, burrow: link });
  setPlatform(adapter);
  await act(async () => root.render(<ManagedVoiceSection onShowNetwork={onShowNetwork} />));
  await act(async () => {});
  return { command, voice };
}

beforeEach(() => {
  stubResizeObserver(400);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  // Unmounting drops the stores' last subscriber, which resets them.
  await act(async () => root.unmount());
  container.remove();
});

describe('ManagedVoiceSection', () => {
  it('renders nothing where the build has no managed voice', async () => {
    setPlatform(new FakePtyAdapter());
    await act(async () => root.render(<ManagedVoiceSection />));
    expect(container.innerHTML).toBe('');
  });

  it('states what leaves the machine, then enrolls with the suggested name, no paste field', async () => {
    const { command, voice } = await render({ status: UNENROLLED_STATUS }, makeStubManagedVoicePort(false));
    const begin = vi.spyOn(voice, 'beginEnrollment');
    expect(text()).toContain(MANAGED_VOICE_DISCLOSURE);
    expect(text()).toContain('though no limit is guaranteed');
    expect(container.querySelector('input')).toBeNull();

    await act(async () => button('Turn on Natural Voice')!.click());
    expect(begin).toHaveBeenCalledOnce();
    expect(command).not.toHaveBeenCalledWith('beginHostedEnrollment', expect.anything());
  });

  it('under Nothing, explains and points at Network rather than enrolling', async () => {
    const onShowNetwork = vi.fn();
    const { command } = await render(
      { status: UNENROLLED_STATUS, network: networkPolicyResult(nothingPolicy(), 'hosted', []) },
      makeStubManagedVoicePort(false),
      onShowNetwork,
    );
    expect(text()).toContain('Choose Local networks or Anywhere in');
    expect(button('Turn on Natural Voice')).toBeUndefined();
    await act(async () => button('Network')!.click());
    expect(onShowNetwork).toHaveBeenCalledOnce();
    expect(command).not.toHaveBeenCalledWith('beginHostedEnrollment', expect.anything());
  });

  it('enrolled under Nothing, never claims Natural Voice is on', async () => {
    await render({ status: ENROLLED, network: networkPolicyResult(nothingPolicy(), 'hosted', []) });
    expect(text()).toContain('Natural Voice is turned on for this computer.');
    expect(text()).not.toContain('Natural Voice is on.');
  });

  it('enrolled, picks a voice from the curated set, handing focus back to the busy trigger', async () => {
    const { voice } = await render({ status: ENROLLED });
    expect(text()).toContain('Natural Voice is on.');
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label^="Natural Voice:"]')!;
    trigger.focus();
    await act(async () => trigger.click());
    const rows = [...container.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(rows.map((row) => row.textContent)).toEqual(MANAGED_VOICES.map((v, index) => `${v.name} (${v.description})[${index + 1}]`));
    const configure = vi.spyOn(voice, 'configure').mockReturnValue(new Promise(() => {}));
    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true, cancelable: true }));
    });
    expect(configure).toHaveBeenCalledWith({ voiceId: MANAGED_VOICES[2]!.id });
    expect(document.activeElement).toBe(container.querySelector('button[aria-label^="Natural Voice:"]'));
  });

  it('uses voice entitlement independently of the relay socket', async () => {
    await render({ status: { ...ENROLLED, connection: 'not-entitled' } });
    expect(text()).not.toContain(NO_PLAN_COPY);
  });

  it('shows plans when speak refuses the voice entitlement', async () => {
    await render({ status: ENROLLED }, makeStubManagedVoicePort(true, true));
    expect(text()).toContain(NO_PLAN_COPY);
    const openExternal = vi.fn();
    Object.assign(getPlatform(), { openExternal });
    await act(async () => button('See Hosted plans')!.click());
    expect(openExternal).toHaveBeenCalledWith('https://dormouse.sh/hosted/?ref=settings-voice#pricing');
  });

  it('offers voice independently when remote control is already enrolled', async () => {
    await render({ status: ENROLLED }, makeStubManagedVoicePort(false));
    expect(button('Turn on Natural Voice')).toBeDefined();
    expect(container.querySelector('button[aria-label^="Natural Voice:"]')).toBeNull();
  });

  it('disconnects voice after confirming without clearing remote control', async () => {
    const { command, voice } = await render({ status: ENROLLED });
    const disconnect = vi.spyOn(voice, 'disconnect');
    await act(async () => button('Turn off')!.click());
    expect(text()).toContain('Alarms will use your system voice.');
    expect(command).not.toHaveBeenCalledWith('clearEnrollment');
    await act(async () => button('Turn off')!.click());
    expect(disconnect).toHaveBeenCalledOnce();
    expect(command).not.toHaveBeenCalledWith('clearEnrollment');
  });
  it('focuses Cancel in the confirm, and a dialog\'s Escape cancels it, handing focus back to Turn off', async () => {
    const layers: (() => void)[] = [];
    setPlatform(Object.assign(new FakePtyAdapter(), { managedVoice: makeStubManagedVoicePort(true), burrow: makeStubBurrowLink({ status: ENROLLED }) }));
    await act(async () => root.render(<EscapeLayers value={layers}><ManagedVoiceSection /></EscapeLayers>));
    await act(async () => {});
    await act(async () => button('Turn off')!.click());
    expect(document.activeElement).toBe(button('Cancel'));
    await act(async () => { expect(escapeTopLayer(layers)).toBe(true); });
    expect(text()).not.toContain('Alarms will use your system voice.');
    expect(document.activeElement).toBe(button('Turn off'));
    expect(escapeTopLayer(layers)).toBe(false);
  });

  it('passes the dialog\'s Escape on while a search hides the confirm', async () => {
    const layers: (() => void)[] = [];
    setPlatform(Object.assign(new FakePtyAdapter(), { managedVoice: makeStubManagedVoicePort(true), burrow: makeStubBurrowLink({ status: ENROLLED }) }));
    await act(async () => root.render(<EscapeLayers value={layers}><section><ManagedVoiceSection /></section></EscapeLayers>));
    await act(async () => {});
    await act(async () => button('Turn off')!.click());
    container.querySelector('section')!.hidden = true;
    expect(escapeTopLayer(layers)).toBe(false);
    expect(text()).toContain('Alarms will use your system voice.');
  });

  it('keeps a failed voice disconnect visible and retryable without clearing remote control', async () => {
    const { voice, command } = await render({ status: ENROLLED });
    const original = voice.status()!;
    const disconnect = vi.spyOn(voice, 'disconnect').mockImplementation(async () => {
      vi.spyOn(voice, 'status').mockReturnValue({ ...original, configured: false, disconnectFailed: true });
      await voice.configure({ voiceId: original.voiceId }); // Broadcast the failed-clear status.
      return { ok: false, message: 'Disconnecting did not finish.' };
    });
    await act(async () => button('Turn off')!.click());
    await act(async () => button('Turn off')!.click());
    expect(text()).toContain('Disconnecting did not finish.');
    expect(button('Turn on Natural Voice')).toBeUndefined();
    await act(async () => button('Retry')!.click());
    expect(disconnect).toHaveBeenCalledTimes(2);
    expect(command).not.toHaveBeenCalledWith('clearEnrollment');
  });

  it('shows the digits to type at the account in remote control’s view, and its endings in voice’s words', async () => {
    const waiting = makeStubManagedVoicePort(false, false, {
      enrollment: {
        status: 'waiting',
        confirmDigits: '47',
        verificationUrl: 'https://hosted.dormouse.sh/enroll?purpose=voice#7KQM-X4TD',
        expiresAt: Date.now() + 10 * 60_000,
        accountFull: false,
      },
    });
    const { voice } = await render({ status: UNENROLLED_STATUS }, waiting);
    expect(container.querySelector(`[aria-label="${HOSTED_ENROLLMENT_CODE_LABEL}"]`)?.textContent).toBe('47');
    expect(button('Turn on Natural Voice')).toBeUndefined();
    const cancel = vi.spyOn(voice, 'cancelEnrollment');
    await act(async () => button('Cancel')!.click());
    expect(cancel).toHaveBeenCalledOnce();

    await act(async () => root.unmount());
    root = createRoot(container);
    await render(
      { status: UNENROLLED_STATUS },
      makeStubManagedVoicePort(false, false, { enrollment: { status: 'ended', reason: 'mismatch' } }),
    );
    expect(text()).toContain(HOSTED_APPROVAL_ENDED_COPY.voice.mismatch);
    expect(button('Turn on Natural Voice')).toBeDefined();

    // A refusal for want of a plan links the plans, from the voice setting.
    await act(async () => root.unmount());
    root = createRoot(container);
    await render(
      { status: UNENROLLED_STATUS },
      makeStubManagedVoicePort(false, false, { enrollment: { status: 'ended', reason: 'not-entitled' } }),
    );
    const openExternal = vi.fn();
    Object.assign(getPlatform(), { openExternal });
    await act(async () => button('See Hosted plans')!.click());
    expect(openExternal).toHaveBeenCalledWith('https://dormouse.sh/hosted/?ref=settings-voice#pricing');
  });
});

describe('the spoken-alarm copy', () => {
  it.each([
    ['no port', false, 'Uses your browser or system voice.'],
    ['a Hosted build’s port', true, 'Uses Natural Voice when turned on below'],
  ])('with %s', async (_label, port, copy) => {
    const adapter = new FakePtyAdapter();
    setPlatform(port ? Object.assign(adapter, { managedVoice: makeStubManagedVoicePort(false) }) : adapter);
    await act(async () => root.render(<AlarmSettingsSection sink="speech" />));
    expect(text()).toContain(copy);
  });

  it('names neither Hosted nor Natural Voice in a build without the port, which has no Hosted mode', async () => {
    setPlatform(new FakePtyAdapter());
    await act(async () => root.render(<AlarmSettingsSection sink="speech" />));
    expect(text()).not.toMatch(/Hosted|Natural Voice|ElevenLabs/);
  });
});
