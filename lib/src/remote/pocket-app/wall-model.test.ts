/**
 * Pure wall-model logic: directory snapshots → MobileWall/MobileTerminalUi
 * session shapes, and the active-pane-change → setActivePane sequencing the
 * wall performs (exercised against a recording fake adapter).
 */

import { describe, expect, it } from 'vitest';
import type { DirectoryEntry } from 'remote-lib-common';

import {
  activatePane,
  attachableDirectoryEntries,
  directorySessionItems,
  directoryWallSessions,
  framedPage,
  nextKeptFrames,
  pickerEntries,
  surfaceKindOf,
  type PaneActivator,
} from './wall-model';

function entry(surfaceId: string, over: Partial<DirectoryEntry> = {}): DirectoryEntry {
  return {
    paneRef: surfaceId,
    surfaceId,
    type: 'terminal',
    title: surfaceId,
    focused: false,
    alive: true,
    ringing: false,
    hasTODO: false,
    ...over,
  };
}

describe('directoryWallSessions', () => {
  it('maps id = surfaceId and title from the entry, in Burrow order', () => {
    const sessions = directoryWallSessions([entry('s1', { title: 'zsh' }), entry('s2', { title: 'vim' })]);
    expect(sessions).toEqual([
      { id: 's1', title: 'zsh' },
      { id: 's2', title: 'vim' },
    ]);
  });

  it('falls back to a default title when the Burrow sends an empty one', () => {
    expect(directoryWallSessions([entry('s1', { title: '' })])).toEqual([{ id: 's1', title: 'Terminal' }]);
  });

  it('skips exited entries because they are not attachable', () => {
    expect(
      directoryWallSessions([
        entry('dead-first', { alive: false }),
        entry('live-second', { title: 'ssh' }),
      ]),
    ).toEqual([{ id: 'live-second', title: 'ssh' }]);
  });
});

describe('attachableDirectoryEntries', () => {
  it('keeps only alive entries in Burrow order', () => {
    expect(
      attachableDirectoryEntries([
        entry('dead-a', { alive: false }),
        entry('live-b'),
        entry('dead-c', { alive: false }),
        entry('live-d'),
      ]).map((item) => item.surfaceId),
    ).toEqual(['live-b', 'live-d']);
  });
});

/** The one group a Burrow that names no Workspace files every row in. */
const UNGROUPED = { id: '', label: 'Other' };

describe('directorySessionItems', () => {
  it('marks the active pane and carries title/secondary', () => {
    const items = directorySessionItems(
      [entry('s1', { title: 'zsh', cwd: '/home/me' }), entry('s2', { title: 'vim' })],
      's2',
    );
    expect(items).toEqual([
      { id: 's1', group: UNGROUPED, title: 'zsh', secondary: '/home/me', active: false, status: undefined, episode: null, todo: false },
      { id: 's2', group: UNGROUPED, title: 'vim', secondary: null, active: true, status: undefined, episode: null, todo: false },
    ]);
  });

  it('maps ringing → ALERT_RINGING status and hasTODO → todo pill', () => {
    const [ringingItem, todoItem] = directorySessionItems(
      [entry('s1', { ringing: true }), entry('s2', { hasTODO: true })],
      null,
    );
    expect(ringingItem.status).toBe('ALERT_RINGING');
    expect(ringingItem.todo).toBe(false);
    expect(todoItem.status).toBeUndefined();
    expect(todoItem.todo).toBe(true);
  });

  it('uses activity as the secondary line when there is no cwd', () => {
    const [item] = directorySessionItems([entry('s1', { activity: 'running' })], null);
    expect(item.secondary).toBe('running');
  });

  it('prefers cwd over activity for the secondary line', () => {
    const [item] = directorySessionItems([entry('s1', { activity: 'running', cwd: '/tmp' })], null);
    expect(item.secondary).toBe('/tmp');
  });

  it('does not expose dead entries as selectable sessions', () => {
    const items = directorySessionItems(
      [entry('s1', { alive: false }), entry('s2', { title: 'alive' })],
      's1',
    );
    expect(items).toEqual([
      { id: 's2', group: UNGROUPED, title: 'alive', secondary: null, active: false, status: undefined, episode: null, todo: false },
    ]);
  });
});

