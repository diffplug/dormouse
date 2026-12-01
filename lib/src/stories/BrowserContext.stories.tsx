import { useState, type ReactNode } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { ArrowClockwiseIcon, ArrowLeftIcon, ArrowRightIcon, ArrowSquareOutIcon, ArrowsLeftRightIcon, CheckIcon, CopyIcon, EyeIcon, FrameCornersIcon, LinkIcon, PlugIcon, SmileyXEyesIcon, TerminalIcon, TextTIcon, XIcon } from '@phosphor-icons/react';
import { BROWSER_PROVIDERS, type BrowserAutomationProvider } from 'dor-lib-common/browser-providers';
import { ELEVATED_PANE_SHADOW, OnOffSwitch, PANE_HEADER_HEIGHT_PX, TERMINAL_CONTEXT_SURFACE_CLASS, TERMINAL_SELECTION_BORDER_RADIUS } from '../components/design';
import { ContextKeysContext, contextKey, KeyHint, Mnemonic } from '../components/wall/context-keys';
import { ContextAction, ContextCopyAction } from '../components/wall/TerminalContextView';
import { AgentRobotIcon, BROWSER_DISPLAY_LABEL, BrowserDisplayIcon } from '../components/wall/BrowserDisplayIcon';
import { displayModeFor, type BrowserDisplayMode } from '../components/wall/agent-browser-screen';
import { contextHostStyle } from '../components/wall/TerminalContextOverlay';
import { placeTerminalContext } from '../components/wall/terminal-context-placement';

// Prototype of a browser Surface's context: what its header right-click and
// command-mode `?` open. Properties only — a browser has no `!` terminal.
// Nothing here is wired to a Wall; each scenario is a fixture.

type Renderer = 'webview' | 'iframe' | 'screencast' | 'popout';
interface Served { label: string; port: number; surface: string; command: string }
interface Fixture {
  label: string;
  renderer: Renderer;
  provider: BrowserAutomationProvider;
  url: string;
  title: string;
  /** The terminal serving the page's localhost port: one, several (`count`), or none. */
  served: Served | { count: number } | null;
  key?: string;
  resize?: boolean;
  viewport?: string;
  /** The host's iframe proxy frames http:// only. */
  iframeRefused?: boolean;
  todo?: boolean;
}

const VITE: Served = { label: 'pnpm dev', port: 5173, surface: 'surface:4', command: 'vite' };
const FIXTURES = {
  webviewDev: { label: 'Webview · dev server', renderer: 'webview', provider: 'agent-browser', url: 'http://localhost:5173/settings?tab=remote', title: 'Settings · Dormouse', served: VITE },
  webviewSite: { label: 'Webview · public site', renderer: 'webview', provider: 'agent-browser', url: 'https://github.com/diffplug/dormouse/pull/1980/files#diff-3f9a', title: 'Default web links to a Dormouse webview by nedtwigg · Pull Request #1980', served: null, iframeRefused: true },
  iframe: { label: 'Iframe · Storybook', renderer: 'iframe', provider: 'agent-browser', url: 'http://localhost:6006/?path=/story/prototypes-browser-context--default', title: 'Prototypes / Browser context · Storybook', served: { label: 'pnpm storybook', port: 6006, surface: 'surface:7', command: 'storybook' } },
  agentBrowser: { label: 'agent-browser · keyed', renderer: 'screencast', provider: 'agent-browser', url: 'http://localhost:5173/checkout', title: 'Checkout · Dormouse', served: VITE, key: 'checkout', resize: true },
  playwrightFixed: { label: 'Playwright · fixed size', renderer: 'screencast', provider: 'playwright', url: 'https://dormouse.sh/pricing', title: 'Pricing · Dormouse', served: null, resize: false, viewport: 'laptop', iframeRefused: true, todo: true },
  popout: { label: 'agent-browser · popout', renderer: 'popout', provider: 'agent-browser', url: 'http://localhost:5173/', title: 'Dormouse', served: { count: 2 } },
} satisfies Record<string, Fixture>;
type Scenario = keyof typeof FIXTURES;

const VIEWPORTS = { desktop: '1440 × 900', laptop: '1280 × 800', tablet: '768 × 1024' } as const;
const SURFACE_ID = 'surface:12';
const copied = async () => true;

