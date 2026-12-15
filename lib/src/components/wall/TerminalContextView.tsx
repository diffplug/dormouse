import { createContext, Fragment, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type DependencyList, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ArrowCounterClockwiseIcon, ArrowLeftIcon, ArrowLineUpIcon, ArrowsOutSimpleIcon, ArrowSquareOutIcon, BellIcon, BrowserIcon, CheckIcon, CircleNotchIcon, CopyIcon, DeviceMobileIcon, FileIcon, FolderSimpleIcon, InfoIcon, LinkBreakIcon, ListIcon, PlugIcon, PushPinIcon, TerminalIcon, WarningIcon, WrenchIcon, XIcon } from '@phosphor-icons/react';
import { digitKey, ELEVATED_PANE_SHADOW, OnOffSwitch, POPUP_SURFACE_CLASS, PRESS_SHRINK_CLASS, SUBTLE_ACTION_COLOR_CLASS, SUBTLE_ACTION_INTERACTION_CLASS, SUBTLE_ACTION_REST_COLOR_CLASS, TERMINAL_CONTEXT_SURFACE_CLASS, TERMINAL_CONTEXT_EXIT_MS, TERMINAL_CONTEXT_TEETH_PX, TERMINAL_SELECTION_BORDER_RADIUS } from '../design';
import { pressKeyed, stepFocus } from '../focus-step';
import { activateContextKey, BROWSER_CONTEXT_KEYS, CONTEXT_KEYS, ContextKeysContext, contextKey, contextKeyModifiersOk, KeyHint, Mnemonic } from './context-keys';
import { isEditableTarget } from '../../lib/dom';
import { useOccludePaneWebviews } from '../../lib/pane-webview-occlusion';
import { BROWSER_PROVIDER_IDS, parseRenderMode, renderModeFor, type BrowserAutomationProvider } from 'dor-lib-common/browser-providers';
import { BROWSER_DISPLAY_LABEL, BrowserDisplayIcon } from './BrowserDisplayIcon';
import { BROWSER_PROVIDER_GUI } from './browser-automation';
import { preferredBrowserProvider, rememberBrowserProvider } from './BrowserProviderSwitch';
import type { FixedBrowserViewport } from 'dor-lib-common/browser-viewports';
import type { PortUrlEntry } from './port-url';
import { browserDisplayMode, type RenderMode } from './agent-browser-screen';
import { usePhoneUrls } from './push-to-phone';
import type { PhoneUrl } from '../../host/remote/service-protocol';
import { pushUrlToPhone } from '../../remote/burrow/burrow-status-store';
import { WindowFocusedContext, WorkspaceActiveContext, WorkspaceShownContext, type ContextMode } from './wall-context';
import { markKeyConsumed } from './use-wall-keyboard';
import { motionIsInstant } from '../../lib/ui-geometry';
import { oppositeEdge } from '../../lib/lath/model';
import type { ContextPlacement, ContextSide } from './terminal-context-placement';
import { messageOf } from '../../lib/errors';
import { anchoredTarget } from '../../lib/dom';
import type { ActivityNotification } from '../../lib/alert-manager';
import { programApp, type ProgramRecord } from '../../lib/program-status';
import { notificationHeading, ProgramStatusSlot } from '../ProgramStatusSlot';

export type PortMode = 'system' | RenderMode;
export type ContextScan = { status: 'scanning' | 'failed' } | { status: 'loaded'; entries: PortUrlEntry[] };
/** Every action may fail asynchronously; the view reports the failure. */
type Action = () => void | Promise<void>;

/** A launch target or (`push`) a page to push to a phone; `label` names an unavailable one's reason. */
type PortAction = { mode?: PortMode; push?: string; text: string; label: string; disabled: boolean; icon: ReactNode };

/** A launch target's glyph: a renderer's display identity as its Door shows it (a screencast as it
 *  first opens, resizing with its pane), the system browser leaving the app. */
const portIcon = (mode: PortMode) => mode === 'system'
  ? <ArrowSquareOutIcon size={14} />
  : <BrowserDisplayIcon mode={browserDisplayMode({ renderMode: mode, syncEngaged: true })} size={14} />;

/** Every launch target, `providers`' in order, named as the Display modal names them, so the
 *  terminal's port row and the browser context number a renderer alike; the system browser, which leaves the app, last. */
function portActions(providers: readonly BrowserAutomationProvider[], offered: readonly RenderMode[], iframeRefusal: string | null): PortAction[] {
  const targets: { mode: PortMode; text: string; unavailable: string | null }[] = [
    // Where the host has pane webviews, a web page opens in one by default.
    ...(offered.includes('webview') ? [{ mode: 'webview' as const, text: BROWSER_DISPLAY_LABEL.webview, unavailable: null }] : []),
    { mode: 'iframe', text: BROWSER_DISPLAY_LABEL.iframe, unavailable: iframeRefusal ?? (offered.includes('iframe') ? null : 'Iframe unavailable on this host') },
    ...providers.flatMap(provider => (['screencast', 'popout'] as const).map(presentation => {
      const mode = renderModeFor(provider, presentation);
      const { label } = BROWSER_PROVIDER_GUI[provider];
      return { mode, text: `${label} ${presentation}`, unavailable: offered.includes(mode) ? null : `${label} unavailable on this host` };
    })),
    { mode: 'system', text: 'system browser', unavailable: null },
  ];
  return targets.map(({ unavailable, ...target }) => ({ ...target, label: unavailable ?? `Open in ${target.text}`, disabled: !!unavailable, icon: portIcon(target.mode) }));
}

/** One push action per URL a phone can open the page at, each named by its network where there are several. */
function phoneActions(urls: readonly PhoneUrl[]): PortAction[] {
  return urls.map(({ url, network, refusal }) => ({
    push: url, text: urls.length > 1 && network ? `push to phone · ${network}` : 'push to phone',
    label: refusal ?? `Push ${url} to your phone`, disabled: !!refusal, icon: <DeviceMobileIcon size={14} />,
  }));
}

export interface TerminalContextViewProps {
  terminalRole?: 'aux' | 'tool';
  /** Properties shows the Surface's rows alone, sized to them; aux shows its terminal in the whole panel. */
  mode: ContextMode;
  /** `focusTerminal`: the switch means to type in the terminal. */
  onModeChange(mode: ContextMode, focusTerminal?: boolean): void;
  placement?: Pick<ContextPlacement, 'side' | 'available'> & { onChange(side: ContextSide): void };
  /** Exit in progress: the view is inert, and `onClose` is not called again. */
  closing?: boolean;
  /** Viewport coordinates the reveal grows from; absent, the middle of the edge facing the source. */
  origin?: { x: number; y: number };
  surfaceId: string; cwd: string; auxCwd?: string; mismatch?: boolean;
  workspaceMove?: ReactNode;
  navigation?: ReactNode;
  scan: ContextScan; todo: boolean;
  notification?: Pick<ActivityNotification, 'title' | 'body' | 'status'> | null;
  /** The source's `OSC 7501` records, and the name of a record that gives none. */
  records?: readonly ProgramRecord[];
  commandTitle?: string;
  /** What a Tool is running, absent at its prompt. */
  runningCommand?: string;
  /** The aux terminal's shell has ended. */
  exited?: boolean;
  warning?: string;
  /** The renderers a port's page can open in on this host. */
  offered: readonly RenderMode[];
  /** Present only while a Tool serves: where its page shows, the renders it declares, the swap, and a screencast's size. */
  display?: { url: string; current: RenderMode; offered: readonly RenderMode[]; onDisplay(mode: PortMode): void | Promise<void>; size?: BrowserContextSize; onBreak?(): void };
  /** What a Tool says it has open, in its order. */
  files?: readonly ContextFile[];
  onFile?(file: ContextFile, action: ContextFileAction): void | Promise<void>;
  explorerLabel: string; canExplore: boolean;
  children: ReactNode;
  onClose(): void; onCopyId: Action; onCopyPath: Action; onExplore: Action;
  onTodo(): void; onPort(entry: PortUrlEntry, mode: PortMode): void | Promise<void>;
  onReset: Action; onPromote: Action;
  /** Present only for a Tool: closes the context and opens the improve modal. */
  onImprove?(): void;
  /** Whether Reset asks first; under Labs it makes the old aux terminal a pending kill instead. Default true. */
  resetAsks?: boolean;
  /** Present only while the source is a preview slot: keep it open. */
  onKeepPreview?(): void;
  /** Open on the Reset confirmation. */
  initialReset?: boolean;
}

