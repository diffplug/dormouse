// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WorkspaceAlarmSettings, WorkspaceAlarmSettingsDialog } from './WorkspaceAlarmSettings';
import { stubResizeObserver } from './wall/wall-test-utils';
import { WorkspaceIdContext } from './wall/wall-context';
import { createWorkspace, getWorkspacesSnapshot, resetWorkspaces } from '../lib/workspace-store';
import { speechQueue } from '../lib/alert-speech';
import { stubSpeechSynthesis } from '../lib/speech-synthesis-test-utils';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => stubResizeObserver(400));
afterEach(() => { speechQueue.clear(); resetWorkspaces(); vi.unstubAllGlobals(); });

it('selects and tests a workspace voice, then resets to inheritance', async () => {
  const voice = { voiceURI: 'voice-1', name: 'Samantha', lang: 'en-US' };
  const engine = stubSpeechSynthesis([voice]);
  createWorkspace({ id: 'voice-workspace', name: 'Builds' });
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<WorkspaceIdContext.Provider value="voice-workspace"><WorkspaceAlarmSettings /></WorkspaceIdContext.Provider>));
    const trigger = () => container.querySelector<HTMLButtonElement>('button[aria-label^="Voice for this workspace:"]')!;
    await act(async () => trigger().click());
    const row = [...container.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(item => item.textContent?.startsWith('Samantha'))!;
    await act(async () => row.click());
    expect(getWorkspacesSnapshot().workspaces.find(ws => ws.id === 'voice-workspace')?.alertDelivery).toEqual({ speakVoice: 'voice-1' });
    const button = (text: string) => [...container.querySelectorAll('button')].find(item => item.textContent === text)!;
    await act(async () => button('Play test sound').click());
    expect(engine.utterances[0].voice).toBe(voice);
    await act(async () => button('Use application defaults').click());
    expect(trigger().getAttribute('aria-label')).toBe('Voice for this workspace: Application default (system voice)');
  } finally { await act(async () => root.unmount()); container.remove(); }
});

it('picks each sink from a numbered menu by digit, and Escape closes a menu before the dialog', async () => {
  stubSpeechSynthesis([]);
  createWorkspace({ id: 'keys-workspace', name: 'Builds' });
  const onClose = vi.fn();
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const key = async (target: Element, init: KeyboardEventInit) => {
    // Down and up: a keyed choice acts on its release.
    await act(async () => { for (const type of ['keydown', 'keyup']) target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })); });
  };
  try {
    await act(async () => root.render(<WorkspaceIdContext.Provider value="keys-workspace"><WorkspaceAlarmSettingsDialog onClose={onClose} /></WorkspaceIdContext.Provider>));
    const speech = document.querySelector<HTMLButtonElement>('button[aria-label^="Speech for this workspace:"]')!;
    await act(async () => speech.click());
    expect([...document.querySelectorAll('[role="menuitemradio"]')].map(row => row.textContent)).toEqual(['Default (off)[1]', 'On[2]', 'Off[3]']);
    await key(document.activeElement!, { key: '3' });
    expect(getWorkspacesSnapshot().workspaces.find(ws => ws.id === 'keys-workspace')?.alertDelivery).toEqual({ speakEnabled: false });
    await act(async () => speech.click());
    await key(document.activeElement!, { key: '2' });
    expect(getWorkspacesSnapshot().workspaces.find(ws => ws.id === 'keys-workspace')?.alertDelivery).toEqual({ speakEnabled: true });

    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label^="Voice for this workspace:"]')!;
    await act(async () => trigger.click());
    expect(document.activeElement?.getAttribute('role')).toBe('menuitemradio');
    await key(document.activeElement!, { key: 'Escape' });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(onClose).not.toHaveBeenCalled();
    await key(trigger, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); container.remove(); }
});