/** Keys while the context's keys are live: the terminal context's where the meaning carries over. */
const KEYS = { copyId: 's', move: 'w', back: '[', forward: ']', reload: 'r', copyTitle: 'c', copyUrl: 'u', served: 'o', resize: 'z', viewport: 'v', agent: 'a', todo: 't', close: 'Escape' } as const;
const DISPLAY_KEYS = ['1', '2', '3', '4', '5', '6'] as const;

const MARK = 'shrink-0 text-muted';
const ROW = 'flex h-6 min-w-0 items-center gap-1';

function displayModeOf(f: Fixture): BrowserDisplayMode {
  if (f.renderer === 'webview' || f.renderer === 'iframe') return f.renderer;
  return displayModeFor(f.provider, f.renderer === 'popout' ? 'popout' : f.resize ? 'resize' : 'fixed');
}

function HeaderRow({ onClose }: { onClose(): void }) {
  return <div data-context-title className="flex min-h-7 min-w-0 items-center gap-1">
    <div className="flex min-w-0 flex-1 items-center gap-x-1">
      <ContextCopyAction label={`Copy ${SURFACE_ID}`} shortcut={KEYS.copyId} keyInLabel confirmation={<CheckIcon size={12} weight="bold" />} onCopy={copied}><Mnemonic text={SURFACE_ID} k={KEYS.copyId} /><CopyIcon size={12} /></ContextCopyAction>
      <ContextAction label="Move to another Workspace" shortcut={KEYS.move} keyInLabel><ArrowsLeftRightIcon size={15} /><Mnemonic text="workspace" k={KEYS.move} /></ContextAction>
    </div>
    <div data-context-header-actions className="flex shrink-0 items-center gap-0.5">
      <ContextAction label="Back" shortcut={KEYS.back}><ArrowLeftIcon size={15} /></ContextAction>
      <ContextAction label="Forward" shortcut={KEYS.forward}><ArrowRightIcon size={15} /></ContextAction>
      <ContextAction label="Reload" shortcut={KEYS.reload}><ArrowClockwiseIcon size={15} /></ContextAction>
      <ContextAction label="Close browser context" onClick={onClose} muted><XIcon size={15} /><KeyHint k={KEYS.close} /></ContextAction>
    </div>
  </div>;
}

/** The page's title and URL, each with its copy. */
function PageRows({ f, todo }: { f: Fixture; todo: ReactNode }) {
  return <>
    <div data-context-page-title className={ROW}>
      <TextTIcon size={14} className={MARK} />
      <span className="min-w-0 truncate" title={f.title}>{f.title}</span>
      <ContextCopyAction label="Copy title" shortcut={KEYS.copyTitle} confirmation={<CheckIcon size={12} weight="bold" />} onCopy={copied}><CopyIcon size={12} /></ContextCopyAction>
      <span className="ml-auto" />
      {todo}
    </div>
    <div data-context-url className={ROW}>
      <LinkIcon size={14} className={MARK} />
      <span className="min-w-0 truncate" title={f.url}>{f.url}</span>
      <ContextCopyAction label="Copy URL" shortcut={KEYS.copyUrl} confirmation={<CheckIcon size={12} weight="bold" />} onCopy={copied}><CopyIcon size={12} /></ContextCopyAction>
    </div>
  </>;
}

/** The terminal serving this page's localhost port, the dev-server chip's facts in full. */
function ServedRow({ served }: { served: Fixture['served'] }) {
  return <div data-context-served className={ROW}>
    <PlugIcon size={14} className={MARK} />
    {served === null ? <span className="truncate text-muted">Not served by a terminal here</span>
      : 'count' in served ? <span className="truncate text-muted">{served.count} terminals listen on this port</span>
      : <>
        <span className="min-w-0 truncate" title={`${served.label} · ${served.command} :${served.port} · ${served.surface}`}>{served.label} <span className="text-muted">{served.command} :{served.port} · {served.surface}</span></span>
        <ContextAction label={`Focus ${served.surface}`} shortcut={KEYS.served} keyInLabel><TerminalIcon size={15} /><Mnemonic text="origin terminal" k={KEYS.served} /></ContextAction>
      </>}
  </div>;
}

/** Where the page shows: the Display modal's renderer choice plus the system browser, as the
 *  terminal context's port row offers them; the current one pressed. */
