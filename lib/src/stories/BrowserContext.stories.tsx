import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { expect } from 'storybook/test';
import { ArrowClockwiseIcon, ArrowLeftIcon, ArrowRightIcon, FrameCornersIcon, XIcon } from '@phosphor-icons/react';
import { PANE_HEADER_HEIGHT_PX } from '../components/design';
import { BrowserContextView, type BrowserContextViewProps } from '../components/wall/BrowserContextView';
import { BrowserDisplayIcon } from '../components/wall/BrowserDisplayIcon';
import { browserDisplayMode } from '../components/wall/agent-browser-screen';
import { contextHostStyle } from '../components/wall/TerminalContextOverlay';
import { placeTerminalContext, type ContextSide } from '../components/wall/terminal-context-placement';

// A browser Surface's context — what its header right-click and command-mode
// `?` open — beside or over a stand-in browser pane. Each scenario is a fixture.

type Fixture = Pick<BrowserContextViewProps, 'title' | 'url' | 'served' | 'current' | 'offered' | 'size' | 'agentCommand' | 'todo'> & { label: string; resize?: boolean };

const focus = () => {};
const PRESETS = { desktop: { width: 1440, height: 900 }, laptop: { width: 1280, height: 800 }, tablet: { width: 768, height: 1024 }, phone: { width: 390, height: 844 } };
const sizing = (resize: boolean, preset = 'desktop'): BrowserContextViewProps['size'] => ({ resize, preset, presets: PRESETS, onResize: () => {}, onPreset: () => {}, onCustom: () => {} });
const AUTOMATED = ['agent-browser-screencast', 'agent-browser-popout', 'playwright-screencast', 'playwright-popout'] as const;
const ALL = [...AUTOMATED, 'iframe', 'webview'] as const;
const NO_IFRAME = [...AUTOMATED, 'webview'] as const;
const VITE = { label: 'pnpm dev', port: 5173, onFocus: focus };
const FIXTURES = {
  webviewDev: { label: 'Webview · dev server', title: 'Settings · Dormouse', url: 'http://localhost:5173/settings?tab=remote', served: VITE, todo: false,
    current: 'webview', offered: ALL },
  webviewSite: { label: 'Webview · public site', title: 'Default web links to a Dormouse webview · Pull Request #1980', url: 'https://github.com/diffplug/dormouse/pull/1980/files#diff-3f9a', served: null, todo: false,
    current: 'webview', offered: NO_IFRAME },
  iframe: { label: 'Iframe · Storybook', title: 'Prototypes / Browser context · Storybook', url: 'http://localhost:6006/?path=/story/browser-context--default', served: { label: 'pnpm storybook', port: 6006, onFocus: focus }, todo: false,
    current: 'iframe', offered: ALL },
  agentBrowser: { label: 'agent-browser · keyed', title: 'Checkout · Dormouse', url: 'http://localhost:5173/checkout', served: VITE, todo: false, resize: true, size: sizing(true),
    current: 'agent-browser-screencast', offered: ALL, agentCommand: 'dor agent-browser --key checkout' },
  playwrightFixed: { label: 'Playwright · fixed size', title: 'Pricing · Dormouse', url: 'https://dormouse.sh/pricing', served: null, todo: true, size: sizing(false, 'laptop'),
    current: 'playwright-screencast', offered: NO_IFRAME, agentCommand: 'dor playwright --surface surface:12' },
  popout: { label: 'agent-browser · popout', title: 'Dormouse', url: 'http://localhost:5173/', served: { port: 5173 }, todo: false,
    current: 'agent-browser-popout', offered: ['agent-browser-screencast', 'agent-browser-popout', 'iframe'], agentCommand: 'dor agent-browser --surface surface:12' },
} satisfies Record<string, Fixture>;
type Scenario = keyof typeof FIXTURES;

/** The browser pane as its header draws it, with a stand-in page. */
function BrowserPane({ f, onContextMenu }: { f: Fixture; onContextMenu(): void }) {
  const served = f.served?.onFocus ? f.served : null;
  const url = new URL(f.url);
  return <div className="flex h-full flex-col overflow-hidden rounded-lg bg-terminal-bg">
    <div className="flex shrink-0 cursor-context-menu items-center gap-1.5 bg-header-active-bg px-1.5 text-xs text-header-active-fg" style={{ height: PANE_HEADER_HEIGHT_PX }}
      title="Right-click for the browser context" onContextMenu={event => { event.preventDefault(); onContextMenu(); }}>
      <BrowserDisplayIcon mode={browserDisplayMode({ renderMode: f.current, syncEngaged: !!f.resize })} size={14} />
      <ArrowLeftIcon size={14} /><ArrowRightIcon size={14} /><ArrowClockwiseIcon size={14} />
      {served && <span className="rounded px-1.5">{served.label} <span className="opacity-70">:{served.port}</span></span>}
      <span className="min-w-0 truncate font-medium">{served ? `${url.pathname}${url.search}` : `${url.host}${url.pathname}`}</span>
      <span className="ml-auto flex items-center gap-2"><FrameCornersIcon size={13} /><XIcon size={13} /></span>
    </div>
    <div className="flex-1 space-y-3 p-6 text-foreground">
      <div className="text-lg font-semibold">{f.title}</div>
      {[92, 80, 86, 60].map((width, index) => <div key={index} className="h-3 rounded bg-foreground/10" style={{ width: `${width}%` }} />)}
      <div className="h-32 rounded bg-foreground/5" />
    </div>
  </div>;
}

