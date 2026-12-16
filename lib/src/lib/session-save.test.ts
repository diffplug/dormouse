import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlatformAdapter } from './platform/types';
import { readPersistedSession, type PersistedSession } from './session-types';
import { toolOriginOf } from './platform/tool-types';

const terminalRegistryMocks = vi.hoisted(() => ({
  getActivity: vi.fn(),
  getLivePersistedAlertState: vi.fn(),
  getTerminalPaneState: vi.fn(),
  isUntouched: vi.fn(),
}));

vi.mock('./terminal-registry', async () => ({
  getActivity: terminalRegistryMocks.getActivity,
  getLivePersistedAlertState: terminalRegistryMocks.getLivePersistedAlertState,
  getTerminalPaneState: terminalRegistryMocks.getTerminalPaneState,
  isUntouched: terminalRegistryMocks.isUntouched,
  // The real reported directory, from the semantic-state store.
  getInheritableCwd: (await vi.importActual<typeof import('./terminal-state-store')>('./terminal-state-store')).getInheritableCwd,
}));

import { saveSession } from './session-save';
import { applyTerminalSemanticEvents, removeTerminalPaneState, seedTerminalManualCwd } from './terminal-state-store';
import { cwdFromOsc7, cwdFromOsc9_9 } from './terminal-state';
import { UNNAMED_PANEL_TITLE } from './terminal-state';

function createPlatform(savedState: PersistedSession | null): PlatformAdapter {
  let persistedState: unknown = savedState;

  return {
    init: async () => {},
    spawnPty: () => {},
    writePty: () => {},
    resizePty: () => {},
    killPty: () => {},
    getAvailableShells: vi.fn(async () => []),
    getCwd: vi.fn(async () => '/tmp/live'),
    readClipboardFilePaths: vi.fn(async () => null),
    readClipboardImageAsFilePath: vi.fn(async () => null),
    onPtyData: () => {},
    offPtyData: () => {},
    acknowledgePtyData: () => {},
    onPtyExit: () => {},
    offPtyExit: () => {},
    requestInit: () => {},
    onPtyList: () => {},
    offPtyList: () => {},
    onPtyReplay: () => {},
    offPtyReplay: () => {},
    onRequestSessionFlush: () => {},
    offRequestSessionFlush: () => {},
    notifySessionFlushComplete: () => {},
    alertDismiss: () => {},
    alertEngagement: () => {},
    alertAcknowledge: () => {},
    alertToggleTodo: () => {},
    alertClearTodo: () => {},
    onAlertState: () => {},
    getOpenPorts: vi.fn(async () => []),
    getOpenPortsMany: vi.fn(async () => ({})),
    alertPublishSettings: vi.fn(),
    alertPublishSessions: vi.fn(),
    alertAwait: vi.fn(),
    onAlertSettings: vi.fn(),
    onAlertSpeak: vi.fn(() => () => {}),
    saveState: vi.fn((state: unknown) => {
      persistedState = state;
    }),
    getState: vi.fn(() => persistedState),
  };
}

