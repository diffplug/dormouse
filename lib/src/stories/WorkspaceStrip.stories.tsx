import { setWorkspaceMoveError } from '../lib/workspace-ui-store';
import { useEffect } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { workspaceIdFor } from 'dor/protocol';
import { expect, waitFor } from 'storybook/test';
import { flushSync } from 'react-dom';
import { cfg } from '../cfg';
import { renameWorkspace } from '../lib/workspace-store';
import { WorkspaceStrip } from '../components/WorkspaceStrip';
import { registerWallHandle, stubWallHandle } from '../components/wall/wall-handles';
import { requireElement, waitForPrimedState } from './settle-terminals';

/** Workspace ids by position, so `parameters.primedWorkspaces` and the story's
 *  membership and stub handle all name the same ones. */
const ws = (index: number) => workspaceIdFor(index + 1);

function primed(names: string[], activeIndex: number, membership?: Record<number, string[]>) {
  return {
    workspaces: names.map((name, index) => ({ id: ws(index), name })),
    activeId: ws(activeIndex),
    membership: Object.fromEntries(
      Object.entries(membership ?? {}).map(([index, ids]) => [ws(Number(index)), ids]),
    ),
  };
}

/** The Workspace model comes from `parameters.primedWorkspaces`, which the
 *  preview decorator writes before first render (the strip reads the store on
 *  its first) and clears after. */
function StripStory({ width = 640, busyIndex, todoLabels, blockedLabels, tearsOut = false }: {
  width?: number | string;
  busyIndex?: number;
  /** Stands in for a host with windows, which offers Move to new window. */
  tearsOut?: boolean;
  /** By position: what a Workspace's TODO pill says its click selects. */
  todoLabels?: Record<number, string>;
  /** By position: the blocked members its blocked mark cycles, in turn. */
  blockedLabels?: Record<number, string[]>;
}) {
  // Stand-ins for mounted Walls: the close flow asks one about running work, and
  // a TODO pill asks where its click lands. `closeAll` never resolves: the story
  // is the confirmation, not what follows it.
  useEffect(() => {
    const indices = new Set([busyIndex, ...Object.keys({ ...todoLabels, ...blockedLabels }).map(Number)]
      .filter((index) => index !== undefined));
    const releases = [...indices].map((index) => {
      const label = todoLabels?.[index] ?? null;
      const blocked = blockedLabels?.[index] ?? [];
      let turn = 0;
      return registerWallHandle(stubWallHandle(ws(index), {
        ...(index === busyIndex ? {
          needsCloseConfirmation: () => true,
          closeAll: () => new Promise<null>(() => {}),
        } : {}),
        peekNextMember: (kind) => (kind === 'todo' ? label : blocked[turn % blocked.length] ?? null),
        enterNextMember: (kind) => (kind === 'blocked' && blocked.length ? blocked[turn++ % blocked.length] : null),
      }));
    });
    return () => releases.forEach((release) => release());
  }, [busyIndex, todoLabels, blockedLabels]);

  return (
    <div className="bg-app-bg text-app-fg flex h-[30px] items-end" style={{ width }}>
      <WorkspaceStrip className="self-stretch px-1.75" onMoveToNewWindow={tearsOut ? () => {} : undefined} />
    </div>
  );
}

const meta: Meta<typeof StripStory> = {
  title: 'Components/WorkspaceStrip',
  component: StripStory,
};

export default meta;
type Story = StoryObj<typeof StripStory>;

/** Content-sized tabs share the Door geometry and use the pane-header palettes. */
export const Default: Story = {
  parameters: { primedWorkspaces: primed(['Workspace 1', 'Deploys'], 1) },
};

export const ContentSized: Story = {
  parameters: { primedWorkspaces: primed(['App', 'Agents', 'Release pipeline', 'Docs'], 0) },
};