/** A file or folder a Tool says it has open; `display` is `path` as the context shows it.
 *  `shownHere`: this pane is already where the file opens. */
export interface ContextFile { label?: string; path: string; display: string; canReveal: boolean; shownHere?: boolean }
export type ContextFileAction = 'copy' | 'reveal' | 'open' | 'terminal';

/** A context action's box, shared with the rows' off-screen measurements and the dialogs' choices. */
const ACTION_BOX_CLASS = 'inline-flex h-6 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded px-1.5';

/** `shortcut`: the key that activates it while the context's keys are live (`context-keys.tsx`),
 *  labeled after its face unless `keyInLabel`, where a `Mnemonic` in `children` names it. */
export function ContextAction({ children, label, onClick, disabled = false, busy = false, muted = false, pressed, keepFocus = false, shortcut, keyInLabel = false }: { children: ReactNode; label: string; onClick?: () => void; disabled?: boolean; busy?: boolean; muted?: boolean; pressed?: boolean; keepFocus?: boolean; shortcut?: string; keyInLabel?: boolean }) {
  const windowFocused = useContext(WindowFocusedContext);
  // Native app launches can leave :hover stale until this window regains focus.
  const color = muted ? 'text-muted' : windowFocused ? SUBTLE_ACTION_COLOR_CLASS : SUBTLE_ACTION_REST_COLOR_CLASS;
  // `busy` must never reach native `disabled`: the browser blurs a button the moment it is disabled,
  // and this context's Escape and Tab handling both live on the <section> and need a focused descendant.
  return <button type="button" title={label} aria-label={label} aria-busy={busy || undefined} {...contextKey(shortcut)} aria-disabled={busy || undefined} disabled={disabled} onClick={busy ? undefined : onClick}
    aria-pressed={pressed} onPointerDown={keepFocus ? event => event.preventDefault() : undefined}
    className={`${ACTION_BOX_CLASS} ${PRESS_SHRINK_CLASS} disabled:opacity-40 aria-pressed:bg-current/10 ${windowFocused ? SUBTLE_ACTION_INTERACTION_CLASS : ''} ${color}`}>{children}{!keyInLabel && <KeyHint k={shortcut} />}</button>;
}

/** Visible action text is lowercase, since `iframe` and `agent-browser` cannot be
 *  capitalized; tooltips, accessible names, and proper nouns such as Finder keep
 *  their case. */
const actionText = (label: string) => label.charAt(0).toLowerCase() + label.slice(1);

const COPIED = <><CheckIcon size={14} weight="bold" />copied</>;

/** `confirmation` replaces the face on a successful copy; an unlabeled button confirms with the check alone. */
export function ContextCopyAction({ children, label, onCopy, confirmation = COPIED, shortcut, keyInLabel }: { children: ReactNode; label: string; onCopy: () => Promise<boolean>; confirmation?: ReactNode; shortcut?: string; keyInLabel?: boolean }) {
  const [confirmed, copy] = useConfirmation(onCopy);
  return <ContextAction label={label} shortcut={shortcut} keyInLabel={keyInLabel} onClick={copy}>
    <ActionFace status={confirmed ? confirmation : null}>{children}</ActionFace>
  </ContextAction>;
}

/** Runs `action` and holds `confirmed` for a moment after each success; a repeat restarts the moment. */
export function useConfirmation(action: () => boolean | Promise<boolean>): [confirmed: boolean, run: () => void] {
  const [confirmed, setConfirmed] = useState(0);
  useEffect(() => {
    if (!confirmed) return;
    const timer = setTimeout(() => setConfirmed(0), 1400);
    return () => clearTimeout(timer);
  }, [confirmed]);
  return [confirmed > 0, () => {
    setConfirmed(0);
    void Promise.resolve(action()).then(success => { if (success) setConfirmed(value => value + 1); });
  }];
}

/** `children`, covered by `status` while it is set without giving up their width. */
export function ActionFace({ status, children }: { status: ReactNode; children: ReactNode }) {
  return <span className="grid">
    <span className={`col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5 ${status ? 'invisible' : ''}`}>{children}</span>
    <span role="status" className="col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5">{status}</span>
  </span>;
}

const SPINNER = <CircleNotchIcon size={15} className="animate-spin motion-reduce:animate-none" />;
const OPENING = <>{SPINNER}opening…</>;

/** Drag-selectable diagnostic text. A press focuses it, so Cmd/Ctrl+C reaches
 *  `handleContextCopy` rather than the aux terminal. */
export function ContextDiagnostic({ className, children }: { className: string; children: ReactNode }) {
  return <div role="alert" data-context-diagnostic tabIndex={-1} onPointerDown={event => event.currentTarget.focus({ preventScroll: true })}
    className={`select-text cursor-text outline-none ${className}`}>{children}</div>;
}

/** `compact`: the button shows only its icon, so opening shows only the spinner. */
function ContextOpenAction({ children, label, disabled, compact = false, onOpen, shortcut, keyInLabel }: { children: ReactNode; label: string; disabled: boolean; compact?: boolean; onOpen: () => Promise<boolean>; shortcut?: string; keyInLabel?: boolean }) {
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState(false);
  const opening = pending || feedback;
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(false), 750);
    return () => clearTimeout(timer);
  }, [feedback]);
  return <ContextAction label={label} disabled={disabled} busy={opening} shortcut={shortcut} keyInLabel={keyInLabel} onClick={() => {
    setPending(true);
    setFeedback(true);
    void onOpen().then(success => { setPending(false); if (!success) setFeedback(false); });
  }}>
    <ActionFace status={opening ? compact ? SPINNER : OPENING : null}>{children}</ActionFace>
  </ContextAction>;
}

const MEASURER_CLASS = 'pointer-events-none invisible absolute inset-x-0 top-0 flex h-0 overflow-hidden';

/** Runs `fit` with `row`'s width, its column gap, and the widths of `measurer`'s
 *  children: now, on `deps`, and whenever either resizes, or any element in
 *  `alsoObserve` whose width `fit` reads. A hidden row reports nothing. */
function useRowFit(row: RefObject<HTMLElement | null>, measurer: RefObject<HTMLElement | null>, fit: (width: number, gap: number, widths: number[]) => void, deps: DependencyList, alsoObserve: readonly RefObject<HTMLElement | null>[] = []) {
  useLayoutEffect(() => {
    const element = row.current;
    const hidden = measurer.current;
    if (!element || !hidden) return;
    const measure = () => {
      const width = element.clientWidth;
      if (width) fit(width, parseFloat(getComputedStyle(element).columnGap) || 0, Array.from(hidden.children, child => (child as HTMLElement).offsetWidth));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of hidden.children) observer.observe(child);
    for (const extra of alsoObserve) if (extra.current) observer.observe(extra.current);
    return () => observer.disconnect();
  }, deps);
}

