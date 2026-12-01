import { useContext, type ReactNode } from 'react';
import { ArrowClockwiseIcon, ArrowLeftIcon, ArrowRightIcon, ArrowsOutSimpleIcon, CaretDownIcon, EyeIcon, LinkIcon, PlugIcon, SmileyXEyesIcon, TerminalIcon, TextTIcon } from '@phosphor-icons/react';
import type { FixedBrowserViewport } from 'dor-lib-common/browser-viewports';
import { BROWSER_CONTEXT_KEYS, CONTEXT_KEYS, contextKey, KeyHint, Mnemonic } from './context-keys';
import { SUBTLE_ACTION_REST_COLOR_CLASS, SUBTLE_ACTION_WRAPPER_INTERACTION_CLASS } from '../design';
import { WindowFocusedContext } from './wall-context';
import { AgentRobotIcon } from './BrowserDisplayIcon';
import type { RenderMode } from './agent-browser-screen';
import { ACTION_BOX_CLASS, closedSelectKeyDown, ContextAction, ContextCopyAction, ContextDiagnostic, ContextShell, COPY_CHECK, COPY_ICON, KeyedSwitch, PortLaunchActions, useContextAttempt, type PortMode, type TerminalContextViewProps } from './TerminalContextView';

/** A screencast's viewport: Resize with pane, or a Fixed size. */
export interface BrowserContextSize {
  resize: boolean;
  /** The preset the Fixed size matches. */
  preset?: string;
  presets: Record<string, FixedBrowserViewport>;
  /** The Fixed size when no preset matches it. */
  custom?: FixedBrowserViewport;
  onResize(): void | Promise<void>;
  onPreset(name: string): void | Promise<void>;
  /** Opens the Display modal, which edits any size. */
  onCustom(): void;
}

export interface BrowserContextViewProps {
  surfaceId: string;
  title: string;
  url: string;
  closing?: boolean;
  origin?: { x: number; y: number };
  shortcuts?: boolean;
  placement?: TerminalContextViewProps['placement'];
  workspaceMove?: ReactNode;
  todo: boolean;
  /** The page's loopback port, and the terminal serving it where exactly one does. */
  served: { port: number; label?: string; onFocus?(): void } | null;
  /** Where the page shows now, among the renderers this Surface takes. */
  current: RenderMode;
  offered: readonly RenderMode[];
  /** Why the iframe cannot show this page, where it cannot. */
  iframeRefusal?: string | null;
  size?: BrowserContextSize;
  /** The `dor` command that drives this browser; absent for an iframe or webview. */
  agentCommand?: string;
  onClose(): void;
  onTodo(): void;
  onBack(): void;
  onForward(): void;
  onReload(): void;
  onCopy(text: string): Promise<void>;
  onDisplay(mode: PortMode): void | Promise<void>;
}

const MARK = 'shrink-0 text-muted';
const ROW = 'flex h-6 min-w-0 items-center gap-1';

