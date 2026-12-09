import type { Meta, StoryObj } from '@storybook/react';
import { useEffect, useId, useState } from 'react';
import { TabStrip, useTabSwapGate } from '../components/wall/TabStrip';
import { registerAgentBrowserScreen } from '../components/wall/agent-browser-screen';
import type { AgentBrowserTab } from '../lib/agent-browser-tab';

/**
 * The tab strip every tabbed browser renderer draws under its header
 * (docs/specs/dor-browser.md → "Tabs"): absent below two tabs, × on hover and
 * always on the active tab, middle-click to close, right-click for its menu,
 * double-click its own space for a new tab — the stand-in screen here opens a
 * blank one.
 */
const PAGES: AgentBrowserTab[] = [
  { tabId: 't1', title: 'Vite + React', url: 'http://localhost:5173/', active: false },
  { tabId: 't2', title: 'Dormouse — a mouse-friendly multitasking terminal', url: 'https://dormouse.sh/', active: false },
  { tabId: 't3', title: null, url: 'https://github.com/diffplug/dormouse/pulls', active: false },
  { tabId: 't4', title: 'about:blank', url: 'about:blank', active: false },
];

function TabStripFrame({ count = 3, active = 1, width = 620 }: { count?: number; active?: number; width?: number }) {
  const surfaceId = useId();
  const [tabs, setTabs] = useState(() => PAGES.slice(0, count).map((tab, index) => ({ ...tab, active: index === active })));
  useEffect(() => {
    let current = tabs;
    const set = (next: AgentBrowserTab[]) => setTabs(current = next);
    const registration = registerAgentBrowserScreen(surfaceId, {
      snapshot: { renderMode: 'agent-browser-screencast', viewport: { w: 1280, h: 720, dpr: 1 }, syncEngaged: true },
      actions: { engageSync() {}, openModal() {} },
      chrome: { url: '', displayUrl: '', title: null, key: null },
      chromeActions: { navigate() {}, back() {}, forward() {}, reload() {} },
      tabs: {
        snapshot: () => current,
        select: (tabId) => set(current.map((tab) => ({ ...tab, active: tab.tabId === tabId }))),
        close: (tabId) => set(current.filter((tab) => tab.tabId !== tabId)),
        reload() {},
        open: (url = 'about:blank') => set([
          ...current.map((tab) => ({ ...tab, active: false })),
          { tabId: `n${current.length + 1}`, title: null, url, active: true },
        ]),
      },
      hostCapable: false,
    });
    return () => registration.dispose();
    // Registered once: the stand-in reads the strip's tabs through `current`.
  }, [surfaceId]);
  return (
    <div className="bg-terminal-bg" style={{ width, height: 120 }}>
      <TabStrip surfaceId={surfaceId} tabs={tabs} />
    </div>
  );
}

const meta: Meta<typeof TabStripFrame> = {
  title: 'Components/TabStrip',
  component: TabStripFrame,
  argTypes: {
    count: { control: { type: 'range', min: 1, max: 4, step: 1 } },
    active: { control: { type: 'range', min: 0, max: 3, step: 1 } },
    width: { control: { type: 'range', min: 160, max: 900, step: 10 } },
  },
};

export default meta;
type Story = StoryObj<typeof TabStripFrame>;

export const Default: Story = {};

/** A blank tab reads "New tab". */
export const WithNewTab: Story = { args: { count: 4, active: 3 } };

/** Narrow: titles truncate and the strip scrolls. */
export const Narrow: Story = { args: { count: 4, width: 240 } };

/** A swap to the iframe, which shows one page, asks before it closes the
 *  other tabs, over the pane. */
export const SwapConfirm: StoryObj<{ count: number }> = {
  args: { count: 3 },
  render: ({ count }) => <SwapConfirmFrame count={count} />,
};

function SwapConfirmFrame({ count }: { count: number }) {
  const { gate, overlay } = useTabSwapGate(count);
  useEffect(() => { gate('iframe', () => {}); }, [gate]);
  return (
    <div className="relative bg-terminal-bg" style={{ width: 480, height: 260 }}>
      <TabStrip surfaceId="swap-story" tabs={PAGES.slice(0, count).map((tab, index) => ({ ...tab, active: index === 0 }))} />
      {overlay}
    </div>
  );
}