/** Every tab shows its Workspace's TODO pill; only a HIDDEN one wears the alarm
 *  inset, the visible one's panes already ringing (`docs/specs/alert.md` → the
 *  Workspace union). The pill is a borderless button: hover it for the wash and
 *  the Surface its click selects (`docs/specs/layout.md` → Workspace tabs). */
export const Indicators: Story = {
  args: { todoLabels: { 0: 'vim notes.md', 1: 'claude', 2: 'pnpm dev' } },
  parameters: {
    primedWorkspaces: primed(['Builds', 'Agents', 'Workspace 3'], 2, {
      0: ['surface:1', 'surface:2'],
      1: ['surface:3'],
      2: ['surface:4'],
    }),
    // Applied two frames after mount by the preview decorator, which clears
    // Activity for every session-less id first.
    primedSessionState: {
      byId: {
        'surface:1': { status: 'ALERT_RINGING' },
        'surface:2': { todo: true },
        'surface:3': { todo: true },
        // The visible Workspace owes attention too: its TODO pill, no inset.
        'surface:4': { status: 'ALERT_RINGING', todo: true },
      },
    },
  },
  play: () => waitForPrimedState(),
};

/** The union's program status after each name: blocked over working. While any
 *  member is blocked the blocked mark has the TODO pill's place, so `Review`,
 *  blocked with a TODO on another member, shows only the warning triangle; working
 *  leaves the pill beside the spinner (`Docs`; `docs/specs/alert.md` → UI
 *  Contract). The blocked mark is its own button, on the active tab too: hover
 *  it to see it dim and the blocked member its click enters, press it to see it
 *  shrink as the TODO pill does. */
export const ProgramStatus: Story = {
  args: { blockedLabels: { 1: ['claude'], 2: ['claude', 'codex'] }, todoLabels: { 2: 'vim notes.md', 3: 'pnpm dev' } },
  parameters: {
    primedWorkspaces: primed(['Builds', 'Agents', 'Review', 'Docs'], 2, {
      0: ['surface:1'],
      1: ['surface:2', 'surface:3'],
      2: ['surface:4', 'surface:5', 'surface:6'],
      3: ['surface:7'],
    }),
    primedSessionState: {
      byId: {
        'surface:1': { phase: 'working' },
        // Blocked wins over a working member.
        'surface:2': { phase: 'working' },
        'surface:3': { phase: 'blocked' },
        'surface:4': { phase: 'blocked' },
        // The TODO stands, unseen while its Workspace is blocked.
        'surface:5': { todo: true },
        'surface:6': { phase: 'blocked' },
        'surface:7': { phase: 'working', todo: true },
      },
    },
  },
  play: async () => {
    await waitForPrimedState();
    // The active tab's mark names the blocked member a click enters, then the next.
    const mark = await requireElement<HTMLButtonElement>(`[data-workspace-tab-blocked="${ws(2)}"]`, 'active blocked mark');
    mark.focus();
    await waitFor(() => expect(mark.title).toBe('Next blocked: claude'));
    mark.click();
    await waitFor(() => expect(mark.title).toBe('Next blocked: codex'));
    mark.blur();
    expect(document.querySelector(`[data-workspace-tab-blocked="${ws(0)}"]`)).toBeNull();
    expect(document.querySelector(`[data-workspace-tab-todo="${ws(2)}"]`)).toBeNull();
    await requireElement(`[data-workspace-tab-todo="${ws(3)}"]`, 'working tab\'s TODO pill');
  },
};

export const Renaming: Story = {
  parameters: { primedWorkspaces: primed(['Workspace 1', 'Deploys'], 1) },
  play: async () => {
    const tab = await requireElement<HTMLElement>('[data-workspace-tab-shown="true"] button', 'active workspace tab');
    tab.click();
    await requireElement('[data-workspace-rename-for]', 'rename editor');
  },
};

/** Past the point where tabs still fit, none shrinks: the ones with no room
 *  go behind "N more…", which wears what they owe (a ringing `Docs`, a TODO in
 *  `Scratch`). The shown `Builds`, past the cut, takes the last place. */
