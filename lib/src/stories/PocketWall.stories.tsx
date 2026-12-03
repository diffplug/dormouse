import type { Meta, StoryObj } from '@storybook/react';
import { useEffect, useRef } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { toBase64Url, utf8Encode, type DirectoryEntry } from 'remote-lib-common';
import { ConnectedView } from '../remote/pocket-app/App';
import { CLASSICAL_SESSION_NOTICE } from '../remote/pocket-app/views';
import type {
  RemoteAdapterClient,
  RemotePtyAdapter,
  TerminalHandlers,
} from '../remote/client/remote-adapter';
import { installRemoteAdapter } from '../remote/pocket-app/remote-wall';
import { FRESH_TERMINAL_MODES } from '../remote/test-terminal-modes';
import { disposeAllSessions, getTerminalInstance } from '../lib/terminal-registry';
import { getPlatformOrNull, setPlatform, type PlatformAdapter } from '../lib/platform';
import { settleTerminals } from './settle-terminals';

// The adapter decodes `terminal.data` as base64url UTF-8, so encode splash text
// the same way the real wire does.
const b64 = (text: string) => toBase64Url(utf8Encode(text));

// One-terminal directory snapshot (id = surfaceId, as the registry binds panes).
const SINGLE_SESSION: DirectoryEntry[] = [
  {
    paneRef: 'surface:1',
    surfaceId: 'surface:1',
    type: 'terminal',
    title: 'zsh',
    focused: true,
    activity: 'prompt',
    alive: true,
    ringing: false,
    hasTODO: false,
  },
];

/** A terminal in a Workspace, as a standalone Burrow names it. */
function workspaceTerminal(
  surfaceId: string,
  title: string,
  cwd: string,
  workspace: { ref: string; name: string; active?: boolean },
  extra: Partial<DirectoryEntry> = {},
): DirectoryEntry {
  return {
    paneRef: surfaceId,
    surfaceId,
    type: 'terminal',
    title,
    focused: false,
    activity: 'prompt',
    alive: true,
    cwd,
    ringing: false,
    hasTODO: false,
    workspace: { active: false, ...workspace },
    ...extra,
  };
}

const DORMOUSE = { ref: 'workspace:3', name: 'dormouse @ main' };
const SITE = { ref: 'workspace:1', name: 'website @ docs-rail', active: true };
const NOTES = { ref: 'workspace:5', name: 'notes' };

// Burrow order (strip order) puts `dormouse` first; the picker lifts the
// Workspace the desktop shows (`website`) above it.
const WORKSPACE_SESSIONS: DirectoryEntry[] = [
  workspaceTerminal('surface:1', 'claude', '~/projects/dormouse', DORMOUSE, { hasTODO: true }),
  workspaceTerminal('surface:2', 'pnpm test', '~/projects/dormouse/lib', DORMOUSE, { activity: 'running', ringing: true }),
  workspaceTerminal('surface:3', 'vite', '~/projects/dormouse/website', SITE, { activity: 'running' }),
  workspaceTerminal('surface:4', 'zsh', '~/projects/dormouse/website', SITE),
  workspaceTerminal('surface:5', 'zsh', '~/notes', NOTES),
];

// Streamed once the wall attaches the pane — stands in for the Burrow's repaint.
const SPLASH = b64(
  [
    '\x1b[32mDormouse Pocket\x1b[0m connected to \x1b[36mStudio iMac\x1b[0m\r\n',
    '\x1b[2mremote session · one attachment at a time\x1b[0m\r\n',
    '\r\n',
    'ned@studio ~/projects/dormouse % \x1b[7m \x1b[0m\r\n',
  ].join(''),
);

/**
 * Network-free {@link RemoteAdapterClient}: serves a fixed directory snapshot and
 * echoes a splash through the attach handlers, so `PocketWall` renders its real
 * `MobileTerminalUi` + `MobileWall` composition without a live Burrow.
 */
class FakeRemoteClient implements RemoteAdapterClient {
  #snapshot: DirectoryEntry[];
  #n = 0;