/** A browser Surface's context (`docs/specs/dor-browser.md` → Browser Context). */
export function BrowserContextView(p: BrowserContextViewProps) {
  const { error, attempt } = useContextAttempt();
  const copy = (text: string) => () => attempt(() => p.onCopy(text));
  const K = BROWSER_CONTEXT_KEYS;
  const { served, size } = p;
  return <ContextShell kind="browser" mode="properties" closing={p.closing} origin={p.origin} placement={p.placement}
    keysLive={!!p.shortcuts && !p.closing} onClose={p.onClose}>
    {({ propertiesStyle, close, frameActions }) => <div data-context-properties className="@container min-h-0 overflow-auto pb-1" style={propertiesStyle}>
      <div data-context-title className="flex min-h-7 min-w-0 items-center gap-1">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1">
          <ContextCopyAction label={`Copy ${p.surfaceId}`} shortcut={CONTEXT_KEYS.copyId} keyInLabel onCopy={copy(p.surfaceId)}><Mnemonic text={p.surfaceId} k={CONTEXT_KEYS.copyId} />{COPY_ICON}</ContextCopyAction>
          {p.workspaceMove}
        </div>
        <div data-context-header-actions className="flex shrink-0 items-center gap-0.5 self-start">
          <ContextAction label="Back" shortcut={CONTEXT_KEYS.back} onClick={p.onBack}><ArrowLeftIcon size={15} /></ContextAction>
          <ContextAction label="Forward" shortcut={CONTEXT_KEYS.forward} onClick={p.onForward}><ArrowRightIcon size={15} /></ContextAction>
          <ContextAction label="Reload" shortcut={K.reload} onClick={p.onReload}><ArrowClockwiseIcon size={15} /></ContextAction>
          {frameActions}
        </div>
      </div>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] pl-1">
        <div data-context-page-title className={ROW}>
          <TextTIcon size={14} className={MARK} />
          <span className="min-w-0 truncate" title={p.title}>{p.title}</span>
          <ContextCopyAction label="Copy title" shortcut={K.copyTitle} confirmation={COPY_CHECK} onCopy={copy(p.title)}>{COPY_ICON}</ContextCopyAction>
          <span className="ml-auto" />
          <KeyedSwitch text="TODO" shortcut={CONTEXT_KEYS.todo} on={p.todo} onToggle={p.onTodo} label="TODO" />
        </div>
        <div data-context-url className={ROW}>
          <LinkIcon size={14} className={MARK} />
          <span className="min-w-0 truncate" title={p.url}>{p.url}</span>
          <ContextCopyAction label="Copy URL" shortcut={K.copyUrl} confirmation={COPY_CHECK} onCopy={copy(p.url)}>{COPY_ICON}</ContextCopyAction>
        </div>
        <div data-context-origin className={ROW}>
          <PlugIcon size={14} className={MARK} />
          {!served ? <span className="truncate text-muted">not served by a terminal here</span>
            : !served.onFocus ? <span className="truncate text-muted">no terminal matched :{served.port}</span>
            : <>
              <span className="min-w-0 truncate" title={`${served.label} :${served.port}`}>{served.label} <span className="text-muted">:{served.port}</span></span>
              <ContextAction label="Focus the origin terminal" shortcut={K.origin} keyInLabel onClick={() => { close(); served.onFocus!(); }}><TerminalIcon size={15} /><Mnemonic text="origin terminal" k={K.origin} /></ContextAction>
            </>}
        </div>
        <div data-context-display className="flex min-h-6 min-w-0 items-center gap-1">
          <EyeIcon size={14} className={MARK} />
          <PortLaunchActions offered={p.offered} iframeRefusal={p.iframeRefusal} current={p.current} onPort={mode => attempt(async () => { await p.onDisplay(mode); close(); })} />
        </div>
        {size && <SizeRow size={size} attempt={attempt} />}
        <div data-context-agent className={ROW}>
          {p.agentCommand ? <>
            <AgentRobotIcon size={14} className={MARK} />
            <code className="min-w-0 truncate" title={`Agents can drive this browser: ${p.agentCommand}`}>{p.agentCommand}</code>
            <ContextCopyAction label="Copy the command that drives this browser" shortcut={K.agent} keyInLabel onCopy={copy(p.agentCommand)}>{COPY_ICON}<Mnemonic text="agent" k={K.agent} /></ContextCopyAction>
          </> : <>
            <SmileyXEyesIcon size={14} className={MARK} />
            <span className="truncate text-muted" title="Show it in agent-browser or Playwright to hand it to an agent">agents can’t drive {p.current === 'webview' ? 'a webview' : 'an iframe'}</span>
          </>}
        </div>
      </div>
      {error && <ContextDiagnostic className="mt-1 break-words border-l-4 border-error bg-error/10 px-3 py-2">{error}</ContextDiagnostic>}
    </div>}
  </ContextShell>;
}

const CUSTOM = 'custom';
/** The presets offered by name, each with its key; any other size is in the list after them. */
const NAMED_SIZES = [['desktop', BROWSER_CONTEXT_KEYS.desktop], ['phone', BROWSER_CONTEXT_KEYS.phone]] as const;
const dimensions = ({ width, height }: FixedBrowserViewport) => `${width} × ${height}`;

function SizeRow({ size, attempt }: { size: BrowserContextSize; attempt(action: () => void | Promise<void>): Promise<boolean> }) {
  const focused = useContext(WindowFocusedContext);
  const K = BROWSER_CONTEXT_KEYS;
  const named = NAMED_SIZES.filter(([name]) => name in size.presets);
  const isNamed = (name: string | undefined) => named.some(([candidate]) => candidate === name);
  // The size shown now when no button names it: another preset, or a custom one.
  const other = size.resize ? null : size.preset && !isNamed(size.preset) ? size.preset : size.custom ? dimensions(size.custom) : null;
  const choose = (name: string) => void attempt(() => size.onPreset(name));
  return <div data-context-size className={ROW}>
    <ArrowsOutSimpleIcon size={14} className={MARK} />
    {named.map(([name, key]) => <ContextAction key={name} label={`${name} ${dimensions(size.presets[name])}`} pressed={!size.resize && size.preset === name} shortcut={key} keyInLabel onClick={() => choose(name)}><Mnemonic text={name} k={key} /></ContextAction>)}
    <ContextAction label="Resize with pane" pressed={size.resize} shortcut={K.resize} keyInLabel onClick={() => void attempt(size.onResize)}><Mnemonic text="resize with pane" k={K.resize} /></ContextAction>
    <span className={`relative ${ACTION_BOX_CLASS} ${SUBTLE_ACTION_REST_COLOR_CLASS} ${focused ? SUBTLE_ACTION_WRAPPER_INTERACTION_CLASS : ''} ${other ? 'bg-current/10' : ''}`}>
      <span className="whitespace-nowrap">{other ?? 'more…'}</span><CaretDownIcon size={10} weight="fill" /><KeyHint k={K.size} />
      <select aria-label="Other sizes" title="Other sizes" {...contextKey(K.size)} value="" className="absolute inset-0 cursor-pointer appearance-none opacity-0"
        onKeyDown={closedSelectKeyDown} onChange={event => { if (event.target.value === CUSTOM) size.onCustom(); else choose(event.target.value); }}>
        <option value="">Other sizes</option>
        {Object.entries(size.presets).filter(([name]) => !isNamed(name)).map(([name, viewport]) => <option key={name} value={name}>{name} {dimensions(viewport)}</option>)}
        <option value={CUSTOM}>custom…</option>
      </select>
    </span>
  </div>;
}