/** An entry in a Workspace, as a Burrow with app-wide Workspace refs sends it. */
function inWorkspace(surfaceId: string, ref: string, active = false): DirectoryEntry {
  return entry(surfaceId, { workspace: { ref, name: `${ref} name`, active } });
}

describe('pickerEntries', () => {
  it('puts the Workspaces a Window shows first, then the Burrow’s Workspace order', () => {
    const ordered = pickerEntries([
      inWorkspace('a1', 'workspace:1'),
      inWorkspace('b1', 'workspace:2', true),
      inWorkspace('c1', 'workspace:3'),
      inWorkspace('a2', 'workspace:1'),
      inWorkspace('d1', 'workspace:4', true),
    ]);
    expect(ordered.map((e) => e.surfaceId)).toEqual(['b1', 'd1', 'a1', 'a2', 'c1']);
  });

  it('lists panes the Burrow named no Workspace for last', () => {
    const ordered = pickerEntries([entry('loose'), inWorkspace('a1', 'workspace:1')]);
    expect(ordered.map((e) => e.surfaceId)).toEqual(['a1', 'loose']);
  });

  it('keeps Burrow order for an older Burrow that names no Workspace', () => {
    expect(pickerEntries([entry('s2'), entry('s1')]).map((e) => e.surfaceId)).toEqual(['s2', 's1']);
  });

  it('leaves out exited panes', () => {
    expect(pickerEntries([inWorkspace('dead', 'workspace:1', true)].map((e) => ({ ...e, alive: false })))).toEqual([]);
  });
});

describe('directorySessionItems with Workspaces', () => {
  it('files each row under its Workspace’s name', () => {
    const items = directorySessionItems(
      [inWorkspace('a1', 'workspace:1', true), inWorkspace('b1', 'workspace:2'), entry('loose')],
      null,
    );
    expect(items.map((item) => [item.id, item.group])).toEqual([
      ['a1', { id: 'workspace:1', label: 'workspace:1 name' }],
      ['b1', { id: 'workspace:2', label: 'workspace:2 name' }],
      ['loose', { id: '', label: 'Other' }],
    ]);
  });

  it('files every row in one group when the Burrow names no Workspace', () => {
    const items = directorySessionItems([entry('s1'), entry('s2')], null);
    expect(new Set(items.map((item) => item.group?.id)).size).toBe(1);
  });
});

describe('activatePane', () => {
  class RecordingAdapter implements PaneActivator {
    readonly calls: Array<{ id: string; cols?: number; rows?: number }> = [];
    async setActivePane(id: string, cols?: number, rows?: number): Promise<void> {
      this.calls.push({ id, cols, rows });
    }
  }

  it('forwards the pane dims and runs onAttached after the attach resolves', async () => {
    const adapter = new RecordingAdapter();
    const order: string[] = [];
    await activatePane(adapter, 's1', { cols: 40, rows: 60 }, (id) => order.push(`attached:${id}`));

    expect(adapter.calls).toEqual([{ id: 's1', cols: 40, rows: 60 }]);
    expect(order).toEqual(['attached:s1']);
  });

  it('passes undefined dims when none are known (adapter default + registry corrects)', async () => {
    const adapter = new RecordingAdapter();
    await activatePane(adapter, 's1', null);
    expect(adapter.calls).toEqual([{ id: 's1', cols: undefined, rows: undefined }]);
  });

  it('issues one setActivePane per active-pane change, in order', async () => {
    const adapter = new RecordingAdapter();
    await activatePane(adapter, 's1', { cols: 80, rows: 24 });
    await activatePane(adapter, 's2', { cols: 100, rows: 30 });
    expect(adapter.calls).toEqual([
      { id: 's1', cols: 80, rows: 24 },
      { id: 's2', cols: 100, rows: 30 },
    ]);
  });

  it('waits for an async attach before signaling onAttached', async () => {
    let release: (() => void) | undefined;
    const adapter: PaneActivator = {
      setActivePane: () => new Promise<void>((resolve) => { release = resolve; }),
    };
    const order: string[] = [];
    const done = activatePane(adapter, 's1', null, () => order.push('attached'));

    expect(order).toEqual([]); // still attaching
    release?.();
    await done;
    expect(order).toEqual(['attached']);
  });
});