function DisplayRow({ f, provider, onProvider }: { f: Fixture; provider: BrowserAutomationProvider; onProvider(next: BrowserAutomationProvider): void }) {
  const current = f.renderer === 'webview' || f.renderer === 'iframe' ? f.renderer : f.provider === provider ? f.renderer : null;
  const label = BROWSER_PROVIDERS[provider].label;
  const other: BrowserAutomationProvider = provider === 'agent-browser' ? 'playwright' : 'agent-browser';
  const actions: { key: Renderer | 'system' | 'switch'; face: ReactNode; label: string; disabled?: string }[] = [
    { key: 'webview', face: <><BrowserDisplayIcon mode="webview" size={15} />webview</>, label: BROWSER_DISPLAY_LABEL.webview },
    { key: 'system', face: <><ArrowSquareOutIcon size={15} />system browser</>, label: 'Open in system browser' },
    { key: 'iframe', face: <><BrowserDisplayIcon mode="iframe" size={15} />iframe</>, label: BROWSER_DISPLAY_LABEL.iframe, disabled: f.iframeRefused ? 'The embedded view frames http:// pages only' : undefined },
    { key: 'screencast', face: <><AgentRobotIcon size={15} />{label}</>, label: `${label} screencast` },
    { key: 'popout', face: <><BrowserDisplayIcon mode={displayModeFor(provider, 'popout')} size={15} />popout</>, label: `${label} popout` },
    { key: 'switch', face: <ArrowsLeftRightIcon size={15} />, label: `Use ${BROWSER_PROVIDERS[other].label} instead` },
  ];
  return <div data-context-display className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-1">
    <EyeIcon size={14} className={MARK} />
    {actions.map((action, index) => <ContextAction key={action.key} label={action.disabled ?? action.label} disabled={!!action.disabled} pressed={action.key === current}
      shortcut={DISPLAY_KEYS[index]} onClick={action.key === 'switch' ? () => onProvider(other) : undefined}>{action.face}</ContextAction>)}
  </div>;
}

/** Resize with pane, or a Fixed size: the Display modal's second half, for a screencast. */
function SizeRow({ f }: { f: Fixture }) {
  const [resize, setResize] = useState(!!f.resize);
  const [viewport, setViewport] = useState(f.viewport ?? 'desktop');
  return <div data-context-size className={ROW}>
    <span className="w-3.5 shrink-0" />
    <span className="shrink-0"><Mnemonic text="resize with pane" k={KEYS.resize} /></span>
    <span className="contents" {...contextKey(KEYS.resize)}><OnOffSwitch on={resize} onEnable={() => setResize(true)} onDisable={() => setResize(false)} label="Resize with pane" /></span>
    {!resize && <select aria-label="Fixed size" {...contextKey(KEYS.viewport)} value={viewport} onChange={event => setViewport(event.target.value)}
      className="h-6 min-w-0 flex-1 rounded border border-input-border bg-input-bg px-1 text-foreground">
      {Object.entries(VIEWPORTS).map(([name, size]) => <option key={name} value={name}>{name} {size}</option>)}
    </select>}
  </div>;
}

/** How an agent reaches this browser: its `dor` command, or why it cannot. */
function AgentRow({ f }: { f: Fixture }) {
  const driven = f.renderer === 'screencast' || f.renderer === 'popout';
  const command = `dor ${f.provider} ${f.key ? `--key ${f.key}` : `--surface ${SURFACE_ID}`}`;
  return <div data-context-agent className={ROW}>
    {driven ? <AgentRobotIcon size={14} className={MARK} /> : <SmileyXEyesIcon size={14} className={MARK} />}
    {driven ? <>
      <code className="min-w-0 truncate" title={command}>{command}</code>
      <ContextCopyAction label="Copy the command that drives this browser" shortcut={KEYS.agent} keyInLabel onCopy={copied}><CopyIcon size={12} /><Mnemonic text="agent" k={KEYS.agent} /></ContextCopyAction>
    </> : <span className="truncate text-muted" title="Pick an agent-browser or Playwright display above to hand it to an agent">agents can’t drive {f.renderer === 'webview' ? 'a webview' : 'an iframe'}</span>}
  </div>;
}

