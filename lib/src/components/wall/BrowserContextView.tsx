import { useState, type ReactNode } from 'react';
import { ArrowClockwiseIcon, ArrowLeftIcon, ArrowRightIcon, CheckIcon, CopyIcon, EyeIcon, LinkIcon, PlugIcon, SmileyXEyesIcon, TerminalIcon, TextTIcon } from '@phosphor-icons/react';
import type { BrowserAutomationProvider } from 'dor-lib-common/browser-providers';
import { OnOffSwitch } from '../design';
import { messageOf } from '../../lib/errors';
import { BROWSER_CONTEXT_KEYS, CONTEXT_KEYS, contextKey, Mnemonic } from './context-keys';
import { AgentRobotIcon } from './BrowserDisplayIcon';
import type { RenderMode } from './agent-browser-screen';
import { ContextAction, ContextCopyAction, ContextDiagnostic, ContextShell, PortLaunchActions, type PortMode, type TerminalContextViewProps } from './TerminalContextView';

type Action = () => void | Promise<void>;

/** The terminal serving the page's loopback port: the one Session that owns it, or the port alone. */
export type BrowserOrigin = { label: string; port: number; onFocus(): void } | { port: number } | null;

/** A screencast's viewport: Resize with pane, or a Fixed size named by a preset. */
export interface BrowserContextSize {
  resize: boolean;
  /** The preset the Fixed size matches; '' for any other size. */
  preset: string;
  presets: Record<string, { width: number; height: number }>;
  /** The Fixed size when no preset matches it. */
  custom?: { width: number; height: number };
  disabled?: string;
  onResize(on: boolean): void | Promise<void>;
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
  served: BrowserOrigin;
  /** Where the page shows now, and the renderers this Surface takes. */
  display: { current: RenderMode; providers: readonly BrowserAutomationProvider[]; canIframe: boolean; canWebview: boolean };
  size?: BrowserContextSize;
  /** The `dor` command that drives this browser, or the undriven renderer it shows in. */
  agent: { command: string } | { renderer: 'iframe' | 'webview' };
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
const COPY_ICON = <CopyIcon size={12} />;
const COPY_CHECK = <CheckIcon size={12} weight="bold" />;

/**
 * A browser Surface's context (`docs/specs/dor-browser.md` → Browser Context):
 * properties only, since a browser has no terminal of its own.
 */
export function BrowserContextView(p: BrowserContextViewProps) {
  const [error, setError] = useState('');
  const attempt = async (action: Action) => {
    setError('');
    try { await action(); return true; }
    catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(messageOf(e));
      return false;
    }
  };
  const copy = (text: string) => () => attempt(() => p.onCopy(text));
  const K = BROWSER_CONTEXT_KEYS;
  return <ContextShell label="Browser context" kind="browser" mode="properties" closing={p.closing} origin={p.origin} placement={p.placement}
    keysLive={!!p.shortcuts && !p.closing} onClose={p.onClose}>
    {({ reach, close, frameActions }) => <div data-context-properties className="@container min-h-0 overflow-auto pb-1"
      style={{ paddingLeft: 8 + reach('left'), paddingRight: 4 + reach('right'), paddingTop: reach('top'), paddingBottom: 4 + reach('bottom') }}>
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
          <span className="shrink-0" title="TODO"><Mnemonic text="TODO" k={CONTEXT_KEYS.todo} /></span>
          <span className="contents" {...contextKey(CONTEXT_KEYS.todo)}><OnOffSwitch on={p.todo} onEnable={p.onTodo} onDisable={p.onTodo} label="TODO" /></span>
        </div>
        <div data-context-url className={ROW}>
          <LinkIcon size={14} className={MARK} />
          <span className="min-w-0 truncate" title={p.url}>{p.url}</span>
          <ContextCopyAction label="Copy URL" shortcut={K.copyUrl} confirmation={COPY_CHECK} onCopy={copy(p.url)}>{COPY_ICON}</ContextCopyAction>
        </div>
        <OriginRow served={p.served} onFocus={() => { close(); if (p.served && 'onFocus' in p.served) p.served.onFocus(); }} />
        <div data-context-display className={ROW}>
          <EyeIcon size={14} className={MARK} />
          <PortLaunchActions {...p.display} onPort={mode => attempt(async () => { await p.onDisplay(mode); close(); })} />
        </div>
        {p.size && <SizeRow size={p.size} attempt={attempt} />}
        <div data-context-agent className={ROW}>
          {'command' in p.agent ? <>
            <AgentRobotIcon size={14} className={MARK} />
            <code className="min-w-0 truncate" title={`Agents can drive this browser: ${p.agent.command}`}>{p.agent.command}</code>
            <ContextCopyAction label="Copy the command that drives this browser" shortcut={K.agent} keyInLabel onCopy={copy(p.agent.command)}>{COPY_ICON}<Mnemonic text="agent" k={K.agent} /></ContextCopyAction>
          </> : <>
            <SmileyXEyesIcon size={14} className={MARK} />
            <span className="truncate text-muted" title="Show it in agent-browser or Playwright to hand it to an agent">agents can’t drive {p.agent.renderer === 'webview' ? 'a webview' : 'an iframe'}</span>
          </>}
        </div>
      </div>
      {error && <ContextDiagnostic className="mt-1 break-words border-l-4 border-error bg-error/10 px-3 py-2">{error}</ContextDiagnostic>}
    </div>}
  </ContextShell>;
}

function OriginRow({ served, onFocus }: { served: BrowserOrigin; onFocus(): void }) {
  return <div data-context-origin className={ROW}>
    <PlugIcon size={14} className={MARK} />
    {served === null ? <span className="truncate text-muted">not served by a terminal here</span>
      : !('onFocus' in served) ? <span className="truncate text-muted">no single terminal serves :{served.port}</span>
      : <>
        <span className="min-w-0 truncate" title={`${served.label} :${served.port}`}>{served.label} <span className="text-muted">:{served.port}</span></span>
        <ContextAction label="Focus the origin terminal" shortcut={BROWSER_CONTEXT_KEYS.origin} keyInLabel onClick={onFocus}><TerminalIcon size={15} /><Mnemonic text="origin terminal" k={BROWSER_CONTEXT_KEYS.origin} /></ContextAction>
      </>}
  </div>;
}

const CUSTOM = 'custom';

function SizeRow({ size, attempt }: { size: BrowserContextSize; attempt(action: Action): Promise<boolean> }) {
  const K = BROWSER_CONTEXT_KEYS;
  const value = size.preset || CUSTOM;
  return <div data-context-size className={ROW} title={size.disabled}>
    <span className="w-3.5 shrink-0" />
    <span className="shrink-0"><Mnemonic text="resize with pane" k={K.resize} /></span>
    <span className="contents" {...contextKey(K.resize)}><OnOffSwitch on={size.resize} onEnable={() => void attempt(() => size.onResize(true))} onDisable={() => void attempt(() => size.onResize(false))} label="Resize with pane" /></span>
    {!size.resize && <select aria-label="Fixed size" {...contextKey(K.size)} value={value} disabled={!!size.disabled}
      onChange={event => { if (event.target.value === CUSTOM) size.onCustom(); else void attempt(() => size.onPreset(event.target.value)); }}
      className="h-6 min-w-0 flex-1 rounded border border-input-border bg-input-bg px-1 text-foreground">
      {Object.entries(size.presets).map(([name, { width, height }]) => <option key={name} value={name}>{name} {width} × {height}</option>)}
      <option value={CUSTOM}>{size.custom && !size.preset ? `${size.custom.width} × ${size.custom.height}` : 'custom…'}</option>
    </select>}
  </div>;
}
