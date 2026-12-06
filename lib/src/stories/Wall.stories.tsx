import type { Meta, StoryObj } from '@storybook/react';
import { surfaceIdFor } from 'dor/protocol';
import { expect, userEvent, waitFor } from 'storybook/test';
import { Wall } from '../components/Wall';
import { SCENARIO_SHELL_PROMPT } from '../lib/platform';
import { flattenScenario, SCENARIO_LS_OUTPUT } from './fake-scenarios';
import { type ActivityState } from '../lib/terminal-registry';
import { requireElement, settleTerminalContext, settleTerminals, waitForCondition } from './settle-terminals';
import { getLeaderGesture } from '../lib/command-mode-gesture';

const meta: Meta<typeof Wall> = {
  title: 'App/Wall',
  component: Wall,
  // Hold every snapshot until the terminals have written their scenario and painted.
  // Stories that define their own `play` override this and call `settleTerminals()`
  // themselves at the end.
  play: () => settleTerminals(),
};

export default meta;
type Story = StoryObj<typeof Wall>;

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const paneCount = () => document.querySelectorAll('[data-pane-header-for]').length;
const doorCount = () => document.querySelectorAll('[data-door-id]').length;

/**
 * Wait for a count to reach `want`, and throw if it never does.
 *
 * Every helper below drives the Wall through the UI a user would, and each step
 * lands asynchronously — a split re-lays out the tree, a minimize moves a pane to
 * the baseboard and the Baseboard then measures its Doors. Sleeping a fixed
 * number of milliseconds and continuing regardless is what made these snapshots
 * unstable: on a slow runner the next step drives the pre-update DOM, and the
 * story captures a layout it never meant to build. Counts are relative to what
 * was on screen when the step started, so the same helper serves stories that
 * begin with different shapes.
 */
async function expectCount(count: () => number, want: number, what: string) {
  await waitForCondition(() => count() === want, { message: () => `expected ${want} ${what}, saw ${count()}` });
}

/**
 * Return to command mode with the leader chord, whatever keys it is set to
 * (`lib/dual-tap.ts`).
 *
 * Required between splits: a split is an intent to use the new terminal, so
 * `addSplitPanel` enters passthrough, and the wall ignores pane shortcuts there.
 * Without the chord the second split key is typed into the terminal instead, and
 * the story quietly builds one pane fewer than it means to.
 */
function enterCommandMode() {
  const { first, second } = getLeaderGesture();
  for (const code of [first, second]) {
    window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
  }
}

function withPrimedActivity(byId: Record<string, Partial<ActivityState>>) {
  return {
    primedSessionState: {
      byId,
    },
  };
}

async function splitPanes() {
  // The Wall must be live before it can act on a keystroke; settling its terminals
  // is the readiness signal (it also covers the primed-state gate).
  await settleTerminals();
  const panesBefore = paneCount();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '"', bubbles: true }));
  await expectCount(paneCount, panesBefore + 1, 'panes after the vertical split');
  enterCommandMode();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '%', bubbles: true }));
  await expectCount(paneCount, panesBefore + 2, 'panes after the horizontal split');
  // No trailing Enter: the second split already left the wall in passthrough on
  // the pane it created, which is the resting state these stories capture.
}

async function minimizeSelectedPane() {
  await settleTerminals();
  const doorsBefore = doorCount();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }));
  await expectCount(doorCount, doorsBefore + 1, 'doors after minimizing');
}

async function minimizeFirstVisiblePane() {
  const doorsBefore = doorCount();
  const button = await requireElement<HTMLButtonElement>(
    'button[aria-label="Minimize"]',
    'pane Minimize button',
  );
  button.click();
  await expectCount(doorCount, doorsBefore + 1, 'doors after minimizing');
}

async function openAlertDialog() {
  const header = await requireElement<HTMLElement>('[data-pane-header-for]', 'pane header');
  header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
  await settleTerminalContext();
}

export const Default: Story = {
  parameters: { fakePty: { scenario: flattenScenario(SCENARIO_SHELL_PROMPT) } },
};

export const MultiPane: Story = {
  parameters: { fakePty: { scenario: flattenScenario(SCENARIO_LS_OUTPUT) } },
  play: async () => {
    await splitPanes();
    await settleTerminals();
  },
};