function BrowserContextView({ f, shortcuts, onClose }: { f: Fixture; shortcuts: boolean; onClose(): void }) {
  const [provider, setProvider] = useState(f.provider);
  const [todo, setTodo] = useState(!!f.todo);
  return <section aria-label="Browser context" data-browser-context tabIndex={-1} onContextMenu={event => event.preventDefault()}
    style={{ boxShadow: ELEVATED_PANE_SHADOW, '--context-radius': TERMINAL_SELECTION_BORDER_RADIUS } as React.CSSProperties}
    className={`${TERMINAL_CONTEXT_SURFACE_CLASS} @container relative flex min-h-0 flex-col overflow-auto pb-1 pl-2 pr-1 font-mono text-sm text-foreground outline-none`}>
    <ContextKeysContext.Provider value={shortcuts}>
      <HeaderRow onClose={onClose} />
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] pl-1">
        <PageRows f={f} todo={<div data-context-alerts className="flex shrink-0 items-center gap-x-1">
          <span title="TODO"><Mnemonic text="TODO" k={KEYS.todo} /></span>
          <span className="contents" {...contextKey(KEYS.todo)}><OnOffSwitch on={todo} onEnable={() => setTodo(true)} onDisable={() => setTodo(false)} label="TODO" /></span>
        </div>} />
        <ServedRow served={f.served} />
        <DisplayRow f={f} provider={provider} onProvider={setProvider} />
        {f.renderer === 'screencast' && <SizeRow f={f} />}
        <AgentRow f={f} />
      </div>
    </ContextKeysContext.Provider>
  </section>;
}

/** The browser pane as its header draws it, with a stand-in page. */
function BrowserPane({ f, onContextMenu }: { f: Fixture; onContextMenu(): void }) {
  const served = f.served && !('count' in f.served) ? f.served : null;
  const url = new URL(f.url);
  return <div className="flex h-full flex-col overflow-hidden rounded-lg bg-terminal-bg">
    <div className="flex shrink-0 cursor-context-menu items-center gap-1.5 bg-header-active-bg px-1.5 text-xs text-header-active-fg" style={{ height: PANE_HEADER_HEIGHT_PX }}
      title="Right-click for the browser context" onContextMenu={event => { event.preventDefault(); onContextMenu(); }}>
      <BrowserDisplayIcon mode={displayModeOf(f)} size={14} />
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

function BrowserContextStory({ initialScenario = 'webviewDev', shortcuts = false, wallWidth = 1100, wallHeight = 640, split = 0.42 }: { initialScenario?: Scenario; shortcuts?: boolean; wallWidth?: number; wallHeight?: number; split?: number }) {
  const [scenario, setScenario] = useState<Scenario>(initialScenario);
  const [open, setOpen] = useState(true);
  const f: Fixture = FIXTURES[scenario];
  const wall = { x: 0, y: 0, width: wallWidth, height: wallHeight };
  const terminalWidth = Math.round(wallWidth * split);
  const browser = split > 0 ? { x: terminalWidth + 4, y: 0, width: wallWidth - terminalWidth - 4, height: wallHeight } : wall;
  const placement = placeTerminalContext(wall, browser, split > 0);
  return <main className="min-h-screen bg-app-bg p-5 font-mono text-sm text-foreground">
    <div className="mb-3" style={{ width: wallWidth }}>
      <div className="mb-2 flex items-center justify-between"><span className="font-semibold">Browser context / prototype</span><span className="text-muted">Right-click the browser header to reopen</span></div>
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
        <BrowserContextView key={scenario} f={f} shortcuts={shortcuts} onClose={() => setOpen(false)} />
      </div>}
    </div>
  </main>;
}

const meta = {
  title: 'Prototypes/Browser context',
  component: BrowserContextStory,
  parameters: { layout: 'fullscreen' },
  args: { initialScenario: 'webviewDev' },
} satisfies Meta<typeof BrowserContextStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Keyboard: Story = { args: { shortcuts: true } };
export const AgentBrowser: Story = { args: { initialScenario: 'agentBrowser', shortcuts: true } };
/** A lone browser pane: the context covers its top half. */
export const SinglePane: Story = { args: { initialScenario: 'webviewSite', split: 0 } };
export const Narrow: Story = { args: { initialScenario: 'playwrightFixed', wallWidth: 760, split: 0.5 } };