export const COPY_ICON = <CopyIcon size={12} />;
export const COPY_CHECK = <CheckIcon size={12} weight="bold" />;
const EXPLORE_ICON = <ArrowSquareOutIcon size={15} />;
const IMPROVE_ICON = <WrenchIcon size={15} />;
const IMPROVE_TEXT = 'improve tool';
/** Muted marks leading the directory and port rows in place of a label column. */
const FOLDER_ICON = <FolderSimpleIcon size={14} className="shrink-0 text-muted" />;
const FILE_ICON = <FileIcon size={14} className="shrink-0 text-muted" />;
const PORT_ICON = <PlugIcon size={14} className="shrink-0 text-muted" />;
const BELL_ICON = <BellIcon size={14} className="shrink-0 text-muted" />;
const DISPLAY_ICON = <BrowserIcon size={14} className="shrink-0 text-muted" />;
const portText = (entry: PortUrlEntry) => `${entry.host}:${entry.port}${entry.processName ? ` · ${entry.processName}` : ''}`;

/** The copyable Surface id, the workspace move, a Tool's improve action, then `actions`. */
function HeaderRow({ surfaceId, onCopyId, onImprove, actions, workspaceMove }: {
  surfaceId: string; actions: ReactNode; workspaceMove?: ReactNode;
  onCopyId(): Promise<boolean>; onImprove?(): void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const measures = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  // How many labels have dropped, in this order: the improve action's, which keeps its key (unmeasured
  // without one, so step 1 never fits where 0 did not), then the id's, which keeps its icon, with the
  // improve action's key; the workspace move wraps.
  const [compact, setCompact] = useState<0 | 1 | 2>(0);
  const improve = !!onImprove;
  useRowFit(row, measures, (width, gap, [idBox, improveFull = 0, improveIcon = 0]) => {
    const room = width - (actionsRef.current?.offsetWidth ?? 0) - idBox - (improve ? 2 : 1) * gap;
    setCompact(improveFull <= room ? 0 : improveIcon <= room ? 1 : 2);
  }, [surfaceId, improve], [actionsRef]);
  return <div ref={row} data-context-title className="relative flex min-h-7 min-w-0 items-center gap-1">
    <div ref={measures} aria-hidden="true" inert className={MEASURER_CLASS}>
      <span className={ACTION_BOX_CLASS}><Mnemonic text={surfaceId} k={CONTEXT_KEYS.copyId} />{COPY_ICON}</span>
      {improve && <><span className={ACTION_BOX_CLASS}>{IMPROVE_ICON}<Mnemonic text={IMPROVE_TEXT} k={CONTEXT_KEYS.improve} /></span><span className={ACTION_BOX_CLASS}>{IMPROVE_ICON}<KeyHint k={CONTEXT_KEYS.improve} /></span></>}
    </div>
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1">
      <ContextCopyAction label={`Copy ${surfaceId}`} shortcut={CONTEXT_KEYS.copyId} keyInLabel={compact < 2} confirmation={compact === 2 ? COPY_CHECK : undefined} onCopy={onCopyId}>{compact < 2 && <Mnemonic text={surfaceId} k={CONTEXT_KEYS.copyId} />}{COPY_ICON}</ContextCopyAction>
      {workspaceMove}
      {onImprove && <ContextAction label="Improve this Tool" shortcut={CONTEXT_KEYS.improve} keyInLabel onClick={onImprove}>{IMPROVE_ICON}{compact === 0 ? <Mnemonic text={IMPROVE_TEXT} k={CONTEXT_KEYS.improve} /> : compact === 1 && <KeyHint k={CONTEXT_KEYS.improve} />}</ContextAction>}
    </div>
    <div ref={actionsRef} data-context-header-actions className="flex shrink-0 items-center gap-0.5 self-start">{actions}</div>
  </div>;
}

/** The directory, its unlabeled copy, and the explorer action on one line. */
function DirRow({ cwd, explorerLabel, canExplore, onExplore, onCopyPath }: {
  cwd: string; explorerLabel: string; canExplore: boolean;
  onExplore(): Promise<boolean>; onCopyPath(): Promise<boolean>;
}) {
  const row = useRef<HTMLDivElement>(null);
  const measures = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const text = actionText(explorerLabel);
  // The explorer drops its label before the directory truncates.
  useRowFit(row, measures, (width, gap, [lead, path, copy, explorer]) => setCompact(lead + path + copy + explorer + 3 * gap > width), [cwd, text]);
  return <div ref={row} data-context-dir className="relative flex h-6 min-w-0 items-center gap-1">
    <div ref={measures} aria-hidden="true" inert className={MEASURER_CLASS}>
      <span className="inline-flex">{FOLDER_ICON}</span>
      <span className="whitespace-nowrap">{cwd}</span>
      <span className={ACTION_BOX_CLASS}>{COPY_ICON}<KeyHint k={CONTEXT_KEYS.copyPath} /></span>
      <span className={ACTION_BOX_CLASS}>{EXPLORE_ICON}<Mnemonic text={text} k={CONTEXT_KEYS.explore} /></span>
    </div>
    {FOLDER_ICON}
    {/* Right-to-left so truncation drops the start; the isolate keeps the path's own order. */}
    <span className="min-w-0 truncate [direction:rtl]" title={cwd}><bdi>{cwd}</bdi></span>
    <ContextCopyAction label="Copy absolute path" shortcut={CONTEXT_KEYS.copyPath} confirmation={COPY_CHECK} onCopy={onCopyPath}>{COPY_ICON}</ContextCopyAction>
    <ContextOpenAction label={canExplore ? explorerLabel : 'Directory unavailable on this host'} disabled={!canExplore} compact={compact} shortcut={CONTEXT_KEYS.explore} keyInLabel={!compact} onOpen={onExplore}>{EXPLORE_ICON}{!compact && <Mnemonic text={text} k={CONTEXT_KEYS.explore} />}</ContextOpenAction>
  </div>;
}

/** A switch beside its `text`, which names the key the switch answers. */
export function KeyedSwitch({ text, shortcut, on, onToggle, label }: { text: string; shortcut: string; on: boolean; onToggle(): void; label: string }) {
  return <>
    <span className="min-w-0 max-w-[18ch] truncate" title={label}><Mnemonic text={text} k={shortcut} /></span>
    {/* `contents`, so the switch keeps its own grid cell. */}
    <span className="contents" {...contextKey(shortcut)}><OnOffSwitch on={on} onEnable={onToggle} onDisable={onToggle} label={label} /></span>
  </>;
}

/** Where a page can show, shared by a terminal's port row and the display rows of a browser and a serving Tool:
 *  one action that lists every launch target, of every offered provider, and each phone the page can be pushed to.
 *  With `current`, the renderer showing the page names itself and the action switches it. */
export function PortLaunchActions({ url, offered, iframeRefusal = null, current, onPort, onPush, onBreak }: {
  /** The page; a phone it can be pushed to is offered once the Burrow service answers. */
  url: string;
  /** The renderers the page can show in; the system browser is always offered. */
  offered: readonly RenderMode[];
  /** Why the iframe cannot show this page, where it cannot. */
  iframeRefusal?: string | null;
  /** The renderer showing the page now, its provider listed first. */
  current?: RenderMode;
  onPort(mode: PortMode): Promise<boolean>;
  /** Absent for a Tool's page, which lists only `offered`: the renders it declares (`docs/specs/dor-tool.md` → The tool capability set). */
  onPush?(url: string): Promise<boolean>;
  /** A serving Tool's Break, which ends the list. */
  onBreak?(): void;
}) {
  const providers = BROWSER_PROVIDER_IDS.filter(provider => offered.includes(renderModeFor(provider, 'screencast')));
  const showing = current && parseRenderMode(current).provider;
  const first = showing && providers.includes(showing) ? showing : preferredBrowserProvider(providers);
  const phone = usePhoneUrls(onPush ? url : null);
  const [pending, setPending] = useState(false);
  const launch = async (action: () => Promise<boolean>) => {
    setPending(true);
    try { await action(); } finally { setPending(false); }
  };
  const choices: ContextChoice[] = [...portActions([first, ...providers.filter(provider => provider !== first)], offered, iframeRefusal), ...phone ? phoneActions(phone) : []]
    .filter(({ mode }) => onPush || offered.includes(mode as RenderMode))
    .map(({ mode, push, ...action }) => ({ ...action, current: !!mode && mode === current, onChoose: () => void launch(() => {
      if (push !== undefined) return onPush!(push);
      const { provider } = parseRenderMode(mode!);
      if (provider) rememberBrowserProvider(provider);
      return onPort(mode!);
    }) }));
  if (onBreak) choices.push({ text: 'break tool apart', label: 'Break this Tool apart', key: CONTEXT_KEYS.break, icon: <LinkBreakIcon size={14} />, onChoose: onBreak });
  const text = current ? 'switch…' : 'open in…';
  return <>
    {current && <span className="min-w-0 truncate">{choices.find(choice => choice.current)?.text}</span>}
    <ContextChoices label={current ? 'Switch where this page shows' : 'Open in…'} heading={current ? undefined : `Open ${url.replace(/^https?:\/\//, '').replace(/\/$/, '')} in`}
      busy={pending} shortcut={CONTEXT_KEYS.openIn} keyInLabel choices={choices}>
      <ActionFace status={pending ? OPENING : null}><Mnemonic text={text} k={CONTEXT_KEYS.openIn} /></ActionFace>
    </ContextChoices>
  </>;
}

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

/** The presets offered by name, each keyed in `BROWSER_CONTEXT_KEYS`; any other size is in the list after them. */
const NAMED_SIZES = ['desktop', 'phone'] as const;
const dimensions = ({ width, height }: FixedBrowserViewport) => `${width} × ${height}`;

export function SizeRow({ size, attempt }: { size: BrowserContextSize; attempt(action: () => void | Promise<void>): Promise<boolean> }) {
  const K = BROWSER_CONTEXT_KEYS;
  const named = NAMED_SIZES.filter(name => name in size.presets);
  const isNamed = (name: string) => (named as readonly string[]).includes(name);
  // The size shown now when no button names it: another preset, or a custom one.
  const other = size.resize ? null : size.preset && !isNamed(size.preset) ? size.preset : size.custom ? dimensions(size.custom) : null;
  const choose = (name: string) => void attempt(() => size.onPreset(name));
  return <div data-context-size className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-1">
    <ArrowsOutSimpleIcon size={14} className="shrink-0 text-muted" />
    {named.map(name => <ContextAction key={name} label={`${name} ${dimensions(size.presets[name])}`} pressed={!size.resize && size.preset === name} shortcut={K[name]} keyInLabel onClick={() => choose(name)}><Mnemonic text={name} k={K[name]} /></ContextAction>)}
    <ContextAction label="Resize with pane" pressed={size.resize} shortcut={K.resize} keyInLabel onClick={() => void attempt(size.onResize)}><span><Mnemonic text="resize" k={K.resize} /><span className={WIDE_HINT_CLASS}> with pane</span></span></ContextAction>
    <ContextChoices label="Other sizes" shortcut={K.size} pressed={!!other} choices={[
      ...Object.entries(size.presets).filter(([name]) => !isNamed(name)).map(([name, viewport]) => ({ text: `${name} ${dimensions(viewport)}`, current: !size.resize && size.preset === name, onChoose: () => choose(name) })),
      { text: 'custom…', onChoose: size.onCustom },
    ]}>{other ?? 'more'}…</ContextChoices>
  </div>;
}

/** One open file: its label, its path, and what can be done with it. Copy and reveal are one press;
 *  the numbered list has every action, so the row's digit reaches them all from the keyboard. */
function FileRow({ file, shortcut, explorerLabel, onFile }: { file: ContextFile; shortcut?: string; explorerLabel: string; onFile(action: ContextFileAction): Promise<boolean> }) {
  const [copied, copy] = useConfirmation(() => onFile('copy'));
  const name = file.label ? `${file.label}: ${file.display}` : file.display;
  // A folder's path ends with its separator, which belongs to its name.
  const folder = /[\\/]$/.test(file.display);
  const cut = file.display.slice(0, -1).search(/[^\\/]*$/);
  return <div role="listitem" data-context-file className="col-span-3 grid h-6 grid-cols-subgrid items-center">
    <span className="flex items-center gap-1">{folder ? FOLDER_ICON : FILE_ICON}{file.label && <span className="max-w-[12ch] truncate font-semibold" title={file.label}>{file.label}</span>}</span>
    {/* Right-to-left so truncation drops the start, never the name; the isolate keeps the path's own order. */}
    <span className="min-w-0 truncate [direction:rtl]" title={file.display}><bdi><span className="text-muted">{file.display.slice(0, cut)}</span>{file.display.slice(cut)}</bdi></span>
    <span className="flex items-center">
      <ContextAction label={`Copy path of ${name}`} onClick={copy}><ActionFace status={copied ? COPY_CHECK : null}>{COPY_ICON}</ActionFace></ContextAction>
      <ContextOpenAction label={file.canReveal ? `${explorerLabel}: ${name}` : 'Folder unavailable on this host'} disabled={!file.canReveal} compact onOpen={() => onFile('reveal')}>{EXPLORE_ICON}</ContextOpenAction>
      <ContextChoices label={`Actions for ${name}`} heading={name} shortcut={shortcut} choices={[
        { text: 'copy path', onChoose: copy },
        { text: actionText(explorerLabel), disabled: !file.canReveal, onChoose: () => void onFile('reveal') },
        ...file.shownHere ? [] : [{ text: 'open in another pane', onChoose: () => void onFile('open') }],
        { text: 'open a terminal there', onChoose: () => void onFile('terminal') },
      ]}><ListIcon size={15} /></ContextChoices>
    </span>
  </div>;
}

/** The files a Tool says it has open, their labels and paths in columns; nothing while there are none. */
function FileList({ files, explorerLabel, onFile }: { files: readonly ContextFile[]; explorerLabel: string; onFile(file: ContextFile, action: ContextFileAction): Promise<boolean> }) {
  if (files.length === 0) return null;
  return <div data-context-files className="mt-1 border-t border-border pl-1 pt-1">
    <div className="text-xs text-muted">files</div>
    <div role="list" aria-label="Files" className="grid grid-cols-[auto_minmax(0,max-content)_auto] items-center justify-start gap-x-1.5">
      {files.map((file, index) => <FileRow key={index} file={file} shortcut={digitKey(index)} explorerLabel={explorerLabel} onFile={action => onFile(file, action)} />)}
    </div>
  </div>;
}

/** Every program status record as name, state, message, and tag; nothing while there are none. */
function StatusList({ records, commandTitle }: { records: readonly ProgramRecord[]; commandTitle: string }) {
  if (records.length === 0) return null;
  return <div data-context-status role="list" aria-label="Status" className="mt-1 grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-x-2 border-t border-border pl-1 pt-1">
    {records.map(record => {
      const phase = record.state === 'working' || record.state === 'blocked' ? record.state : null;
      const tag = record.state === 'blocked' ? record.kind : record.state === 'working' && record.progress !== null ? `${record.progress}%` : null;
      return <div key={record.id} role="listitem" className="col-span-4 grid h-6 grid-cols-subgrid items-center">
        <span className="max-w-[24ch] truncate font-semibold">{record.title ?? programApp(records, record) ?? commandTitle}</span>
        <span className="flex w-6 justify-center"><ProgramStatusSlot phase={phase} kind={record.kind} /></span>
        <span className="truncate text-muted" title={record.msg ?? undefined}>{record.msg}</span>
        <span className="text-xs text-muted">{tag}</span>
      </div>;
    })}
  </div>;
}

/** The supplied Phosphor panel glyph, mirrored so its filled panel marks `side`. */
function PlacementIcon({ side }: { side: ContextSide }) {
  return <svg aria-hidden width="18" height="18" viewBox="0 0 256 256" fill="currentColor">
    <g transform={side === 'bottom' ? 'translate(0 256) scale(1 -1)' : side === 'left' ? 'translate(256 0) scale(-1 1)' : undefined}>
      <rect x="32" y="48" width="192" height="160" rx="8" fill="none" stroke="currentColor" strokeWidth="16" strokeLinecap="round" strokeLinejoin="round" />
      {side === 'left' || side === 'right'
        ? <rect x="120" y="72" width="80" height="112" rx="8" />
        : <rect x="56" y="72" width="144" height="64" rx="8" />}
    </g>
  </svg>;
}

/** The custom properties `.terminal-context-enter` / `-exit` read (`lib/src/wall.css`)
 *  that JS owns: the exit length the removal timer must match, and the corner radius. */
const SURFACE_STYLE = { '--context-exit-duration': `${TERMINAL_CONTEXT_EXIT_MS}ms`, '--context-radius': TERMINAL_SELECTION_BORDER_RADIUS } as CSSProperties;

/** A header action's text, dropped for its icon where the header is narrow. */
const WIDE_LABEL_CLASS = 'hidden @[34rem]:inline';
/** Text dropped where a narrow context needs the room. */
export const WIDE_HINT_CLASS = 'hidden @[28rem]:inline';

const SIDE_NAME: Record<ContextSide, 'Left' | 'Right' | 'Top' | 'Bottom'> = { left: 'Left', right: 'Right', top: 'Top', bottom: 'Bottom' };
/** Past `ELEVATED_PANE_SHADOW`'s reach, so the teeth's clip keeps the halo on the other three sides. */
const HALO_PX = 16;
const DEPTH = TERMINAL_CONTEXT_TEETH_PX;
/** The teeth's outline strip: `DEPTH` thick along `edge`. */
const stripStyle = (edge: ContextSide): CSSProperties => edge === 'left' || edge === 'right'
  ? { [edge]: 0, top: 0, width: DEPTH, height: '100%' } : { [edge]: 0, left: 0, width: '100%', height: DEPTH };

/** How many tooth-wide slots fit along an edge `length` long: always odd, so a tooth stands
 *  at each end. The geometry below depends on nothing else. */
export const teethSlots = (length: number) => 2 * Math.max(0, Math.round((length / (2 * DEPTH) - 1) / 2)) + 1;

/** 90° teeth cut corner to corner along `edge` in every other of `count` slots, the slots
 *  between left flat so each tooth reads on its own; tips on the panel's outer edge and
 *  valleys `TERMINAL_CONTEXT_TEETH_PX` inside it, relative to the box so a resize that keeps
 *  the count needs no recut. `clip` keeps the halo on the other three sides; `path` strokes
 *  the teeth, which the clip would cut in half, in a `DEPTH`-thick strip `viewBox` stretched
 *  along the edge. */
export function contextTeeth(edge: ContextSide, count: number): { clip: string; path: string; viewBox: string } {
  const vertical = edge === 'left' || edge === 'right';
  const near = edge === 'left' || edge === 'top';
  // Across: px in from the tips, or 'far' past the opposite side. Along: a fraction of the edge plus px.
  const across = (px: number | 'far') => px === 'far' ? (near ? `calc(100% + ${HALO_PX}px)` : `-${HALO_PX}px`) : near ? `${px}px` : `calc(100% - ${px}px)`;
  const along = (fraction: number, px = 0) => {
    const percent = `${+(fraction * 100).toFixed(4)}%`;
    return px ? `calc(${percent} ${px < 0 ? '-' : '+'} ${Math.abs(px)}px)` : percent;
  };
  const point = (a: string, b: string) => vertical ? `${a} ${b}` : `${b} ${a}`;
  const teeth: [number, number][] = [[DEPTH, 0]];
  for (let k = 0; k < count; k++) {
    if (k % 2 === 0) teeth.push([0, k + 0.5]);
    teeth.push([DEPTH, k + 1]);
  }
  const clip = [
    point(across(DEPTH), along(0, -HALO_PX)), point(across('far'), along(0, -HALO_PX)),
    point(across('far'), along(1, HALO_PX)), point(across(DEPTH), along(1, HALO_PX)),
    ...teeth.slice().reverse().map(([x, y]) => point(across(x), along(y / count))),
  ];
  // In the strip, x runs across from the tips and y along in teeth.
  const strip = teeth.map(([x, y]) => near ? [x, y] : [DEPTH - x, y]).map(([x, y]) => vertical ? `${x},${y}` : `${y},${x}`);
  return { clip: `polygon(${clip.join(', ')})`, path: `M${strip.join(' L')}`, viewBox: vertical ? `0 0 ${DEPTH} ${count}` : `0 0 ${count} ${DEPTH}` };
}

/** Recounts the teeth as the panel resizes; LathHost resizes it every animation frame,
 *  but the count, and so the geometry, changes only every tooth. */
function useTeethCount(panel: RefObject<HTMLElement | null>, edge: ContextSide | undefined) {
  const [count, setCount] = useState(0);
  useLayoutEffect(() => {
    const element = panel.current;
    if (!element || !edge) return;
    const recount = () => {
      const length = edge === 'left' || edge === 'right' ? element.offsetHeight : element.offsetWidth;
      if (length) setCount(teethSlots(length));
    };
    recount();
    const observer = new ResizeObserver(recount);
    observer.observe(element);
    return () => observer.disconnect();
  }, [panel, edge]);
  return count;
}

/** Freeze the reveal as it stands so an interrupted entrance contracts from what
 *  is visible instead of flashing to full size; CSS clamps the origin, so it is
 *  left alone. Reads before writes: one style recalc, not three. */
function snapshotExit(surface: HTMLElement, content: HTMLElement | null) {
  const { clipPath, opacity } = getComputedStyle(surface);
  const contentOpacity = content ? getComputedStyle(content).opacity : '1';
  surface.style.setProperty('--context-exit-clip', clipPath === 'none' ? 'var(--context-full-clip)' : clipPath);
  surface.style.setProperty('--context-exit-opacity', opacity);
  surface.style.setProperty('--context-exit-content-opacity', contentOpacity);
}

/** A context action's failure, shown until the next attempt; a launch the context abandoned is none. */
export function useContextAttempt() {
  const [error, setError] = useState('');
  const attempt = async (action: Action) => {
    setError('');
    try { await action(); return true; }
    catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(messageOf(e));
      return false;
    }
  };
  return { error, attempt };
}