export const Overflow: Story = {
  args: { width: 460 },
  parameters: {
    primedWorkspaces: primed(['Workspace 1', 'Deploys', 'Agents', 'Release pipeline', 'Docs', 'Scratch', 'Builds'], 6, {
      4: ['surface:1'],
      5: ['surface:2'],
    }),
    primedSessionState: {
      byId: {
        'surface:1': { status: 'ALERT_RINGING' },
        'surface:2': { todo: true },
      },
    },
  },
  play: async () => {
    await waitForPrimedState();
    await requireElement('[data-workspace-more="shown"]', '"N more…"');
    await expect(document.querySelector(`[data-workspace-tab="${ws(6)}"]`)?.hasAttribute('data-workspace-tab-overflow')).toBe(false);
  },
};

/** The dropdown: one numbered row per hidden Workspace, in strip order, each
 *  saying what it owes. */
export const OverflowMenu: Story = {
  ...Overflow,
  play: async () => {
    await waitForPrimedState();
    (await requireElement<HTMLButtonElement>('[data-workspace-more="shown"]', '"N more…"')).click();
    await requireElement(`[data-workspace-more-item="${ws(5)}"]`, 'Scratch row');
  },
};

/** Real flex layout: jsdom's mocked tab rects cannot detect an animated width
 *  being shrunk a second time before it reaches its measured endpoint. */
export const WidthTween: Story = {
  args: { width: 640 },
  parameters: { primedWorkspaces: primed(['Alpha', 'Bravo', 'Charlie'], 0) },
  play: async ({ canvasElement }) => {
    const tab = await requireElement<HTMLElement>(`[data-workspace-tab="${ws(1)}"]`, 'Bravo tab');
    const animate = cfg.layout.animate;
    const matchMedia = window.matchMedia;
    const animations: Animation[] = [];
    try {
      // Snapshot runs normally disable motion; this story checks its geometry
      // at exact times, then finishes it before the screenshot. Selfie also
      // renders preferring reduced motion, which snaps the tween as well.
      cfg.layout.animate = true;
      window.matchMedia = (query) => {
        const list = matchMedia.call(window, query);
        if (query.includes('prefers-reduced-motion')) Object.defineProperty(list, 'matches', { value: false });
        return list;
      };
      const before = tab.getBoundingClientRect().width;
      flushSync(() => renameWorkspace(ws(1), 'Bravo has a very long title'));
      animations.push(...canvasElement.getAnimations({ subtree: true }));
      const widthTween = animations.find((animation) => animation.effect instanceof KeyframeEffect
        && animation.effect.target === tab
        && animation.effect.getKeyframes().some((frame) => frame.width !== undefined));
      expect(widthTween).toBeDefined();
      widthTween!.pause();
      widthTween!.currentTime = 0;
      expect(tab.getBoundingClientRect().width).toBeCloseTo(before, 1);

      const duration = Number(widthTween!.effect!.getComputedTiming().duration);
      widthTween!.currentTime = duration - 0.001;
      const lastFrame = tab.getBoundingClientRect().width;
      widthTween!.finish();
      const settled = tab.getBoundingClientRect().width;
      expect(settled).toBeGreaterThan(before);
      expect(lastFrame).toBeCloseTo(settled, 1);
      expect(getComputedStyle(tab).flexShrink).toBe('0');
    } finally {
      animations.forEach((animation) => animation.cancel());
      cfg.layout.animate = animate;
      window.matchMedia = matchMedia;
    }
  },
};

/** Closing a Workspace that holds work asks first; with no Window behind it the
 *  confirmation is viewport-centered. */
export const CloseConfirm: Story = {
  args: { busyIndex: 1 },
  parameters: { primedWorkspaces: primed(['Workspace 1', 'Deploys'], 1) },
  play: async () => {
    const close = await requireElement<HTMLButtonElement>(
      '[data-workspace-tab-shown="true"] [data-workspace-tab-close]',
      'close button',
    );
    close.click();
    await requireElement('#kill-confirm-title', 'kill confirmation');
  },
};


