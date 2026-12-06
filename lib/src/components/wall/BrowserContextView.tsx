import { useState, type ReactNode } from 'react';
import { ArrowClockwiseIcon, ArrowLeftIcon, ArrowRightIcon, ArrowsOutSimpleIcon, BrowserIcon, LinkIcon, PlugIcon, SmileyXEyesIcon, TerminalIcon, TextTIcon } from '@phosphor-icons/react';
import type { FixedBrowserViewport } from 'dor-lib-common/browser-viewports';
import { BROWSER_CONTEXT_KEYS, CONTEXT_KEYS, Mnemonic, WIDE_HINT_CLASS } from './context-keys';
import { AgentRobotIcon } from './BrowserDisplayIcon';
import { pushUrlToPhone } from '../../remote/burrow/burrow-status-store';
import type { RenderMode } from './agent-browser-screen';
import { ContextAction, ContextChoices, ContextCopyAction, ContextDiagnostic, ContextShell, COPY_CHECK, COPY_ICON, KeyedSwitch, PortLaunchActions, useContextAttempt, type PortMode, type TerminalContextViewProps } from './TerminalContextView';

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
  return <ContextShell kind="browser" mode="properties" closing={p.closing} origin={p.origin} placement={p.placement} onClose={p.onClose}>
    {({ propertiesStyle, close, frameActions }) => <div data-context-properties className="@container min-h-0 overflow-auto pb-1" style={propertiesStyle}>
      {/* The actions wrap below the id rather than cover it. */}
      <div data-context-title className="flex min-h-7 min-w-0 flex-wrap items-center gap-1">
        <div className="flex flex-1 flex-wrap items-center gap-x-1">
          <ContextCopyAction label={`Copy ${p.surfaceId}`} shortcut={CONTEXT_KEYS.copyId} keyInLabel onCopy={copy(p.surfaceId)}><Mnemonic text={p.surfaceId} k={CONTEXT_KEYS.copyId} />{COPY_ICON}</ContextCopyAction>
          {p.workspaceMove}
        </div>
        <div data-context-header-actions className="ml-auto flex shrink-0 items-center gap-0.5 self-start">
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
        <div data-context-display className={ROW}>
          <BrowserIcon size={14} className={MARK} />
          <PortLaunchActions url={p.url} offered={p.offered} iframeRefusal={p.iframeRefusal} current={p.current} onPort={mode => attempt(async () => { await p.onDisplay(mode); close(); })}
            onPush={url => attempt(async () => { await pushUrlToPhone(url, p.title); close(); })} />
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

/** The presets offered by name, each keyed in `BROWSER_CONTEXT_KEYS`; any other size is in the list after them. */
const NAMED_SIZES = ['desktop', 'phone'] as const;
const dimensions = ({ width, height }: FixedBrowserViewport) => `${width} × ${height}`;

function SizeRow({ size, attempt }: { size: BrowserContextSize; attempt(action: () => void | Promise<void>): Promise<boolean> }) {
  const K = BROWSER_CONTEXT_KEYS;
  const named = NAMED_SIZES.filter(name => name in size.presets);
  const isNamed = (name: string) => (named as readonly string[]).includes(name);
  // The size shown now when no button names it: another preset, or a custom one.
  const other = size.resize ? null : size.preset && !isNamed(size.preset) ? size.preset : size.custom ? dimensions(size.custom) : null;
  const choose = (name: string) => void attempt(() => size.onPreset(name));
  const [choosing, setChoosing] = useState(false);
  return <div data-context-size className={ROW}>
    <ArrowsOutSimpleIcon size={14} className={MARK} />
    {named.map(name => <ContextAction key={name} label={`${name} ${dimensions(size.presets[name])}`} pressed={!size.resize && size.preset === name} shortcut={K[name]} keyInLabel onClick={() => choose(name)}><Mnemonic text={name} k={K[name]} /></ContextAction>)}
    <ContextAction label="Resize with pane" pressed={size.resize} shortcut={K.resize} keyInLabel onClick={() => void attempt(size.onResize)}><span><Mnemonic text="resize" k={K.resize} /><span className={WIDE_HINT_CLASS}> with pane</span></span></ContextAction>
    <ContextAction label="Other sizes" shortcut={K.size} pressed={!!other} onClick={() => setChoosing(true)}>{other ?? 'more'}…</ContextAction>
    {choosing && <ContextChoices label="Other sizes" onClose={() => setChoosing(false)} choices={[
      ...Object.entries(size.presets).filter(([name]) => !isNamed(name)).map(([name, viewport]) => ({ text: `${name} ${dimensions(viewport)}`, current: !size.resize && size.preset === name, onChoose: () => choose(name) })),
      { text: 'custom…', onChoose: size.onCustom },
    ]} />}
  </div>;
}