/** One row of a context dialog's list; `label` names it, and is its tooltip, where `text` does not (an unavailable row's reason). */
export interface ContextChoice { text: string; label?: string; key?: string; group?: string; disabled?: boolean; busy?: boolean; current?: boolean; icon?: ReactNode; onChoose(): void }

/** In a list with icons, a row's key in a slot as wide as `[Esc]`, then its icon in one as wide as
 *  the widest display glyph (robot and presentation), right-aligned, so every label lines up. */
const CHOICE_KEY_SLOT = 'w-[5ch] shrink-0';
const CHOICE_ICON_SLOT = 'flex w-[30px] shrink-0 justify-end';

/** A choice row's box; the row Enter chooses is drawn as `data-active` however the dialog opened, a window without focus included. */
const CHOICE_ROW_CLASS = `${ACTION_BOX_CLASS} ${PRESS_SHRINK_CLASS} justify-start text-left disabled:opacity-40 ${SUBTLE_ACTION_COLOR_CLASS} ${SUBTLE_ACTION_INTERACTION_CLASS} data-active:text-link data-active:bg-current/10 data-active:outline data-active:outline-focus-ring`;

/** A dialog over a context's content; a press beside it closes it. It takes focus, onto its first
 *  enabled choice where it has one, and gives it back as it goes. Its `choices` follow `children`,
 *  the nth keyed n up to nine, enabled or not, unless it names its own key; a key chooses on its release (`pressKeyed`);
 *  a last `[Esc]` row names the way out (`escape`). It holds every unmodified key: Tab and the arrows
 *  move, Escape closes. */