function BrowserContextStory({ initialScenario = 'webviewDev', shortcuts = false, wallWidth = 1100, wallHeight = 640, split = 0.42 }: { initialScenario?: Scenario; shortcuts?: boolean; wallWidth?: number; wallHeight?: number; split?: number; expand?: boolean }) {
  const [scenario, setScenario] = useState<Scenario>(initialScenario);
  const [open, setOpen] = useState(true);
  const [side, setSide] = useState<ContextSide | undefined>();
  const [todo, setTodo] = useState<Record<string, boolean>>({});
  const f: Fixture = FIXTURES[scenario];
  const wall = { x: 0, y: 0, width: wallWidth, height: wallHeight };
  const terminalWidth = Math.round(wallWidth * split);
  const browser = split > 0 ? { x: terminalWidth + 4, y: 0, width: wallWidth - terminalWidth - 4, height: wallHeight } : wall;
  const placement = placeTerminalContext(wall, browser, split > 0, side);
  return <main className="min-h-screen bg-app-bg p-5 font-mono text-sm text-foreground">
    <div className="mb-3" style={{ width: wallWidth }}>
      <div className="mb-2 flex items-center justify-between"><span className="font-semibold">Browser context</span><span className="text-muted">Right-click the browser header to reopen</span></div>
      <div className="flex flex-wrap gap-1" aria-label="Preview states">
        {(Object.keys(FIXTURES) as Scenario[]).map(id => <button key={id} type="button" aria-pressed={scenario === id} onClick={() => { setScenario(id); setOpen(true); }}
          className={`rounded px-2 py-1 ${scenario === id ? 'bg-header-active-bg text-header-active-fg' : 'text-muted hover:bg-foreground/10'}`}>{FIXTURES[id].label}</button>)}
      </div>
    </div>
    <div className="relative" style={{ width: wallWidth, height: wallHeight }}>
      {split > 0 && <div className="absolute overflow-hidden rounded-lg bg-terminal-bg text-terminal-fg" style={{ left: 0, top: 0, width: terminalWidth, height: wallHeight }}>
        <div className="flex items-center bg-header-inactive-bg px-2.5 text-header-inactive-fg" style={{ height: PANE_HEADER_HEIGHT_PX }}>pnpm dev</div>
        <pre className="m-0 p-3 leading-6 text-muted">{'~/projects/dormouse ❯ pnpm dev\n\n  VITE ready in 412 ms\n  ➜  Local: http://localhost:5173/'}</pre>
      </div>}
      <div className="absolute" style={{ left: browser.x, top: browser.y, width: browser.width, height: browser.height }}>
        <BrowserPane f={f} onContextMenu={() => setOpen(true)} />
      </div>
      {open && <div className="absolute flex flex-col" style={contextHostStyle(placement, 'properties')}>
        <BrowserContextView key={scenario} surfaceId="surface:12" {...f} todo={todo[scenario] ?? f.todo} shortcuts={shortcuts}
          placement={{ side: placement.side, available: placement.available, onChange: setSide }}
          onClose={() => setOpen(false)} onTodo={() => setTodo(current => ({ ...current, [scenario]: !(current[scenario] ?? f.todo) }))}
          onBack={() => {}} onForward={() => {}} onReload={() => {}} onCopy={async () => {}} onDisplay={() => {}} />
      </div>}
    </div>
  </main>;
}

const meta = {
  title: 'Components/Browser context',
  component: BrowserContextStory,
  parameters: { layout: 'fullscreen' },
  args: { initialScenario: 'webviewDev' },
  play: async ({ args, canvasElement }) => {
    const panel = canvasElement.querySelector<HTMLElement>('[data-context-kind="browser"]')!;
    // `+` shows every display action in the row, which wraps.
    if (args.expand) {
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true, cancelable: true }));
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    const bounds = panel.getBoundingClientRect();
    // Rows stack: none overlaps the next, however many lines it takes.
    const rows = [...panel.querySelectorAll<HTMLElement>('[data-context-properties] > .grid > *')];
    for (const row of rows) expect(row.scrollHeight, Object.keys(row.dataset).join()).toBeLessThanOrEqual(row.clientHeight);
    for (const [above, below] of rows.slice(1).map((row, index) => [rows[index], row])) {
      expect(above.getBoundingClientRect().bottom, Object.keys(above.dataset).join()).toBeLessThanOrEqual(below.getBoundingClientRect().top + 0.5);
    }
    // Every row holds one line, and no button spills out of the panel or its own box.
    for (const row of panel.querySelectorAll<HTMLElement>('[data-context-page-title], [data-context-url], [data-context-origin], [data-context-size], [data-context-agent]')) {
      expect(row.getBoundingClientRect().height).toBeLessThanOrEqual(28);
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    }
    for (const button of panel.querySelectorAll('button')) {
      const box = button.getBoundingClientRect();
      expect(box.left).toBeGreaterThanOrEqual(bounds.left);
      expect(box.right).toBeLessThanOrEqual(bounds.right);
      expect(button.scrollWidth, button.getAttribute('aria-label') ?? '').toBeLessThanOrEqual(button.clientWidth);
    }
  },
} satisfies Meta<typeof BrowserContextStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Keyboard: Story = { args: { shortcuts: true } };
export const AgentBrowser: Story = { args: { initialScenario: 'agentBrowser', shortcuts: true } };
/** A lone browser pane: the context covers its top half. */
export const SinglePane: Story = { args: { initialScenario: 'webviewSite', split: 0 } };
/** Every display action shown, wrapped onto more lines. */
export const KeyboardExpanded: Story = { args: { initialScenario: 'agentBrowser', shortcuts: true, expand: true } };
export const Narrow: Story = { args: { initialScenario: 'playwrightFixed', wallWidth: 760, split: 0.5 } };
