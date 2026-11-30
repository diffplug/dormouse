import { afterEach, describe, expect, it, vi } from 'vitest';
import * as auxTerminals from '../../lib/aux-terminal';
import { registry, type TerminalEntry } from '../../lib/terminal-store';
import { applyTerminalSemanticEvents, removeTerminalPaneState } from '../../lib/terminal-state-store';
import { recordToolAnnounce, resetToolAnnounces } from '../../lib/tool-announce-store';
import { recordToolDirty, resetToolDirty } from '../../lib/tool-dirty-store';
import { markToolReaped, resetToolReaps } from '../../lib/tool-reap-store';
import { closeKind } from './close-kind';

const SHELL = undefined;
const TOOL = { surfaceType: 'tool', command: 'pnpm storybook' };

function shell(id: string, entry: Partial<TerminalEntry>): void {
  registry.set(id, entry as TerminalEntry);
}

function withAux(entry: Partial<TerminalEntry>): void {
  vi.spyOn(auxTerminals, 'getAux').mockImplementation(id => id === 'pane' ? { id: 'aux', parentId: 'pane' } : undefined);
  shell('aux', entry);
}

afterEach(() => {
  vi.restoreAllMocks();
  registry.clear();
  removeTerminalPaneState('pane');
  resetToolDirty();
  resetToolAnnounces();
  resetToolReaps();
});

describe('closeKind', () => {
  it('takes an untouched idle shell without asking', () => {
    shell('pane', { untouched: true });
    expect(closeKind('pane', SHELL)).toBe('trivial');
  });

  it('confirms a touched shell', () => {
    shell('pane', { untouched: false });
    expect(closeKind('pane', SHELL)).toBe('confirm');
  });

  // `untouched` alone is not evidence of idleness: a restored agent runs in one.
  it('confirms an untouched shell whose command is running', () => {
    shell('pane', { untouched: true });
    applyTerminalSemanticEvents('pane', [{ type: 'commandStart' }]);
    expect(closeKind('pane', SHELL)).toBe('confirm');
  });

  it('never takes a Tool without asking', () => {
    shell('pane', { untouched: true });
    expect(closeKind('pane', TOOL)).toBe('confirm');
  });

  it('confirms an untouched shell whose aux terminal holds user input', () => {
    shell('pane', { untouched: true });
    withAux({ untouched: false, auxBusy: false });
    expect(closeKind('pane', SHELL)).toBe('confirm');
  });

  it('confirms an untouched shell whose aux terminal the host has not answered for', () => {
    shell('pane', { untouched: true });
    withAux({ untouched: true });
    expect(closeKind('pane', SHELL)).toBe('confirm');
  });

  it.each([
    ['idle', { untouched: true, auxBusy: false }],
    ['exited', { untouched: true, exited: true }],
  ])('takes an untouched shell whose untouched aux terminal is %s without asking', (_label, auxEntry) => {
    shell('pane', { untouched: true });
    withAux(auxEntry);
    expect(closeKind('pane', SHELL)).toBe('trivial');
  });
});

describe('closeKind reopenable kinds', () => {
  const builtin = (toolName: string) => ({ surfaceType: 'tool', command: `dor __view-${toolName} /repo/x`, toolScope: 'builtin', toolName, toolRender: 'iframe', toolPort: 'announced' });

  it.each([
    ['an iframe browser', { surfaceType: 'browser', renderMode: 'iframe', url: 'http://localhost:5173/' }, 'reopenable'],
    ['a webview browser', { surfaceType: 'browser', renderMode: 'webview', url: 'https://example.com/' }, 'reopenable'],
    ['an agent-browser', { surfaceType: 'browser', renderMode: 'agent-browser-screencast', url: 'http://localhost:5173/' }, 'confirm'],
    ['a playwright browser', { surfaceType: 'browser', renderMode: 'playwright-screencast', url: 'http://localhost:5173/' }, 'confirm'],
  ] as const)('classifies %s', (_label, params, kind) => {
    expect(closeKind('pane', params)).toBe(kind);
  });

  // By what the Tool reports, never its name: a modified copy of a built-in
  // run as a user Tool closes as the bundled one does.
  const user = { surfaceType: 'tool', command: 'pnpm storybook', toolScope: 'user', toolName: 'storybook' };
  const running = (params: { command: string }, patch: Partial<{ dehydrate: boolean; persist: 'never' }> = {}) => {
    applyTerminalSemanticEvents('pane', [{ type: 'commandLine', commandLine: params.command }, { type: 'commandStart' }]);
    recordToolAnnounce('pane', { port: 6006, name: null, key: null, dehydrate: true, persist: null, ...patch });
  };

  it.each([
    ['builtin:file', builtin('file')],
    ['builtin:folder', builtin('folder')],
    ['builtin:code', builtin('code')],
    ['user Tool', user],
  ])('reopens a running %s that declared itself safe to stop, clean or unreported', (_label, params) => {
    running(params);
    expect(closeKind('pane', params)).toBe('reopenable');
    recordToolDirty('pane', false);
    expect(closeKind('pane', params)).toBe('reopenable');
  });

  it('confirms a Tool that only reports clean, never having declared itself safe to stop', () => {
    running(user, { dehydrate: false });
    recordToolDirty('pane', false);
    expect(closeKind('pane', user)).toBe('confirm');
  });

  it.each([
    ['reports unsaved changes', () => recordToolDirty('pane', true)],
    ['announced persist: never', () => running(user, { persist: 'never' })],
    ['ran another command in its shell', () => running({ command: 'ls' })],
    ['ended its command, leaving its shell', () => applyTerminalSemanticEvents('pane', [{ type: 'commandFinish', exitCode: 0 }])],
  ])('confirms a declared Tool that %s', (_label, change) => {
    running(user);
    change();
    expect(closeKind('pane', user)).toBe('confirm');
  });

  it('reopens a reaped Tool, which vouched before it was stopped and runs nothing', () => {
    running(user);
    applyTerminalSemanticEvents('pane', [{ type: 'commandFinish', exitCode: 0 }]);
    markToolReaped('pane', { payload: null, cwd: null, alert: null });
    expect(closeKind('pane', user)).toBe('reopenable');
  });

  it('confirms a declared Tool that took over its caller\'s shell, which is the user\'s own', () => {
    const takeover = { ...user, toolSharesCallerShell: true };
    running(takeover);
    expect(closeKind('pane', takeover)).toBe('confirm');
  });
});