describe('saveSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    terminalRegistryMocks.getActivity.mockReturnValue({
      status: 'IDLE',
      todo: false,
      notification: null,
    });
    terminalRegistryMocks.getLivePersistedAlertState.mockReturnValue(null);
    terminalRegistryMocks.getTerminalPaneState.mockReturnValue({ titleCandidates: {} });
    terminalRegistryMocks.isUntouched.mockReturnValue(false);
  });

  it('persists the live alert state even when the previous snapshot was empty', async () => {
    const platform = createPlatform({
      version: 4,
      panes: [{ id: 'pane-a', title: 'Pane A', cwd: null, untouched: false, alert: null }],
    });

    terminalRegistryMocks.getLivePersistedAlertState.mockReturnValue({ status: 'IDLE', todo: true });

    await saveSession(platform, [{ id: 'pane-a', title: 'Pane A' }]);

    expect(platform.saveState).toHaveBeenCalledWith({
      version: 4,
      doors: [],
      panes: [
        expect.objectContaining({
          id: 'pane-a',
          alert: { status: 'IDLE', todo: true },
        }),
      ],
    });
  });

  it('uses the same Session id for the CWD query and persisted pane', async () => {
    const platform = createPlatform(null);

    await saveSession(platform, [{ id: 'pane-a', title: 'Pane A' }]);

    expect(platform.getCwd).toHaveBeenCalledWith('pane-a');
    expect(platform.saveState).toHaveBeenCalledWith({
      version: 4,
      doors: [],
      panes: [
        expect.objectContaining({
          id: 'pane-a',
          cwd: '/tmp/live',
        }),
      ],
    });
  });

  it('does not persist a derived minimized door label as a user title', async () => {
    const platform = createPlatform(null);

    await saveSession(platform, [], [{
      id: 'pane-a',
      title: 'npm test',
    }]);

    expect(platform.saveState).toHaveBeenCalledWith({
      version: 4,
      doors: [
        expect.objectContaining({
          id: 'pane-a',
          title: UNNAMED_PANEL_TITLE,
        }),
      ],
      panes: [
        expect.objectContaining({
          id: 'pane-a',
          title: UNNAMED_PANEL_TITLE,
        }),
      ],
    });
  });

  it('persists a minimized door title when it is user-pinned semantic state', async () => {
    const platform = createPlatform(null);
    terminalRegistryMocks.getTerminalPaneState.mockReturnValue({
      titleCandidates: {
        user: { title: 'Production API', source: 'user', updatedAt: 1 },
      },
    });

    await saveSession(platform, [], [{
      id: 'pane-a',
      title: 'npm test',
    }]);

    expect(platform.saveState).toHaveBeenCalledWith({
      version: 4,
      doors: [
        expect.objectContaining({
          id: 'pane-a',
          title: 'Production API',
        }),
      ],
      panes: [
        expect.objectContaining({
          id: 'pane-a',
          title: 'Production API',
        }),
      ],
    });
  });

  it('persists untouched state from the live registry entry', async () => {
    const platform = createPlatform(null);
    terminalRegistryMocks.isUntouched.mockReturnValue(true);

    await saveSession(platform, [{ id: 'pane-a', title: 'Pane A' }]);

    expect(platform.saveState).toHaveBeenCalledWith({
      version: 4,
      doors: [],
      panes: [
        expect.objectContaining({
          id: 'pane-a',
          untouched: true,
        }),
      ],
    });
  });

  it('records surfaceType only for browser surfaces, leaving terminal panes unmarked', async () => {
    const platform = createPlatform(null);

    await saveSession(platform, [
      { id: 'pane-term', title: 'Terminal', surfaceType: 'terminal' },
      { id: 'pane-web', title: 'localhost', surfaceType: 'browser' },
    ]);

    const saved = vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession;
    const term = saved.panes.find((p) => p.id === 'pane-term')!;
    const web = saved.panes.find((p) => p.id === 'pane-web')!;
    expect('surfaceType' in term).toBe(false);
    expect(web.surfaceType).toBe('browser');
    expect(platform.getCwd).toHaveBeenCalledWith('pane-term');
    expect(platform.getCwd).not.toHaveBeenCalledWith('pane-web');
  });

  it('records surfaceType browser for a minimized browser door', async () => {
    const platform = createPlatform(null);

    await saveSession(platform, [], [{
      id: 'door-web',
      title: 'localhost',
      component: 'browser',
      params: { surfaceType: 'browser', renderMode: 'iframe', url: 'http://localhost:5173' },
    }]);

    const saved = vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession;
    expect(saved.panes.find((p) => p.id === 'door-web')!.surfaceType).toBe('browser');
    expect(platform.getCwd).not.toHaveBeenCalledWith('door-web');
  });

  it('persists a tool command and stable metadata for cold respawn', async () => {
    const platform = createPlatform(null);

    await saveSession(platform, [{
      id: 'pane-tool',
      title: 'storybook',
      surfaceType: 'tool',
      params: {
        surfaceType: 'tool',
        command: 'pnpm storybook',
        toolName: 'storybook',
        toolRender: 'agent-browser-screencast',
        toolPort: 'auto',
        toolKey: ['storybook', '/repo'],
        // Derived state must stay in the Lath projection, never this row.
        url: 'http://localhost:6006/',
        session: 'dormouse_1_tool',
      },
    }]);

    const saved = vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession;
    expect(saved.panes.find((pane) => pane.id === 'pane-tool')).toMatchObject({
      surfaceType: 'tool',
      command: 'pnpm storybook',
      tool: {
        name: 'storybook',
        render: 'agent-browser-screencast',
        port: 'auto',
        key: ['storybook', '/repo'],
      },
    });
  });

  it('saves a Tool in the directory the host launched it in, never the one its process or output reports', async () => {
    const platform = createPlatform(null);
    platform.getCwds = vi.fn(async () => ({ 'pane-tool': '/probed' }));
    await saveSession(platform, [{ id: 'pane-tool', title: 'viewer', surfaceType: 'tool', params: { surfaceType: 'tool', command: 'viewer', cwd: '/launch' } }]);
    expect((vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession).panes[0].cwd).toBe('/launch');
    // Nor is it probed for one.
    expect(platform.getCwds).not.toHaveBeenCalledWith(expect.arrayContaining(['pane-tool']));
  });

  // A restored title is a user title; the URL a Tool's browser layer showed
  // would pin it over the title its program announces when it runs again.
  it('persists only a user\'s rename of a Tool, pane or Door', async () => {
    terminalRegistryMocks.getTerminalPaneState.mockImplementation((id: string) => ({
      titleCandidates: id === 'renamed' ? { user: { title: 'Docs' } } : {},
    }));
    const platform = createPlatform(null);
    const params = { surfaceType: 'tool', command: 'view /repo/a.md' };
    await saveSession(platform, [
      { id: 'viewer', title: 'localhost:51526/x/view', surfaceType: 'tool', params },
      { id: 'renamed', title: 'localhost:51527/y/view', surfaceType: 'tool', params },
    ], [{ id: 'door', title: 'localhost:51528/z/view', component: 'tool', params }]);
    const saved = vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession;
    const title = (id: string) => saved.panes.find(pane => pane.id === id)?.title;
    expect([title('viewer'), title('renamed'), title('door')]).toEqual([UNNAMED_PANEL_TITLE, 'Docs', UNNAMED_PANEL_TITLE]);
  });

  it('persists the preview slot mark and open target for panes and Doors, and omits them otherwise', async () => {
    const platform = createPlatform(null);
    const params = { surfaceType: 'tool', command: 'view /repo/a.md', toolArgv: ['view', '/repo/a.md'], toolTarget: '/repo/a.md', toolPreview: true };
    await saveSession(platform, [
      { id: 'slot', title: 'viewer', surfaceType: 'tool', params },
      { id: 'named', title: 'storybook', surfaceType: 'tool', params: { surfaceType: 'tool', command: 'pnpm storybook' } },
    ], [{ id: 'pinned', title: 'viewer', component: 'tool', params: { ...params, toolPreview: undefined } }]);
    const saved = vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession;
    const tool = (id: string) => saved.panes.find(pane => pane.id === id)?.tool;
    expect(tool('slot')).toMatchObject({ preview: true, target: '/repo/a.md' });
    expect(tool('pinned')).toMatchObject({ target: '/repo/a.md' });
    expect(tool('pinned')).not.toHaveProperty('preview');
    expect(tool('named')).not.toHaveProperty('preview');
    expect(tool('named')).not.toHaveProperty('target');
  });

  it('persists a keyed slot\'s key in its own field, never as `preview`, which a build without keys reads only as `true`', async () => {
    const platform = createPlatform(null);
    const params = { surfaceType: 'tool', command: 'node main.ts 12', toolArgv: ['node', 'main.ts', '12'], toolName: 'pridm', toolPreview: 'github.com/diffplug/spotless' };
    await saveSession(platform, [{ id: 'keyed', title: 'pridm', surfaceType: 'tool', params }],
      [{ id: 'door', title: 'pridm', component: 'tool', params: { ...params, toolPreview: 'b' } }]);
    const saved = vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession;
    const tool = (id: string) => saved.panes.find(pane => pane.id === id)?.tool;
    expect(tool('keyed')).toMatchObject({ previewSlot: 'github.com/diffplug/spotless' });
    expect(tool('keyed')).not.toHaveProperty('preview');
    expect(tool('door')).toMatchObject({ previewSlot: 'b' });
    expect(tool('door')).not.toHaveProperty('preview');
  });

  it('persists a declared Tool\'s origin and its `dor` caller\'s launch, and none for a Tool without one or with one the reader refuses', async () => {
    const platform = createPlatform(null);
    const launch = { cwd: '/repo/docs', args: ['a.md'] };
    const params = { surfaceType: 'tool', command: 'pnpm docs', toolName: 'docs', toolOrigin: { file: '/repo/dormouse.yml' }, toolLaunch: launch };
    const origin = { file: '/clone/dormouse.yml', entry: 'pr-dashboard', importedBy: '/config/dormouse.yml' };
    await saveSession(platform, [
      { id: 'declared', title: 'docs', surfaceType: 'tool', params },
      { id: 'imported', title: 'prs', surfaceType: 'tool', params: { ...params, toolName: 'prs', toolOrigin: { ...origin, stray: true } } },
      { id: 'anonymous', title: 'pnpm dev', surfaceType: 'tool', params: { surfaceType: 'tool', command: 'pnpm dev' } },
      { id: 'bare', title: 'docs', surfaceType: 'tool', params: { ...params, toolLaunch: { cwd: '/repo', args: [] } } },
      // As an import resolves under an XDG_CONFIG_HOME holding a tab.
      { id: 'tabbed', title: 'prs', surfaceType: 'tool', params: { ...params, toolOrigin: { file: '/clone/dormouse.yml', importedBy: '/con\tfig/dormouse.yml' }, toolLaunch: { cwd: '/re\tpo' } } },
    ], [{ id: 'door', title: 'docs', component: 'tool', params }]);
    const saved = vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession;
    const tool = (id: string) => saved.panes.find(pane => pane.id === id)?.tool;
    for (const id of ['declared', 'door']) expect(tool(id)).toMatchObject({ origin: { file: '/repo/dormouse.yml' }, launch });
    expect(tool('imported')?.origin).toEqual(origin);
    expect(tool('bare')?.launch).toEqual({ cwd: '/repo' });
    expect(tool('anonymous')).not.toHaveProperty('origin');
    expect(tool('anonymous')).not.toHaveProperty('launch');
    expect(tool('tabbed')).not.toHaveProperty('launch');
    // The reader takes back every pane, rather than refusing the Workspace over it.
    expect(readPersistedSession(saved)?.panes.map(pane => pane.id)).toEqual(saved.panes.map(pane => pane.id));
    // And a launch records no such origin to begin with.
    expect(toolOriginOf({ scope: 'user', path: '/clone/dormouse.yml', importedBy: '/con\tfig/dormouse.yml' })).toBeUndefined();
  });

  it('keeps resolved argv independently of the live shell command for panes and Doors', async () => {
    const platform = createPlatform(null);
    const toolArgv = ['program path', "it's.txt", '$(literal)'];
    const params = { surfaceType: 'tool', command: "& 'program path' 'it''s.txt' '$(literal)'", toolArgv };
    await saveSession(platform, [{ id: 'visible', title: 'Viewer', surfaceType: 'tool', params }], [
      { id: 'hidden', title: 'Viewer', component: 'tool', params },
    ]);
    const saved = vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession;
    expect(saved.panes.map(pane => pane.tool?.argv)).toEqual([toolArgv, toolArgv]);
    expect(saved.panes.every(pane => pane.command === params.command)).toBe(true);
  });

  it('persists neither a transcript nor a recovery command', async () => {
    // Both are absent by construction now: `PlatformAdapter` has no scrollback
    // reader, and the recovery command is host-owned and rides the boot payload
    // rather than the session. This pins the second half — a save must not
    // reintroduce the field, because a carried-forward value would outlive the
    // destructive read of the recovery record and be re-run on a later restore
    // (docs/compatible-agents.md -> "Cold restore").
    const platform = createPlatform(null);

    await saveSession(platform, [{ id: 'pane-a', title: 'Pane A' }]);

    const saved = vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession;
    const pane = saved.panes.find((p) => p.id === 'pane-a')!;
    expect('scrollback' in pane).toBe(false);
    expect('resumeCommand' in pane).toBe(false);
  });

  it('writes the Lath layout and never a legacy dockview `layout` key', async () => {
    const platform = createPlatform(null);
    const lathLayout = { version: 1, tree: { root: { kind: 'leaf', id: 'pane-a' } }, leafMeta: {} };

    await saveSession(platform, [{ id: 'pane-a', title: 'Pane A' }], [], lathLayout);

    const saved = vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession;
    expect('layout' in saved).toBe(false);
    expect(saved.lathLayout).toEqual(lathLayout);
  });

  it('omits lathLayout entirely when not supplied', async () => {
    const platform = createPlatform(null);

    await saveSession(platform, [{ id: 'pane-a', title: 'Pane A' }]);

    const saved = vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession;
    expect('lathLayout' in saved).toBe(false);
    expect('layout' in saved).toBe(false);
  });

  it('persists a door restore token through to the saved blob', async () => {
    const platform = createPlatform(null);
    const token = { leafId: 'door-a', weight: 0.5, siblingId: 'pane-b', edge: 'right', index: 0, fingerprint: null };

    await saveSession(platform, [], [{
      id: 'door-a',
      title: 'npm test',
      token,
    }]);

    const saved = vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession;
    expect(saved.doors?.[0]?.token).toEqual(token);
  });

  it('persists local browser surface TODO state in the browser pane alert field', async () => {
    const platform = createPlatform(null);
    // A full live ActivityState, episode included, so the assertion below shows
    // the projection dropping every field `docs/specs/alert.md` -> Public State
    // keeps off disk.
    terminalRegistryMocks.getActivity.mockReturnValue({
      status: 'IDLE',
      todo: true,
      notification: null,
      awaited: false,
      episode: { id: 'episode-web', startedAt: 0 },
    });

    await saveSession(platform, [
      { id: 'pane-web', title: 'localhost', surfaceType: 'browser' },
    ]);

    const saved = vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession;
    expect(saved.panes.find((p) => p.id === 'pane-web')!.alert).toEqual({
      status: 'IDLE',
      todo: true,
      notification: null,
    });
  });

  it('saves for a host that declares nothing beyond the state slot', async () => {
    const platform = createPlatform(null);

    await saveSession(platform, [{ id: 'pane-a', title: 'Pane A' }]);

    expect(platform.saveState).toHaveBeenCalled();
  });

  describe('cwd probe', () => {
    afterEach(() => removeTerminalPaneState('pane-a'));
    it('prefers the batch, in one call for every terminal pane', async () => {
      const platform = createPlatform(null);
      platform.getCwds = vi.fn(async () => ({ 'pane-a': '/a', 'pane-b': '/b' }));

      await saveSession(platform, [
        { id: 'pane-a', title: 'Pane A' },
        { id: 'pane-b', title: 'Pane B' },
        // A browser Surface has no PTY, so it is never probed.
        { id: 'pane-web', title: 'localhost', surfaceType: 'browser' },
      ]);

      expect(platform.getCwds).toHaveBeenCalledTimes(1);
      expect(platform.getCwds).toHaveBeenCalledWith(['pane-a', 'pane-b']);
      expect(platform.getCwd).not.toHaveBeenCalled();
      const saved = vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession;
      expect(saved.panes.map((pane) => [pane.id, pane.cwd])).toEqual([
        ['pane-a', '/a'], ['pane-b', '/b'], ['pane-web', null],
      ]);
    });

    it('falls back to one getCwd per pane where the host has no batch', async () => {
      const platform = createPlatform(null);

      await saveSession(platform, [
        { id: 'pane-a', title: 'Pane A' },
        { id: 'pane-b', title: 'Pane B' },
      ]);

      expect(platform.getCwd).toHaveBeenCalledTimes(2);
      const saved = vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession;
      expect(saved.panes.map((pane) => pane.cwd)).toEqual(['/tmp/live', '/tmp/live']);
    });

    describe('where the probe has no answer, as on Windows', () => {
      afterEach(() => removeTerminalPaneState('pane-a'));
      const save = async (probe: string | null, previousCwd: string | null = null) => {
        const platform = createPlatform({
          version: 4,
          panes: [{ id: 'pane-a', title: 'Pane A', cwd: previousCwd, untouched: false }],
        });
        platform.getCwds = vi.fn(async () => ({ 'pane-a': probe }));
        await saveSession(platform, [{ id: 'pane-a', title: 'Pane A' }]);
        return (vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession).panes[0].cwd;
      };

      it('saves the directory the shell reported', async () => {
        seedTerminalManualCwd('pane-a', 'C:\\repo');
        expect(await save(null, 'C:\\stale')).toBe('C:\\repo');
      });

      it('still takes the probe first when it answers', async () => {
        seedTerminalManualCwd('pane-a', '/reported');
        expect(await save('/probed')).toBe('/probed');
      });

      it('never saves a remote or UNC reported directory', async () => {
        applyTerminalSemanticEvents('pane-a', [{ type: 'cwd', cwd: cwdFromOsc7('file://prod-box/home/me', 100)! }]);
        expect(await save(null)).toBeNull();
        removeTerminalPaneState('pane-a');
        applyTerminalSemanticEvents('pane-a', [{ type: 'cwd', cwd: cwdFromOsc9_9('\\\\server\\share\\repo', 100)! }]);
        expect(await save(null, 'C:\\before')).toBe('C:\\before');
      });
    });

    it('probes nothing and keeps the previous cwd when the flush says not to', async () => {
      // The post-kill flush: every probe would answer null and be discarded for
      // the previous record's value anyway. A shell without integration reports
      // only its spawn directory, which must not replace the probe's answer.
      seedTerminalManualCwd('pane-a', '/where-it-spawned');
      const platform = createPlatform({
        version: 4,
        panes: [{ id: 'pane-a', title: 'Pane A', cwd: '/before-the-kill', untouched: false }],
      });
      platform.getCwds = vi.fn(async () => ({}));

      await saveSession(platform, [{ id: 'pane-a', title: 'Pane A' }], [], undefined, { probeCwd: false });

      expect(platform.getCwds).not.toHaveBeenCalled();
      expect(platform.getCwd).not.toHaveBeenCalled();
      const saved = vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession;
      expect(saved.panes[0].cwd).toBe('/before-the-kill');
    });

    it('takes the reported directory when a save skips the probe and has no previous record', async () => {
      seedTerminalManualCwd('pane-a', '/reported');
      const platform = createPlatform(null);
      await saveSession(platform, [{ id: 'pane-a', title: 'Pane A' }], [], undefined, { probeCwd: false });
      expect((vi.mocked(platform.saveState).mock.calls[0]![0] as PersistedSession).panes[0].cwd).toBe('/reported');
    });
  });
});