  constructor(snapshot: DirectoryEntry[]) {
    this.#snapshot = snapshot;
  }

  async watchDirectory(onSnapshot: (entries: DirectoryEntry[]) => void): Promise<string> {
    // Deliver synchronously so the adapter has entries before PocketWall's first
    // render reads `getDirectoryEntries()`.
    onSnapshot(this.#snapshot);
    return 'dir-sub';
  }

  async attach(_surfaceId: string, cols: number, rows: number, handlers: TerminalHandlers) {
    const subId = `attach-${++this.#n}`;
    // Push after the pane's xterm (and its onPtyData handler) is mounted.
    queueMicrotask(() => handlers.onData({ bytes: SPLASH }));
    return { subId, result: { cols, rows, modes: FRESH_TERMINAL_MODES } };
  }

  async write() {}
  async resize() {}
  async detach() {}
  unsubscribe() {}
}

function PocketWallStory({ snapshot = SINGLE_SESSION, classical = false }: {
  snapshot?: DirectoryEntry[];
  classical?: boolean;
}) {
  const adapterRef = useRef<RemotePtyAdapter | null>(null);
  // The preview's adapter, put back on unmount: the stories after this one in
  // the same preview run on it.
  const previousRef = useRef<PlatformAdapter | null>(null);
  if (!adapterRef.current) {
    previousRef.current = getPlatformOrNull();
    // `mountRemoteWall` minus its `hello`, and without awaiting the start.
    const adapter = installRemoteAdapter(new FakeRemoteClient(snapshot));
    void adapter.init();
    adapterRef.current = adapter;
  }

  useEffect(() => {
    const adapter = adapterRef.current;
    const previous = previousRef.current;
    return () => {
      void adapter?.dispose();
      disposeAllSessions();
      if (previous) setPlatform(previous);
    };
  }, []);

  return (
    <div
      className="overflow-hidden border border-border shadow-2xl"
      style={{ width: 390, height: 760 }}
    >
      <ConnectedView
        burrow={{
          burrowId: 'burrow-studio',
          label: 'Studio iMac with a deliberately long connected-burrow title',
          online: true,
          needsPairing: false,
        }}
        adapter={adapterRef.current}
        classical={classical}
        onLeave={() => {}}
      />
    </div>
  );
}

const meta: Meta<typeof PocketWallStory> = {
  title: 'Pocket/PocketWall',
  component: PocketWallStory,
  parameters: { layout: 'centered' },
  // Hold the snapshot until the attached session has streamed and painted its splash.
  play: () => settleTerminals(),
};

export default meta;
type Story = StoryObj<typeof PocketWallStory>;

// Full connected shell: shared header chrome, back action, long-title
// truncation, and the transition into the remote terminal composition.
export const ConnectedShell: Story = {};

// Canonical Pocket default theme, pinned for automated visual regression.
export const ConnectedShellKimbieDark: Story = {
  globals: { theme: 'Kimbie Dark' },
};

// The session list on a standalone Burrow with three Workspaces: the one its
// Window shows first, each under its name. Only the attached pane streams, so
// the gate is its splash: the default pane is the shown Workspace's first.
export const WorkspaceSessions: Story = {
  args: { snapshot: WORKSPACE_SESSIONS },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(getTerminalInstance('surface:3')?.buffer.active.cursorY).toBeGreaterThan(0));
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByTitle('Show sessions'));
    const headings = canvas.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);
    await expect(headings).toEqual([SITE.name, DORMOUSE.name, NOTES.name]);
  },
};

// A session with a computer not known to answer the hybrid suite, which
// keeps the notice under the Sessions screen's header while it runs.
export const ClassicalSessionNotice: Story = {
  args: { classical: true },
  play: async ({ canvasElement }) => {
    await settleTerminals();
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByTitle('Show sessions'));
    await expect(await canvas.findByText(CLASSICAL_SESSION_NOTICE)).toBeVisible();
  },
};