export const MoveRefused: Story = {
  parameters: { primedWorkspaces: primed(['Workspace 1', 'Deploys'], 1) },
  play: async () => {
    await requireElement('[data-workspace-tab]', 'workspace tab');
    setWorkspaceMoveError({ id: ws(1), reason: 'Approve or decline pending Tools before moving this Workspace' });
    await requireElement('#workspace-move-error', 'move refusal');
  },
};

/** Right-click (or Shift+F10 on a focused tab, or `?` on a highlighted one)
 *  opens the tab's menu under it, left edges aligned, every row numbered. A row
 *  that does not apply keeps its place and number, disabled. */
export const TabMenu: Story = {
  args: { tearsOut: true },
  parameters: { primedWorkspaces: primed(['Workspace 1', 'Deploys', 'Notes'], 1) },
  play: async () => {
    const tab = await requireElement<HTMLElement>(`[data-workspace-tab="${ws(1)}"]`, 'Deploys tab');
    tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    await requireElement('[role="menu"]', 'tab menu');
  },
};

/** The first Workspace pinned as the sidebar (`docs/specs/layout.md` → "Sidebar"),
 *  the second main beside it. */
function pinnedFirst(names: string[], collapsed: boolean) {
  return { ...primed(names, collapsed ? 1 : 0), mainId: ws(1), sidebar: { id: ws(0), collapsed } };
}

/** The sidebar's tab leads the strip, never overflowing, with its toggle where
 *  others show `×`. Expanded, it and the main Workspace's tab both look selected,
 *  whichever holds the keyboard. */
export const SidebarExpanded: Story = {
  parameters: { primedWorkspaces: pinnedFirst(['Notes', 'Workspace 1', 'Deploys'], false) },
  play: () => requireElement('[data-workspace-tab-sidebar="expanded"]', 'expanded sidebar tab').then(() => {}),
};

/** Collapsed, the sidebar's tab reads as hidden, its toggle unfilled. */
export const SidebarCollapsed: Story = {
  parameters: { primedWorkspaces: pinnedFirst(['Notes', 'Workspace 1', 'Deploys'], true) },
  play: () => requireElement('[data-workspace-tab-sidebar="collapsed"]', 'collapsed sidebar tab').then(() => {}),
};

/** The sidebar's own menu: Unpin sidebar, Move to new window kept in place,
 *  disabled until it is unpinned, and Collapse sidebar where others show Close. */
export const SidebarTabMenu: Story = {
  args: { tearsOut: true },
  parameters: { primedWorkspaces: pinnedFirst(['Notes', 'Workspace 1', 'Deploys'], false) },
  play: async () => {
    const tab = await requireElement<HTMLElement>(`[data-workspace-tab="${ws(0)}"]`, 'sidebar tab');
    tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    const moveRow = await requireElement<HTMLElement>('[data-workspace-menu-item="new-window"]', 'move to new window row');
    await expect(moveRow.getAttribute('aria-disabled')).toBe('true');
    await requireElement('[data-workspace-menu-item="collapse"]', 'collapse row');
  },
};

/** Another tab's menu while a sidebar is pinned: Pin as sidebar stays in place,
 *  disabled, naming the sidebar. */
export const PinDisabledTabMenu: Story = {
  args: { tearsOut: true },
  parameters: { primedWorkspaces: pinnedFirst(['Notes', 'Workspace 1', 'Deploys'], false) },
  play: async () => {
    const tab = await requireElement<HTMLElement>(`[data-workspace-tab="${ws(2)}"]`, 'Deploys tab');
    tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    const pin = await requireElement<HTMLElement>('[data-workspace-menu-item="sidebar"]', 'pin row');
    await expect(pin.getAttribute('aria-disabled')).toBe('true');
  },
};

