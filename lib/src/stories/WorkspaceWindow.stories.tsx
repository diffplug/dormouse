import type { Meta, StoryObj } from '@storybook/react';
import { AppBar } from '../../../standalone/src/AppBar';
import { WorkspaceWindow } from '../components/WorkspaceWindow';
import { terminalHeaderTier } from '../components/wall/TerminalPaneHeader';
import { flattenScenario, SCENARIO_LS_OUTPUT } from './fake-scenarios';
import { requireElement, settleTerminals, waitForCondition } from './settle-terminals';

const WORKSPACES = [
  { id: 'story-window-1', name: 'Workspace 1' },
  { id: 'story-window-2', name: 'Deploys' },
];

/** The Window as the standalone host composes it: the strip in the bar, one
 *  mounted Wall per Workspace below it. The Workspace model comes from
 *  `parameters.primedWorkspaces`, written before first render. */
function WorkspaceWindowStory() {
  return (
    // The title bar's hidden Close tooltip can extend past the window edge.
    // Keep it from widening Selfie's full-page capture beyond the viewport.
    <div className="flex h-[520px] flex-col overflow-x-clip">
      <AppBar />
      <WorkspaceWindow initialPaneIds={['surface:1']} />
    </div>
  );
}

const meta: Meta<typeof WorkspaceWindowStory> = {
  title: 'App/WorkspaceWindow',
  component: WorkspaceWindowStory,
  parameters: {
    fakePty: { scenario: flattenScenario(SCENARIO_LS_OUTPUT) },
    primedWorkspaces: { workspaces: WORKSPACES, activeId: WORKSPACES[0].id },
  },
};

export default meta;
type Story = StoryObj<typeof WorkspaceWindowStory>;

/**
 * Switching to the second Workspace: both Walls stay mounted in the same grid
 * cell, so the first one's terminal is still live behind the visible one and
 * never refits.
 */
export const TwoWorkspaces: Story = {
  play: async () => {
    await settleTerminals();
    const second = await requireElement<HTMLElement>(
      `[data-workspace-tab="${WORKSPACES[1].id}"] button`,
      'second workspace tab',
    );
    second.click();
    await settlePaneHeader(WORKSPACES[1].id);
  },
};

/** Waits for the shown Workspace's pane header to reach the tier its final
 *  width selects. The terminal can finish painting before the header observes
 *  its width, so `settleTerminals` alone can snapshot a narrow-tier header. */
async function settlePaneHeader(workspaceId: string) {
  const shownHeader = `[data-workspace-wall="${workspaceId}"][data-workspace-shown="true"] [data-pane-header-for]`;
  const header = await requireElement(shownHeader, 'shown pane header');
  await settleTerminals();
  // Split is the last control to appear as the pane grows.
  if (terminalHeaderTier(header.getBoundingClientRect().width) === 'full') {
    await requireElement(`${shownHeader} button[aria-label="Split left/right"]`, 'wide pane split button');
  }
}

async function selectWorkspaceChrome(next: number) {
  await settleTerminals();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  for (let i = 0; i < next; i++) {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  }
  const target = await requireElement<HTMLElement>(
    next === WORKSPACES.length ? '[data-workspace-new]' : `[data-workspace-tab="${WORKSPACES[next].id}"]`,
    'command selection target',
  );
  await waitForCondition(() => {
    const ring = document.querySelector('[data-ring="outline"]')?.closest('svg')?.parentElement;
    if (!ring) return false;
    const from = ring.getBoundingClientRect();
    const to = target.getBoundingClientRect();
    return Math.abs(from.left - to.left) < 0.1 && Math.abs(from.width - to.width) < 0.1;
  });
  await settlePaneHeader(WORKSPACES[0].id);
}

export const WorkspaceSelected: Story = { play: () => selectWorkspaceChrome(1) };
export const NewWorkspaceSelected: Story = { play: () => selectWorkspaceChrome(WORKSPACES.length) };

const SIDEBAR = { id: 'story-window-notes', name: 'Notes' };

/** A pinned sidebar beside the main Workspace: two columns of the one grid,
 *  their panes a pane gutter apart, the join band broken across that gutter,
 *  the sidebar holding the keyboard, its Baseboard showing Doors only and the
 *  Window's one command-mode hint. */
export const SidebarBesideMain: Story = {
  parameters: {
    primedWorkspaces: {
      workspaces: [SIDEBAR, ...WORKSPACES],
      activeId: SIDEBAR.id,
      mainId: WORKSPACES[0].id,
      sidebar: { id: SIDEBAR.id, collapsed: false },
    },
  },
  play: async () => {
    await requireElement(`[data-workspace-wall="${SIDEBAR.id}"][data-workspace-shown="true"]`, 'shown sidebar');
    await settlePaneHeader(WORKSPACES[0].id);
    await settlePaneHeader(SIDEBAR.id);
  },
};


/** The sidebar at a width dragged wider than the default, its column, the
 *  main tabs, and the join band's break all following it. */
export const SidebarStoredWidth: Story = {
  parameters: {
    primedWorkspaces: {
      ...SidebarBesideMain.parameters!.primedWorkspaces,
      sidebar: { id: SIDEBAR.id, collapsed: false, width: 520 },
    },
  },
  play: SidebarBesideMain.play,
};