export const WithDoors: Story = {
  parameters: { fakePty: { scenario: flattenScenario(SCENARIO_LS_OUTPUT) } },
  play: async () => {
    await splitPanes();
    await minimizeFirstVisiblePane();
    await minimizeFirstVisiblePane();
    await settleTerminals();
  },
};

/** `ls -la` typed in command mode: `l` raises the stray-key prompt, which
 *  swallows the rest, so the `-` never splits. */
export const StrayKeyPrompt: Story = {
  parameters: { fakePty: { scenario: flattenScenario(SCENARIO_SHELL_PROMPT) } },
  play: async () => {
    await settleTerminals();
    const panesBefore = paneCount();
    for (const key of 'ls -la') window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    await requireElement('[data-stray-key-prompt]', 'stray-key prompt');
    if (paneCount() !== panesBefore) throw new Error(`a stray word split the Wall: ${paneCount()} panes`);
    await settleTerminals();
  },
};

export const AlertRingingDoor: Story = {
  args: {
    initialPaneIds: ['surface:1'],
  },
  parameters: {
    fakePty: { scenario: flattenScenario(SCENARIO_SHELL_PROMPT) },
    ...withPrimedActivity({
      'surface:1': {
        status: 'ALERT_RINGING',
        todo: false,
      },
    }),
  },
  play: async () => {
    await minimizeSelectedPane();
    await wait(100);
    await settleTerminals();
  },
};

export const AlertModalOpen: Story = {
  args: {
    initialPaneIds: ['surface:1'],
  },
  parameters: {
    fakePty: { scenario: flattenScenario(SCENARIO_SHELL_PROMPT) },
    ...withPrimedActivity({
      'surface:1': {
        status: 'ALERT_RINGING',
        todo: false,
      },
    }),
  },
  play: async () => {
    // Settle first: the context reports the primed ALERT_RINGING status, so
    // opening it earlier would snapshot a wall whose alert rows are still cold.
    await settleTerminals();
    await openAlertDialog();
  },
};

export const MinimizedRingingSession: Story = {
  args: {
    initialPaneIds: ['surface:1'],
  },
  parameters: {
    fakePty: { scenario: flattenScenario(SCENARIO_SHELL_PROMPT) },
    ...withPrimedActivity({
      'surface:1': {
        status: 'ALERT_RINGING',
        todo: true,
      },
    }),
  },
  play: async () => {
    await minimizeSelectedPane();
    await wait(100);
    await settleTerminals();
  },
};

export const MultipleRingingSessions: Story = {
  args: {
    initialPaneIds: ['surface:1', 'surface:2', 'surface:3'],
  },
  parameters: {
    fakePty: { scenario: flattenScenario(SCENARIO_SHELL_PROMPT) },
    ...withPrimedActivity({
      'surface:1': {
        status: 'ALERT_RINGING',
        todo: false,
      },
      'surface:2': {
        status: 'ALERT_RINGING',
        todo: true,
      },
      'surface:3': {
        status: 'IDLE',
        todo: false,
      },
    }),
  },
};

/** Real context, backed by the deterministic demo shell: right-click opens its properties. */
export const TerminalContext: Story = {
  args: { initialPaneIds: ['surface:1'], initialMode: 'passthrough' },
  parameters: { fakePty: { scenario: SCENARIO_SHELL_PROMPT } },
  play: async () => {
    await settleTerminals();
    const header = await requireElement('[data-pane-header-for="surface:1"]', 'terminal header');
    header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    await settleTerminalContext();
  },
};

/** The same context switched to its aux terminal, started on that first showing. */
export const TerminalContextAux: Story = {
  ...TerminalContext,
  play: async (context) => {
    await TerminalContext.play!(context);
    const show = await requireElement<HTMLButtonElement>('[data-terminal-context] button[aria-label="Show aux terminal"]', 'aux terminal switch');
    show.click();
    await requireElement('[data-aux-terminal] .xterm', 'aux terminal');
    await settleTerminals();
  },
};