describe('surfaces with a page', () => {
  const page = { render: 'iframe' as const, url: 'http://localhost:5173/' };

  it('tells a browser, a Tool, and a terminal apart', () => {
    expect(surfaceKindOf(entry('b', { type: 'browser', browser: page }))).toBe('browser');
    expect(surfaceKindOf(entry('t', { browser: page }))).toBe('tool');
    expect(surfaceKindOf(entry('s'))).toBe('terminal');
  });

  it('skips a renderer this build does not know: a browser goes, and a Tool is its terminal', () => {
    const unknown = { render: 'screencast', url: 'http://localhost:5173/' } as unknown as typeof page;
    const browser = entry('b', { type: 'browser', browser: unknown });
    const tool = entry('t', { browser: unknown });
    expect(framedPage(browser)).toBeNull();
    expect(attachableDirectoryEntries([browser, tool]).map((e) => e.surfaceId)).toEqual(['t']);
    expect(surfaceKindOf(tool)).toBe('terminal');
  });

  it('names kind and display on a page, and nothing new on a terminal', () => {
    expect(directoryWallSessions([entry('t', { browser: page })])[0]).toMatchObject({ kind: 'tool', browserDisplay: 'iframe' });
    expect(directorySessionItems([entry('b', { type: 'browser', browser: page })], null)[0]).toMatchObject({ kind: 'browser', browserDisplay: 'iframe' });
    expect(directoryWallSessions([entry('s')])[0]).not.toHaveProperty('kind');
  });
});

describe('nextKeptFrames', () => {
  const live = new Set(['a', 'b', 'c', 'd', 'e']);
  const clean = () => false;

  it('brings the shown frame to the front, and drops one no longer listed', () => {
    expect(nextKeptFrames(['a', 'b'], 'b', live, 4, clean)).toEqual(['b', 'a']);
    expect(nextKeptFrames(['a', 'gone'], null, live, 4, clean)).toEqual(['a']);
  });

  it('answers the same array when nothing moved, so nothing renders again', () => {
    const current = ['a', 'b'];
    expect(nextKeptFrames(current, 'a', live, 4, clean)).toBe(current);
  });

  it('past the bound drops the oldest, sparing unsaved edits and the shown frame', () => {
    expect(nextKeptFrames(['a', 'b', 'c', 'd'], 'e', live, 4, clean)).toEqual(['e', 'a', 'b', 'c']);
    expect(nextKeptFrames(['a', 'b', 'c', 'd'], 'e', live, 4, (id) => id === 'd')).toEqual(['e', 'a', 'b', 'd']);
    expect(nextKeptFrames(['a', 'b', 'c', 'd'], 'e', live, 4, (id) => id !== 'e')).toEqual(['e', 'a', 'b', 'c', 'd']);
  });

  it('never drops the frame shown last, whose dirty report may still be on its way', () => {
    // `a` was just left; every older frame holds edits.
    expect(nextKeptFrames(['a', 'b', 'c', 'd'], 'e', live, 4, (id) => id === 'b' || id === 'c' || id === 'd')).toEqual(['e', 'a', 'b', 'c', 'd']);
    expect(nextKeptFrames(['a', 'b', 'c', 'd', 'e'], null, live, 4, (id) => id !== 'a')).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});
