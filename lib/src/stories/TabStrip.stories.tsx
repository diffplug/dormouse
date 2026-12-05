import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { TabStrip } from '../components/wall/TabStrip';
import type { AgentBrowserTab } from '../lib/agent-browser-tab';

/**
 * The tab strip every tabbed browser renderer draws under its header
 * (docs/specs/dor-browser.md → "Tabs"): absent below two tabs, × on hover and
 * always on the active tab, middle-click to close, double-click its own space
 * for a new tab — the stand-in host here opens a blank one.
 */
const PAGES: AgentBrowserTab[] = [
  { tabId: 't1', title: 'Vite + React', url: 'http://localhost:5173/', active: false },
  { tabId: 't2', title: 'Dormouse — a mouse-friendly multitasking terminal', url: 'https://dormouse.sh/', active: false },
  { tabId: 't3', title: null, url: 'https://github.com/diffplug/dormouse/pulls', active: false },
  { tabId: 't4', title: 'about:blank', url: 'about:blank', active: false },
];

function TabStripFrame({ count = 3, active = 1, width = 620 }: { count?: number; active?: number; width?: number }) {
  const [tabs, setTabs] = useState(() => PAGES.slice(0, count).map((tab, index) => ({ ...tab, active: index === active })));
  const select = (tabId: string) => setTabs((current) => current.map((tab) => ({ ...tab, active: tab.tabId === tabId })));
  return (
    <div className="bg-terminal-bg" style={{ width, height: 120 }}>
      <TabStrip
        tabs={tabs}
        onSelect={select}
        onClose={(tabId) => setTabs((current) => current.filter((tab) => tab.tabId !== tabId))}
        onOpen={() => setTabs((current) => [
          ...current.map((tab) => ({ ...tab, active: false })),
          { tabId: `n${current.length + 1}`, title: null, url: 'about:blank', active: true },
        ])}
      />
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