/** `!` in command mode opens the aux terminal and puts the keyboard in it, to type at once. */
export const TerminalContextAuxKey: Story = {
  args: { initialPaneIds: ['surface:1'], initialMode: 'command' },
  parameters: { fakePty: { scenario: SCENARIO_SHELL_PROMPT } },
  play: async () => {
    await settleTerminals();
    await userEvent.keyboard('!');
    const aux = await requireElement<HTMLElement>('[data-aux-terminal] .xterm', 'aux terminal');
    await waitFor(() => expect(aux.contains(document.activeElement)).toBe(true));
    await settleTerminals();
  },
};

/** Same-direction splits remain one weighted row, independent of creation order. */
function flatRowArgs(count: number) {
  const ids = Array.from({ length: count }, (_, i) => surfaceIdFor(i + 1));
  return {
    initialPaneIds: ids,
    restoredLathLayout: {
      version: 1,
      tree: { root: { kind: 'split', dir: 'row', children: ids.map(id => ({ node: { kind: 'leaf', id }, weight: 1 / ids.length })) } },
      leafMeta: Object.fromEntries(ids.map(id => [id, { component: 'terminal', tabComponent: 'terminal', title: id }])),
    },
  };
}

export const ThreePaneSplits: Story = {
  args: flatRowArgs(3),
  parameters: {
    fakePty: { scenario: flattenScenario(SCENARIO_SHELL_PROMPT) },
    docs: { description: { story: 'Drag a header to a pane edge, pause, then slide along the edge to widen the drop from one pane to the whole row. Every two-plus-one arrangement is available from this flat three-pane row.' } },
  },
};

export const ContiguousGroupDrop: Story = {
  args: flatRowArgs(4),
  parameters: {
    fakePty: { scenario: flattenScenario(SCENARIO_SHELL_PROMPT) },
    docs: { description: { story: 'The dashed outline shows the chosen group; the solid area is the exact drop destination. Pause on an edge, then slide along it to widen or narrow the group.' } },
  },
  play: async () => {
    await settleTerminals();
    const source = await requireElement<HTMLElement>('[data-lath-leaf="surface:4"] .lath-leaf-header', 'drag source');
    const target = await requireElement<HTMLElement>('[data-lath-leaf="surface:2"]', 'drag target');
    const neighbor = await requireElement<HTMLElement>('[data-lath-leaf="surface:3"]', 'slide target');
    const from = source.getBoundingClientRect();
    const to = target.getBoundingClientRect();
    const across = neighbor.getBoundingClientRect();
    source.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: from.x + 20, clientY: from.y + 15 }));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: to.x + to.width / 2, clientY: to.y + 5 }));
    // The pause anchors the slide; its badge invites widening.
    await waitForCondition(() => document.querySelector('[data-lath-drop-choice]')?.textContent?.includes('slide along the edge') === true);
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: across.x + across.width / 2, clientY: across.y + 5 }));
    await waitForCondition(() => document.querySelector('[data-lath-drop-choice]')?.textContent?.includes('2 panes') === true);
  },
};

const SELF_FOCUSING_PAGE = '/fixtures/self-focusing-page.htm';

function terminalBesidePage(url: string) {
  return {
    initialPaneIds: ['surface:1', 'surface:2'],
    initialMode: 'command' as const,
    restoredLathLayout: {
      version: 1,
      tree: { root: { kind: 'split', dir: 'row', children: [
        { node: { kind: 'leaf', id: 'surface:1' }, weight: 0.5 },
        { node: { kind: 'leaf', id: 'surface:2' }, weight: 0.5 },
      ] } },
      leafMeta: {
        'surface:1': { component: 'terminal', tabComponent: 'terminal', title: 'surface:1' },
        'surface:2': { component: 'browser', tabComponent: 'surface', title: 'Self-focusing page', params: { url } },
      },
    },
  };
}

/** A terminal beside a framed page that focuses itself every 200 ms. */
export const ParkedPageGetsNoKeys: Story = {
  render: (args) => <Wall {...args} {...terminalBesidePage(`${location.origin}${SELF_FOCUSING_PAGE}`)} />,
  parameters: { fakePty: { scenario: flattenScenario(SCENARIO_SHELL_PROMPT) } },
};