function ContextDialog({ label, onClose, className, choices, escape = 'back', children }: {
  label: string; onClose(): void; className: string; choices: readonly ContextChoice[]; escape?: string; children?: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const workspaceActive = useContext(WorkspaceActiveContext);
  // The row focus starts on, then follows focus; the escape row is `choices.length`.
  const icons = choices.some(choice => choice.icon);
  const [active, setActive] = useState(() => { const first = choices.findIndex(choice => !choice.disabled); return first < 0 ? choices.length : first; });
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = root.current;
    // The escape row, where every choice is disabled: the list holds the keys while it shows.
    (element?.querySelector<HTMLElement>('[data-choice]:not(:disabled)') ?? element?.querySelector<HTMLElement>('button:not(:disabled)') ?? element)?.focus();
    return () => { if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return <div className="absolute inset-0 z-10 bg-app-bg/35" onClick={onClose}>
    <div ref={root} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} onClick={e => e.stopPropagation()}
      className={`${POPUP_SURFACE_CLASS} absolute inset-x-3 top-3 max-h-[calc(100%-1.5rem)] overflow-auto outline-none ${className}`}
      onKeyDown={event => {
        if (!workspaceActive || !contextKeyModifiersOk(event)) return;
        event.stopPropagation();
        markKeyConsumed(event.code);
        // A focused button answers Enter and Space itself, never their auto-repeat:
        // a held Enter that opened this list would otherwise press its first row.
        if (event.key === 'Enter' || event.key === ' ') { if (event.repeat) event.preventDefault(); return; }
        event.preventDefault();
        const steps = event.key === 'Tab' ? (event.shiftKey ? -1 : 1) : event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
        if (steps) stepFocus(Array.from(root.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? []), steps);
        else if (event.key === 'Escape') onClose();
        else pressKeyed(event.currentTarget, 'data-choice-key', event.key, event.code);
      }}>
      {children}
      {/* Numbered wherever the dialog shows, the terminal mode's included. */}
      <ContextKeysContext.Provider value>{choices.map((choice, index) => {
        const key = choice.key ?? digitKey(index);
        return <Fragment key={index}>
          {choice.group !== undefined && choice.group !== choices[index - 1]?.group && <div className="px-2 pt-1 text-xs text-muted">{choice.group}</div>}
          <button type="button" data-choice data-choice-key={key} disabled={choice.disabled} aria-label={choice.label ?? choice.text} title={choice.label}
            aria-current={choice.current || undefined} aria-busy={choice.busy || undefined} aria-disabled={choice.busy || undefined} onClick={choice.busy ? undefined : choice.onChoose}
            data-active={index === active || undefined} onFocus={() => setActive(index)} className={CHOICE_ROW_CLASS}>
            {icons && <><span className={CHOICE_KEY_SLOT}>{!choice.key && <KeyHint k={key} />}</span><span className={CHOICE_ICON_SLOT}>{choice.icon}</span></>}
            {choice.key ? <Mnemonic text={choice.text} k={choice.key} /> : <>{!icons && <KeyHint k={key} />}<span className="truncate">{choice.text}</span></>}
            {choice.current && <span className="flex shrink-0 items-center gap-1 text-muted"><CheckIcon size={12} weight="bold" />current</span>}
          </button>
        </Fragment>;
      })}
        <button type="button" data-choice-escape onClick={onClose} data-active={active === choices.length || undefined} onFocus={() => setActive(choices.length)} className={`${CHOICE_ROW_CLASS} text-muted`}>
          {icons ? <><span className={CHOICE_KEY_SLOT}><KeyHint k={CONTEXT_KEYS.close} /></span><span className={CHOICE_ICON_SLOT}>{escape === 'back' ? <ArrowLeftIcon size={14} /> : <XIcon size={14} />}</span></> : <KeyHint k={CONTEXT_KEYS.close} />}
          {escape}
        </button>
      </ContextKeysContext.Provider>
    </div>
  </div>;
}

/** Where a context's lists show: over its whole content, whichever control opened them. */
const ContextDialogHost = createContext<HTMLElement | null>(null);

/** An action that lists `choices` in a dialog over the context, titled `heading` (default `label`),
 *  which a choice or Escape closes; outside a context, in place. */
export function ContextChoices({ choices, heading, ...action }: Omit<ComponentProps<typeof ContextAction>, 'onClick'> & { choices: readonly ContextChoice[]; heading?: string }) {
  const host = useContext(ContextDialogHost);
  const [choosing, setChoosing] = useState(false);
  const close = () => setChoosing(false);
  const title = heading ?? action.label;
  const dialog = choosing && <ContextDialog label={title} onClose={close} className="flex flex-col p-1"
    choices={choices.map(choice => ({ ...choice, onChoose: () => { close(); choice.onChoose(); } }))}>
    <div className="shrink-0 truncate px-1.5 pb-1 pt-0.5 font-semibold">{title}</div>
  </ContextDialog>;
  return <>
    <ContextAction {...action} onClick={() => setChoosing(true)} />
    {dialog && (host ? createPortal(dialog, host) : dialog)}
  </>;
}

/** What a context's content draws with. */
export interface ContextShellApi {
  /** The edge cut into teeth toward the source, if any. */
  teeth?: ContextSide;
  /** The room the teeth take on `side`, which the content pads. */
  reach(side: ContextSide): number;
  /** The properties' padding, clear of the teeth. */
  propertiesStyle: CSSProperties;
  close(): void;
  /** Runs `action` with focus parked on the context, for Escape and Tab, as the control that ran it leaves. */
  holdingFocus(action: () => void): () => void;
  /** The placement choices and the close, which end a header row. */
  frameActions: ReactNode;
}

/** A context's frame, terminal or browser: its reveal and exit, outside-press dismissal,
 *  teeth toward its source, placement, and keys (`docs/specs/layout.md` → Header context menu). */
export function ContextShell({ kind, mode, closing = false, origin, placement, onClose, ownsKeys, children }: {
  kind: 'terminal' | 'browser'; mode: ContextMode; closing?: boolean; origin?: { x: number; y: number };
  placement?: TerminalContextViewProps['placement']; onClose(): void;
  /** Whether a key pressed on `target` belongs to a terminal inside the context. */
  ownsKeys?(target: HTMLElement): boolean;
  children(api: ContextShellApi): ReactNode;
}) {
  // A hidden Workspace keeps its context open, drawing nothing; an inactive one answers no key.
  const workspaceActive = useContext(WorkspaceActiveContext);
  useOccludePaneWebviews(useContext(WorkspaceShownContext));
  const motionClass = motionIsInstant() ? '' : closing ? 'terminal-context-exit' : 'terminal-context-enter';
  const surface = useRef<HTMLElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  // The edge facing the source is cut into teeth that reach over it (DESIGN.md → "Terminal Context Teeth").
  const teeth = placement && oppositeEdge(placement.side);
  // Offsets of the opening pointer inside the surface, or with none (a key opened it) the middle
  // of the teeth edge, so the reveal grows out of its source; the keyframes clamp them.
  useLayoutEffect(() => {
    const element = surface.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const across = (start: ContextSide, end: ContextSide, size: number) => teeth === end ? size : teeth === start || !teeth ? 0 : size / 2;
    element.style.setProperty('--context-origin-x', `${origin ? origin.x - rect.left : across('left', 'right', rect.width)}px`);
    element.style.setProperty('--context-origin-y', `${origin ? origin.y - rect.top : across('top', 'bottom', rect.height)}px`);
  }, [origin, teeth]);
  // A dialog shown on opening has already taken focus.
  useEffect(() => { if (!closing && !surface.current?.contains(document.activeElement)) surface.current?.focus({ preventScroll: true }); }, [closing]);
  const close = useCallback(() => { if (surface.current) snapshotExit(surface.current, content); onClose(); }, [onClose, content]);
  useEffect(() => {
    if (closing) return;
    // A portaled copy editor counts as where its anchor sits.
    const outside = (e: PointerEvent) => { if (!surface.current?.contains(anchoredTarget(e.target))) close(); };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [closing, close]);
  const count = useTeethCount(panel, teeth);
  const shape = teeth && count ? contextTeeth(teeth, count) : undefined;
  const reach = (side: ContextSide) => (side === teeth ? DEPTH : 0);
  const propertiesStyle = { paddingLeft: 8 + reach('left'), paddingRight: 4 + reach('right'), paddingTop: reach('top'), paddingBottom: 4 + reach('bottom') };
  const label = kind === 'browser' ? 'Browser context' : 'Terminal context';
  const properties = mode === 'properties';
  const holdingFocus = (action: () => void) => () => { surface.current?.focus({ preventScroll: true }); action(); };
  const frameActions = <>
    {placement && <div role="group" aria-label="Context placement" className="flex shrink-0 items-center gap-0.5">{placement.available.map(side =>
      <ContextAction key={side} label={`Place context at ${side}`} pressed={placement.side === side} keepFocus shortcut={CONTEXT_KEYS[side]} keyInLabel onClick={() => placement.onChange(side)}><PlacementIcon side={side} /></ContextAction>)}</div>}
    <ContextAction label={`Close ${label.toLowerCase()}`} onClick={close} muted><XIcon size={15} /></ContextAction>
  </>;
  return <section ref={surface} aria-label={label} data-terminal-context data-context-kind={kind} data-context-mode={mode} tabIndex={-1} inert={closing} aria-hidden={closing || undefined} style={SURFACE_STYLE} data-context-side={placement?.side} data-context-teeth={teeth}
    className={`${motionClass} ${closing ? 'pointer-events-none' : ''} ${properties ? 'relative flex min-h-0 flex-col' : 'absolute inset-0'} font-mono text-sm text-foreground outline-none`}
    onContextMenu={event => event.preventDefault()}
    onKeyDown={event => {
      if (!workspaceActive || ownsKeys?.(event.target as HTMLElement)) return;
      // A focused control answers Enter and Space itself, never their repeats or release,
      // wherever the press moves the focus: into a list it opens, or the terminal it closes to.
      if ((event.key === 'Enter' || event.key === ' ') && !isEditableTarget(event.target)) {
        if (event.repeat) event.preventDefault(); else markKeyConsumed(event.code);
        return;
      }
      // A field keeps its own keys; Escape still closes. A dialog holds its own.
      const answered = event.key === 'Escape' ? (close(), true)
        : properties && contextKeyModifiersOk(event) && !isEditableTarget(event.target) && !!surface.current && activateContextKey(surface.current, event.key, event.code);
      if (!answered) return;
      event.preventDefault();
      event.stopPropagation();
      markKeyConsumed(event.code);
    }}>
    <ContextKeysContext.Provider value={properties}>
    {/* Properties are only as tall as their rows, so a dialog over them makes room. */}
    <div ref={panel} className={`${TERMINAL_CONTEXT_SURFACE_CLASS} ${properties ? 'relative min-h-0 has-[[role=dialog]]:min-h-72' : 'absolute inset-0'} flex flex-col overflow-hidden`}
      style={{ boxShadow: ELEVATED_PANE_SHADOW, clipPath: shape?.clip, ...teeth && { [`border${SIDE_NAME[teeth]}Width`]: 0 } }}>
    <div ref={setContent} className="terminal-context-content flex min-h-0 flex-1 flex-col">
      <ContextDialogHost.Provider value={content}>{children({ teeth, reach, propertiesStyle, close, holdingFocus, frameActions })}</ContextDialogHost.Provider>
    </div>
    </div>
    </ContextKeysContext.Provider>
    {teeth && shape && <svg aria-hidden="true" viewBox={shape.viewBox} preserveAspectRatio="none"
      className="pointer-events-none absolute overflow-visible" style={stripStyle(teeth)}><path d={shape.path} vectorEffect="non-scaling-stroke" className="fill-none stroke-foreground/20" /></svg>}
  </section>;
}

export function TerminalContextView(p: TerminalContextViewProps) {
  const [resetting, setResetting] = useState(p.initialReset ?? false);
  const [port, setPort] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const { error, attempt } = useContextAttempt();
  const entries = p.scan.status === 'loaded' ? p.scan.entries : [];
  const selected = entries.find(entry => entry.port === port) ?? entries[0];
  /** A Reset or Promote: closes the confirmation on success and holds the buttons meanwhile. */
  const submit = async (action: Action) => { setBusy(true); if (await attempt(action)) setResetting(false); setBusy(false); };
  const resetAsks = p.resetAsks !== false;
  const requestReset = () => { if (resetAsks) setResetting(true); else void submit(p.onReset); };
  const isTool = p.terminalRole === 'tool';
  // A Tool's command is whatever its shell reported, line breaks included.
  const statusLabel = p.exited ? 'Aux exited' : p.runningCommand !== undefined ? `Running ${p.runningCommand.replace(/\s+/g, ' ')}…` : isTool ? 'At prompt' : null;
  const properties = p.mode === 'properties';
  const terminalName = isTool ? 'Tool' : 'Aux';
  const notification = p.notification && { heading: notificationHeading(p.notification), body: p.notification.body };
  return <ContextShell kind="terminal" mode={p.mode} closing={p.closing} origin={p.origin} placement={p.placement} onClose={p.onClose}
    ownsKeys={target => !!target.closest('[data-aux-terminal], [data-context-terminal]')}>
    {({ teeth, reach, propertiesStyle, close, holdingFocus, frameActions }) => {
      // Into the terminal is into its keyboard; back to properties parks focus on the context.
      const showAux = holdingFocus(() => p.onModeChange('aux', true));
      const showProperties = holdingFocus(() => p.onModeChange('properties'));
      // Shared by both modes' headers; the action leaves with the mark.
      const keepOpen = p.onKeepPreview && <ContextAction label="Keep open" shortcut={CONTEXT_KEYS.keepOpen} onClick={holdingFocus(p.onKeepPreview)}><PushPinIcon size={15} /><span className={WIDE_LABEL_CLASS}>Keep open</span></ContextAction>;
      return <>
      {properties ? <div data-context-properties className="@container min-h-0 overflow-auto pb-1" style={propertiesStyle}>
        <HeaderRow workspaceMove={p.workspaceMove} surfaceId={p.surfaceId} onCopyId={() => attempt(p.onCopyId)}
          onImprove={p.onImprove && (() => { close(); p.onImprove!(); })} actions={<>
          {keepOpen}
          {p.navigation}
          <ContextAction label={`Show ${terminalName.toLowerCase()} terminal`} shortcut={CONTEXT_KEYS.aux} onClick={showAux}><TerminalIcon size={15} /><span className={WIDE_LABEL_CLASS}>{terminalName.toLowerCase()} terminal</span></ContextAction>
          {frameActions}
        </>} />
        {/* A narrow panel moves the toggles under the rows, where they sit side by side. */}
        <div className="@container"><div className="grid grid-cols-[minmax(0,1fr)] items-start gap-x-2 pl-1 @[20rem]:grid-cols-[minmax(0,1fr)_auto]">
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
            <DirRow cwd={p.cwd} explorerLabel={p.explorerLabel} canExplore={p.canExplore} onExplore={() => attempt(p.onExplore)} onCopyPath={() => attempt(p.onCopyPath)} />
            {/* A Tool's page is its browser, swapped in place; it has no port row. */}
            {isTool ? p.display && <>
              <div data-context-display className="flex h-6 min-w-0 items-center gap-1">
                {DISPLAY_ICON}
                <PortLaunchActions url={p.display.url} offered={p.display.offered} current={p.display.current} onPort={mode => attempt(async () => { await p.display!.onDisplay(mode); close(); })} onBreak={p.display.onBreak && (() => { close(); p.display!.onBreak!(); })} />
              </div>
              {p.display.size && <SizeRow size={p.display.size} attempt={attempt} />}
            </> : <div data-context-ports className="flex min-h-6 min-w-0 items-center gap-1">
              {PORT_ICON}
              {p.scan.status === 'scanning' ? <span className="truncate text-muted">Scanning ports…</span> : p.scan.status === 'failed' ? <span className="truncate text-error">Port scan failed · Reopen to try again</span> : !selected ? <span className="truncate text-muted">No listening ports</span> : <>
                <span className="min-w-0 truncate" title={portText(selected)}>{/* A narrow row keeps the port, never ellipsized down to a letter. */}<span className={WIDE_HINT_CLASS}>{selected.host}</span>:{selected.port}<span className={`text-muted ${WIDE_HINT_CLASS}`}> {selected.processName}</span></span>
                {entries.length > 1 && <ContextChoices label="Choose a port" shortcut={CONTEXT_KEYS.port} keyInLabel
                  choices={entries.map(entry => ({ text: portText(entry), current: entry === selected, onChoose: () => setPort(entry.port) }))}><Mnemonic text={`${entries.length} ports`} k={CONTEXT_KEYS.port} /></ContextChoices>}
                <span className="ml-1 h-3 shrink-0 border-l border-border" />
                <PortLaunchActions url={selected.url} offered={p.offered} onPort={mode => attempt(() => p.onPort(selected, mode))}
                  onPush={url => attempt(async () => { await pushUrlToPhone(url); close(); })} />
              </>}
            </div>}
          </div>
          {/* Stacked beside the rows they belong to, so they cost no height. */}
          <div data-context-alerts className="flex flex-wrap items-center gap-x-2 @[20rem]:grid @[20rem]:gap-x-1 @[20rem]:grid-cols-[auto_auto] @[20rem]:justify-items-end">
            <KeyedSwitch text="TODO" shortcut={CONTEXT_KEYS.todo} on={p.todo} onToggle={p.onTodo} label="TODO" />
          </div>
        </div></div>
        {notification && <div data-context-notification className="flex h-6 min-w-0 items-center gap-1 pl-1" title={[notification.heading, notification.body].filter(Boolean).join('\n')}>
          {BELL_ICON}<span className="truncate">{notification.heading && <span className="font-semibold">{notification.heading}</span>}{notification.heading && notification.body && ' '}{notification.body && <span className="text-muted">{notification.body}</span>}</span>
        </div>}
        <FileList files={p.files ?? []} explorerLabel={p.explorerLabel} onFile={(file, action) => attempt(() => p.onFile?.(file, action))} />
        <StatusList records={p.records ?? []} commandTitle={p.commandTitle ?? ''} />
        {!resetting && error && <ContextDiagnostic className="mt-1 break-words border-l-4 border-error bg-error/10 px-3 py-2">{error}</ContextDiagnostic>}
      </div> : <>
        {/* The aux header: what the terminal is, what it can do, and the way back to properties. */}
        <div data-context-aux-bar aria-label={`${terminalName} terminal status`}
          className="@container box-content flex h-7 shrink-0 items-center gap-3 whitespace-nowrap shadow-[inset_0_-1px_0_var(--color-border)]"
          style={{ paddingLeft: 12 + reach('left'), paddingRight: 4 + reach('right'), paddingTop: reach('top') }}>
          {/* Named at every width, so a Tool's own terminal never passes for an aux terminal. */}
          <span className="flex shrink-0 items-center gap-2 font-semibold"><TerminalIcon size={15} /><span className="@[48rem]:hidden">{terminalName}</span><span className="hidden @[48rem]:inline">{terminalName} terminal</span></span>
          {statusLabel && <div className="flex min-w-0 items-center gap-2 text-muted">{p.runningCommand !== undefined ? <CircleNotchIcon size={13} className="shrink-0 animate-spin motion-reduce:animate-none" /> : <CheckIcon size={13} className="shrink-0" />}<span className="truncate" title={statusLabel}>{statusLabel}</span></div>}
          {!isTool && <div className="flex shrink-0 items-center gap-1">
            <ContextAction label="Reset aux terminal" onClick={requestReset}><ArrowCounterClockwiseIcon size={13} /><span className={WIDE_LABEL_CLASS}>{resetAsks ? 'Reset…' : 'Reset'}</span></ContextAction>
            <ContextAction label="Move this terminal into a new pane" busy={busy} onClick={() => void submit(p.onPromote)}><ArrowLineUpIcon size={15} /><span className={WIDE_LABEL_CLASS}>Promote</span></ContextAction>
          </div>}
          <div data-context-header-actions className="ml-auto flex shrink-0 items-center gap-0.5">
            {keepOpen}
            {p.navigation}
            <ContextAction label="Show properties" onClick={showProperties}><InfoIcon size={15} /><span className={WIDE_LABEL_CLASS}>properties</span></ContextAction>
            {frameActions}
          </div>
        </div>
        {/* The terminal ground, carried into the teeth beside and below it. */}
        <div data-context-ground className="flex min-h-0 flex-1 flex-col bg-terminal-bg"
          style={teeth && teeth !== 'top' ? { [`border${SIDE_NAME[teeth]}`]: `${DEPTH}px solid transparent` } : undefined}>
          {p.mismatch && <ContextDiagnostic className="mx-3 my-2 flex max-h-[40%] min-h-0 shrink items-start gap-2 overflow-auto border-l-4 border-error bg-error/10 px-3 py-2"><WarningIcon size={18} weight="fill" className="shrink-0 text-error" /><div className="min-w-0 break-words"><div className="font-semibold">Aux directory differs from parent</div><div className="mt-1 grid grid-cols-[4rem_minmax(0,1fr)] gap-x-2"><span className="text-muted">Aux</span><strong>{p.auxCwd}</strong><span className="text-muted">Parent</span><span>{p.cwd}</span></div></div></ContextDiagnostic>}
          {(p.warning || (!resetting && error)) && <ContextDiagnostic className="mx-3 my-2 max-h-[40%] min-h-0 shrink overflow-auto break-words border-l-4 border-error bg-error/10 px-3 py-2">{p.warning || error}</ContextDiagnostic>}
          <div className="min-h-16 flex-1 bg-terminal-bg text-terminal-fg">{p.children}</div>
        </div>
      </>}
    {resetting && <ContextDialog label="Reset aux terminal" onClose={() => setResetting(false)} className="flex flex-col p-4" escape="cancel"
      choices={[{ text: 'Keep aux terminal', onChoose: () => setResetting(false) }, { text: 'Discard and reset', busy, onChoose: () => void submit(p.onReset) }]}>
      <div className="mb-3 font-semibold">Reset aux terminal?</div>
      <p>Discard this aux terminal, including scrollback, unfinished input, and any running program? Unsaved edits will be lost.</p><p className="mb-3 mt-2 text-muted">A fresh aux terminal starts in the parent's current directory.</p>
      {error && <ContextDiagnostic className="mb-2 text-error">{error}</ContextDiagnostic>}
    </ContextDialog>}
      </>;
    }}
  </ContextShell>;
}
