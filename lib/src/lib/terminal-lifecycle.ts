import { forgetToolReports } from './tool-events';
import { clearToolReap, isToolReaped } from './tool-reap-store';
import { lapseRun } from './tool-run-hold';
import { clearPreviewTransition } from './preview-transition-store';
import { serializeTransferTerminal, type TerminalGrid } from './terminal-transfer';
import { Terminal, type IBufferRange } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SerializeAddon } from '@xterm/addon-serialize';
import { ImageAddon, type IImageAddonOptions } from '@xterm/addon-image';
import { UnicodeGraphemesAddon } from '@xterm/addon-unicode-graphemes';
import { TerminalWebglRenderer, webglEnabled } from './terminal-webgl';
import { shellCommandKind, type ShellCommandKind } from 'dor/commands/shell-quote';
import { keyedShell, toolLaunchLine } from './tool-launch-line';
import { getPlatform, IS_MAC, IS_WINDOWS, PLATFORM_STRING } from './platform';
import { isMacSelectAll } from './select-all';
import { isAppMenuChord } from '../components/wall/keyboard/chords';
import { parseOnArrival } from './parse-on-arrival';
import type { PtyDataHandler } from './platform/types';
import type { AuxIdentity } from './terminal-context-types';
import type { PersistedAlertState } from './session-types';
import { DIM, RESET } from './ansi';
import { cfg } from '../cfg';
import { getHostTerminalFont, getTerminalFontSetting, subscribeToTerminalFontSetting } from './terminal-font-settings';
import { fontStack } from './installed-fonts';
import { activateTerminalLink } from './terminal-link-activation';
import { attachMouseModeObserver } from './mouse-mode-observer';
import { attachKeyboardProtocolArbiter } from './keyboard-protocol-arbiter';
import { xtermVtExtensions } from './xterm-options';
import {
  bumpRenderTick,
  getMouseSelectionState,
  removeMouseSelectionState,
  setSelection as setMouseSelection,
} from './mouse-selection';
import { watchSelection, type SelectionWatch } from './selection-watch';
import { normalizeResumeCommand } from './resume-patterns';
import {
  markSessionTouched,
  pendingShellOpts,
  registry,
  type PendingShellOpts,
  type TerminalEntry,
  type TerminalOverlayDims,
} from './terminal-store';
import { clearTerminalActivity, notifyActivityListeners } from './session-activity-store';
import { clearSizeHold } from './size-hold-store';
import { attachTerminalMouseRouter } from './terminal-mouse-router';
import {
  inputIsReplayTerminalReport,
  inputIsSyntheticTerminalReport,
  REPLAY_MODE_RESET,
  stripMouseReportsFromInput,
  stripPassiveMouseReportsFromInput,
  writeReplay,
} from './terminal-report-filter';
import { getTerminalTheme, onRootStyleChange, paintTerminalHost, startThemeObserver } from './terminal-theme';
import {
  ensureTerminalPaneState,
  fillTerminalProcessCwd,
  applyTerminalSemanticEvents,
  getTerminalPaneState,
  hasLaunchPrompt,
  isPaneOscDriven,
  recordTerminalOutput,
  recordTerminalUserInput,
  removeTerminalPaneState,
  resetTerminalPaneState,
  seedLaunchedCommand,
  seedPromptShapeFromScrollback,
  seedTerminalManualCwd,
  setTerminalUserTitle,
  type PromptLineReader,
} from './terminal-state-store';
import { readLogicalLineFromBuffer } from './terminal-buffer-read';
import { UNNAMED_PANEL_TITLE, type TerminalPaneState } from './terminal-state';
import { vscodeWorkbenchCommandForKeydown } from './vscode-keybindings';

// Only `pixelLimit` and `storageLimit` differ from the pinned addon's
// `DEFAULT_OPTIONS` (2^24 pixels, 128 MB); every other line below restates a
// default, so that a bump which lowers one cannot silently shrink the bound
// without failing review here. Per-Session limits are explicit because Sessions
// survive unmount/minimize and a product Window can retain many at once: 2^23
// pixels still admits a 3840x2160 image without granting every orphaned Session
// the addon's ceiling. `storageLimit` must stay at or above `pixelLimit` * 4
// bytes (the addon derives its cache capacity as `storageLimit / 4 * 1e6`
// pixels), or admitting one full-size image evicts every other image first and
// still lands over budget.
const IMAGE_ADDON_OPTIONS = {
  enableSizeReports: true,
  pixelLimit: 8_388_608,
  storageLimit: 34,
  showPlaceholder: true,
  sixelSupport: true,
  sixelScrolling: true,
  sixelPaletteLimit: 4_096,
  sixelSizeLimit: 33_554_432,
  iipSupport: true,
  iipSizeLimit: 33_554_432,
  kittySupport: true,
  kittySizeLimit: 33_554_432,
} satisfies IImageAddonOptions;

function makePromptLineReader(terminal: Terminal): PromptLineReader {
  return {
    readLine() {
      const buffer = terminal.buffer?.active;
      if (!buffer) return null;
      return readLogicalLineFromBuffer(buffer, buffer.baseY + buffer.cursorY, buffer.cursorX);
    },
  };
}

const processCwdRequests = new WeakMap<TerminalEntry, symbol>();

function seedProcessCwdAfterSpawn(id: string, entry: TerminalEntry): void {
  const request = Symbol();
  processCwdRequests.set(entry, request);
  void getPlatform().getCwd(id).then((cwd) => {
    // A rehydrated Tool keeps its entry and Session id, but has a new process.
    if (registry.get(id) !== entry || entry.exited || processCwdRequests.get(entry) !== request) return;
    fillTerminalProcessCwd(id, cwd);
  }).catch(() => { /* best effort; shell integration can still supply the cwd */ });
}

// Reconstructs the visible text from an OSC 8 hyperlink's buffer range. xterm
// passes the URL as the second arg to linkHandler.activate but not the rendered
// link text; we read it ourselves so a local file link can be checked against
// the path it names, and the dialog can tell the user whether the label they
// clicked matched the URL. Wrapped lines concatenate without a separator (the
// wrap is visual, not a semantic break).
function readDisplayTextFromBuffer(terminal: Terminal, range: IBufferRange): string {
  try {
    const buffer = terminal.buffer.active;
    let text = '';
    for (let y = range.start.y; y <= range.end.y; y++) {
      const line = buffer.getLine(y - 1);
      if (!line) continue;
      const startCol = y === range.start.y ? range.start.x - 1 : 0;
      const endCol = y === range.end.y ? range.end.x : undefined;
      text += line.translateToString(true, startCol, endCol);
    }
    return text.trim();
  } catch {
    return '';
  }
}

/** A size the device chose (the mobile Settings screen), in px; null leaves
 *  the Settings dialog's size, then the host's. */
let fontSizeOverride: number | null = null;

/** The font a terminal gets: the mobile size, else the Settings dialog's
 *  choice, else the host's. A chosen family keeps the host's behind it, so a
 *  font that is not installed still lands on a monospace one. */
function resolveTerminalFont(): { fontSize: number; fontFamily: string } {
  const host = getHostTerminalFont();
  const { family, size } = getTerminalFontSetting();
  return {
    fontSize: fontSizeOverride ?? size ?? host.size,
    fontFamily: family ? fontStack(family, host.family) : host.family,
  };
}

export function getTerminalFontSize(): number {
  return resolveTerminalFont().fontSize;
}

/** Applies the current font to every live terminal; terminals created after
 *  read it themselves. A refit resizes its PTY, so a remote Session's other
 *  displays reflow too. Only a mounted terminal is refit: the fit addon sizes
 *  a detached one to its 2×1 minimum, and its pane fits it when it mounts. */
function refreshTerminalFonts(): void {
  const { fontSize, fontFamily } = resolveTerminalFont();
  for (const entry of registry.values()) {
    const { options } = entry.terminal;
    if (options.fontSize === fontSize && options.fontFamily === fontFamily) continue;
    options.fontSize = fontSize;
    options.fontFamily = fontFamily;
    if (entry.element.isConnected) entry.fit.fit();
  }
}

export function setTerminalFontSize(px: number | null): void {
  fontSizeOverride = px;
  refreshTerminalFonts();
}

subscribeToTerminalFontSetting(refreshTerminalFonts);
// A host's new editor font (VS Code's `editor.fontSize`) reaches live terminals.
onRootStyleChange(refreshTerminalFonts);

function createXtermHost(id: string, grid?: TerminalGrid): { terminal: Terminal; fit: FitAddon; serialize: SerializeAddon; element: HTMLDivElement } {

  const theme = getTerminalTheme();
  const terminal = new Terminal({
    ...grid,
    allowProposedApi: true,
    ...resolveTerminalFont(),
    cursorBlink: cfg.terminal.cursorBlink,
    theme,
    vtExtensions: xtermVtExtensions(),
    // xterm.js's own selection is one no copy reads, so it never selects on a
    // gesture of its own (docs/specs/mouse-and-clipboard.md §3.1); macOS
    // right-click would select a word by default.
    rightClickSelectsWord: false,
    macOptionClickForcesSelection: false,
    linkHandler: {
      activate: (event, uri, range) => {
        event.preventDefault();
        // Closure capture: `terminal` is defined by the time a click fires.
        activateTerminalLink(id, event, uri, readDisplayTextFromBuffer(terminal, range));
      },
      allowNonHttpProtocols: true,
    },
  });

  terminal.attachCustomKeyEventHandler((event) => {
    // xterm.js's own select-all would highlight the whole buffer
    // (docs/specs/mouse-and-clipboard.md → "3.9 Select All").
    if (isMacSelectAll(event)) {
      event.preventDefault();
      return false;
    }
    // A program on the kitty keyboard protocol (Claude Code) has xterm.js encode
    // and cancel every ⌘ chord, which would keep it from the macOS menu.
    if (isAppMenuChord(event)) return false;
    // Only hosts that can run workbench commands (the VS Code adapter) opt in;
    // elsewhere runWorkbenchCommand is undefined and the chords stay in xterm.
    const command = getPlatform().runWorkbenchCommand && vscodeWorkbenchCommandForKeydown(event, { isMac: IS_MAC });
    if (!command) return true;
    event.preventDefault();
    event.stopPropagation();
    getPlatform().runWorkbenchCommand?.(command);
    return true;
  });

  terminal.loadAddon(new UnicodeGraphemesAddon());
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  const serialize = new SerializeAddon();
  terminal.loadAddon(serialize);
  if (cfg.terminal.inlineImages) terminal.loadAddon(new ImageAddon(IMAGE_ADDON_OPTIONS));

  const element = document.createElement('div');
  element.style.width = '100%';
  element.style.height = '100%';
  terminal.open(element);
  paintTerminalHost(element, terminal, theme.background);

  return { terminal, fit, serialize, element };
}

/** PTY data/exit listeners. Returns the unsubscribe pair. */
function wirePtyEvents(id: string, terminal: Terminal): () => void {
  const platform = getPlatform();
  let reportedDiscard = false;
  const write = parseOnArrival(terminal);
  const handleData: PtyDataHandler = (detail, claim) => {
    if (detail.id !== id) return;
    // The parser already told us which bytes are text; `textData` is omitted
    // when it would equal `data`.
    recordTerminalOutput(id, detail.textData ?? detail.data);
    // Acknowledged from the write callback, once xterm has parsed the chunk,
    // so the host paces its PTY to the parse.
    const parsed = claim?.();
    try {
      write(detail.data, parsed);
    } catch (error) {
      // xterm discards a chunk once 50M chars wait unparsed. The host's flow
      // control keeps it far below that; a host without it (Pocket) can reach
      // it. The throw must not escape into the adapter's dispatch, and the
      // discarded chunk is still acknowledged, or its PTY would stay paused.
      if (!reportedDiscard) console.error(`[terminal] ${id} dropped output:`, error);
      reportedDiscard = true;
      parsed?.();
    }
  };
  const handleExit = (detail: { id: string; exitCode: number }) => {
    // A reaped Tool's kill is not news (`reapTerminal`).
    if (detail.id !== id || isToolReaped(id)) return;
    const entry = registry.get(id);
    // Nothing owns the modes a dead program left, so the pane resets them now,
    // as a reload's dead replay would, and the notice lands on the main screen.
    if (entry) writeReplay(entry, REPLAY_MODE_RESET);
    terminal.write(`\r\n[Process exited with code ${detail.exitCode}]\r\n`);
    // The PTY process is dead but the pane lingers in the registry; mark it so
    // the directory reports this surface as `alive: false` to the phone.
    if (entry) entry.exited = true;
    // The process is gone, so any command we seeded for this pane is no longer
    // live; clear it so `dor ensure` stops matching a dead surface.
    applyTerminalSemanticEvents(id, [{ type: 'commandFinish', exitCode: detail.exitCode }]);
  };
  platform.onPtyData(handleData);
  platform.onPtyExit(handleExit);
  return () => {
    platform.offPtyData(handleData);
    platform.offPtyExit(handleExit);
  };
}

/** xterm input/resize/render handlers. Returns a dispose. */
function wireXtermHandlers(
  id: string,
  terminal: Terminal,
  selection: SelectionWatch,
): () => void {
  const inputDisposable = terminal.onData((data) => {
    // While an override is active the reports must not reach the PTY at all
    // (belt and braces behind DOM interception), so the stripped chunk *is* the
    // input; with no override the inside program that asked for them gets them.
    let input = data;
    if (getMouseSelectionState(id).override !== 'off') {
      input = stripMouseReportsFromInput(data);
      if (input.length === 0) return;
    }

    const isReplayTerminalReport = inputIsReplayTerminalReport(input);

    if (isReplayTerminalReport && registry.get(id)?.isReplaying) return;

    // Inside programs can request hover and wheel reports. A wheel tick is the
    // user's input; hover and button reports are not — actual clicks acknowledge
    // through the Pane's DOM handler. Terminal replies are never input either.
    if (isReplayTerminalReport || stripPassiveMouseReportsFromInput(input).length === 0) {
      // Forwarded mouse interaction still counts as touched for kill confirmation.
      if (!isReplayTerminalReport) markSessionTouched(id);
      getPlatform().writePty(id, input);
      return;
    }

    // CSI/SS3 can encode real keys. The broader filter protects the prompt
    // recorder only.
    if (!inputIsSyntheticTerminalReport(input)) {
      recordTerminalUserInput(id, input, makePromptLineReader(terminal));
    }
    writeUserInput(id, input);
  });

  const resizeDisposable = terminal.onResize(({ cols, rows }) => {
    getPlatform().resizePty(id, cols, rows);
    bumpRenderTick();
    selection.onResize();
  });

  const renderDisposable = terminal.onRender(() => {
    bumpRenderTick();
    selection.onRender();
  });

  return () => {
    inputDisposable.dispose();
    resizeDisposable.dispose();
    renderDisposable.dispose();
  };
}

interface TerminalEntryOptions { shell?: string; untouched?: boolean; aux?: AuxIdentity; grid?: TerminalGrid }

function setupTerminalEntry(id: string, options: TerminalEntryOptions = {}): TerminalEntry {
  const { terminal, fit, serialize, element } = createXtermHost(id, options.grid);
  const selectionWatch = watchSelection(id, terminal);
  const disposePty = wirePtyEvents(id, terminal);
  const disposeXterm = wireXtermHandlers(id, terminal, selectionWatch);
  const mouseModeObserver = attachMouseModeObserver(id, terminal);
  // Windows-only: keep win32-input-mode from clobbering kitty-protocol TUIs.
  // Off-Windows win32-input-mode is never advertised, so kitty already wins.
  const keyboardProtocolArbiter = IS_WINDOWS ? attachKeyboardProtocolArbiter(terminal) : null;
  const cleanupMouseRouter = attachTerminalMouseRouter({
    id,
    terminal,
    element,
    getOverlayDims: getTerminalOverlayDims,
    shiftClaimsMouse: !IS_MAC,
  });

  const cleanup = () => {
    selectionWatch.dispose();
    disposePty();
    disposeXterm();
    mouseModeObserver.dispose();
    keyboardProtocolArbiter?.dispose();
    cleanupMouseRouter();
  };

  const entry: TerminalEntry = {
    aux: options.aux,
    shellKind: shellCommandKind(options.shell, PLATFORM_STRING),
    terminal,
    fit,
    serialize,
    element,
    cleanup,
    isReplaying: false,
    untouched: options.untouched ?? false,
  };

  registry.set(id, entry);
  ensureTerminalPaneState(id);
  notifyActivityListeners(id);
  startThemeObserver();
  return entry;
}

export function setPendingShellOpts(id: string, opts: PendingShellOpts): void {
  pendingShellOpts.set(id, opts);
}

/** The parser family captured when this Session's PTY launched. */
export function getTerminalShellKind(id: string): ShellCommandKind | null {
  return registry.get(id)?.shellKind ?? null;
}

const TERMINAL_STATE_POLL_MS = 100;
/** How long a keyed launch waits for its launch prompt, and `dor ensure` for
 *  a new shell's integration: headroom for a cold-start shell loading a
 *  profile, or under AV. */
export const LAUNCH_PROMPT_TIMEOUT_MS = 8_000;
const SPLIT_PROMPT_TIMEOUT_MS = 15_000;

export type WaitOutcome = 'ready' | 'timeout' | 'aborted';

/** Resolve once `predicate` holds for the surface's live state, the timeout
 *  passes, or `signal` aborts — whichever comes first. */
export function waitForTerminalState(
  id: string,
  predicate: (state: TerminalPaneState) => boolean,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<WaitOutcome> {
  if (signal?.aborted) return Promise.resolve('aborted');
  if (predicate(getTerminalPaneState(id))) return Promise.resolve('ready');
  return new Promise((resolve) => {
    // By the clock, not by ticks: a hidden webview's timers can be throttled
    // to about one a second, which would stretch a tick count tenfold.
    const deadline = Date.now() + timeoutMs;
    const finish = (outcome: WaitOutcome) => {
      clearInterval(timer);
      signal?.removeEventListener('abort', cancel);
      resolve(outcome);
    };
    const cancel = () => finish('aborted');
    const timer = setInterval(() => {
      if (predicate(getTerminalPaneState(id))) finish('ready');
      else if (Date.now() >= deadline) finish('timeout');
    }, TERMINAL_STATE_POLL_MS);
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

/**
 * Type `command` at `id`'s prompt as the host launches it, answering whether
 * it wrote: every host-typed launch comes here. It waits up to `timeoutMs` for
 * a prompt of the first PTY generation it sees: a launch prompt
 * (`hasLaunchPrompt`) for a `keyed` command, which runs under a fresh Tool key
 * in the family of the shell the PTY's owner started; any for a bare one,
 * typed blind once the wait runs out. Nothing is written once the mint is
 * refused, `signal` aborts, the generation is replaced or gone, the Session
 * took input since `input`, or `still` fails, all checked again just before
 * the write, which `before` sees with the line it writes.
 */
export async function launchAtPrompt(
  id: string,
  command: string,
  { keyed = true, signal, timeoutMs = LAUNCH_PROMPT_TIMEOUT_MS, input = getSessionInputVersion(id), seed = false, still, before }:
    { keyed?: boolean; signal?: AbortSignal; timeoutMs?: number; input?: number; seed?: boolean; still?: () => boolean; before?: (line: string) => void } = {},
): Promise<boolean> {
  let generation: { entry: TerminalEntry; spawns?: number } | undefined;
  /** Whether the generation this launch is for still lives; before the
   *  Session first shows one, whether it may yet. */
  const live = (): boolean => {
    const entry = registry.get(id);
    if (!entry) return generation === undefined;
    generation ??= { entry, spawns: entry.spawns };
    return entry === generation.entry && entry.spawns === generation.spawns && !entry.exited;
  };
  const ready = (): boolean => live() && !signal?.aborted && getSessionInputVersion(id) === input && (still?.() ?? true);
  // A dead generation ends the wait at once, and `ready` then refuses it.
  const waited = await waitForTerminalState(id, (state) => !live()
    || (state.currentCommand === null && (!keyed || hasLaunchPrompt(id))), timeoutMs, signal);
  if (waited === 'aborted' || (keyed && waited === 'timeout') || !ready()) return false;
  const platform = getPlatform();
  let line = command;
  if (keyed && platform.mintToolLaunch && hasLaunchPrompt(id)) {
    const minted = await platform.mintToolLaunch(id, command);
    if (!minted || !ready()) return false;
    const shell = keyedShell(minted.shell);
    if (shell) line = toolLaunchLine(shell, minted.launch, command);
  }
  before?.(line);
  // Running from the write; where integration reports it, only a fresh shell's is seeded.
  if (seed || !isPaneOscDriven(id)) seedLaunchedCommand(id, command);
  platform.writePty(id, `${line}\r`);
  return true;
}

/** The size a new PTY starts at. A container with no layout yet — a minimized
 *  pane, a Workspace not yet shown — still gets FitAddon's 2x1 floor from
 *  `proposeDimensions`, and nothing refits it until it is shown, so an agent
 *  resumed there would run two columns wide. It takes the xterm's own size
 *  instead, so the first real fit that changes it resizes both. */
function spawnSize(entry: TerminalEntry): TerminalGrid {
  const dims = entry.fit.proposeDimensions();
  return dims && dims.cols > 2 && dims.rows > 1 ? dims : { cols: entry.terminal.cols, rows: entry.terminal.rows };
}

/** The cell a terminal settles on. The GPU renderer floors a cell's width to device
 *  pixels, so one whose mount has yet to try it still measures the DOM's wider cell. */
function settledCell({ terminal: { dimensions }, webglRenderer }: TerminalEntry): { width: number; height: number } | undefined {
  if (!dimensions || webglRenderer?.kept || !webglEnabled()) return dimensions?.css.cell;
  const { width, height } = dimensions.device.cell;
  return { width: Math.floor(width) / window.devicePixelRatio, height: height / window.devicePixelRatio };
}

/** The grid `id` fits to a `width`x`height` CSS-pixel box, by FitAddon's rule: its
 *  whole-pixel parent size, less the scrollbar, floored to cells (min 2x1); the
 *  `.xterm` element has no padding. Null with no cell to measure by. */
export function fitGrid(id: string, box: { width: number; height: number }): TerminalGrid | null {
  const entry = registry.get(id);
  if (!entry) return null;
  // One with no cell yet borrows another's: every terminal shares one font.
  const cell = [entry, ...registry.values()].map(settledCell).find((c) => c && c.width > 0 && c.height > 0);
  if (!cell) return null;
  const { scrollback, scrollbar } = entry.terminal.options;
  // 14: xterm's `DEFAULT_SCROLL_BAR_WIDTH`, which the package does not export.
  const scrollbarWidth = scrollback === 0 || scrollbar?.showScrollbar === false ? 0 : scrollbar?.width ?? 14;
  return {
    cols: Math.max(2, Math.floor((Math.trunc(box.width) - scrollbarWidth) / cell.width)),
    rows: Math.max(1, Math.floor(Math.trunc(box.height) / cell.height)),
  };
}

export function getOrCreateTerminal(id: string): TerminalEntry {
  const existing = registry.get(id);
  if (existing) return existing;

  const shellOpts = pendingShellOpts.get(id);
  pendingShellOpts.delete(id);
  const entry = setupTerminalEntry(id, {
    aux: shellOpts?.aux,
    shell: shellOpts?.shell,
    untouched: shellOpts?.untouched ?? true,
  });
  resetTerminalPaneState(id);
  if (shellOpts?.title) {
    setTerminalUserTitle(id, shellOpts.title);
  }

  getPlatform().spawnPty(id, {
    ...spawnSize(entry),
    shell: shellOpts?.shell,
    args: shellOpts?.args,
    cwd: shellOpts?.cwd,
    aux: shellOpts?.aux,
  });
  // A new pane starts where it was asked to, until its shell says otherwise.
  seedTerminalManualCwd(id, shellOpts?.cwd);
  if (shellOpts?.command) launchCommand(id, shellOpts.command, false);
  seedProcessCwdAfterSpawn(id, entry);

  return entry;
}

/** A PTY `resumeTerminal` rebuilds: its entry options plus its liveness and saved title. */
export interface TerminalResumeInfo extends TerminalEntryOptions { alive: boolean; exitCode?: number; title?: string | null }

export function resumeTerminal(
  id: string,
  replayData: string | null,
  exitInfo?: TerminalResumeInfo,
): TerminalEntry {
  const existing = registry.get(id);
  if (existing) return existing;

  const entry = setupTerminalEntry(id, {
    grid: exitInfo?.grid,
    aux: exitInfo?.aux,
    shell: exitInfo?.shell,
    untouched: exitInfo?.untouched ?? false,
  });
  const isDead = exitInfo != null && !exitInfo.alive;

  if (replayData) {
    // Dead session: append the reset tail. A live resume leaves the modes to
    // the still-running process that owns them (see REPLAY_MODE_RESET). The
    // tail goes through writeReplay so the replay filter drops any report it
    // provokes, and its DECRSTs re-sync the mouse-selection store.
    writeReplay(entry, replayData, ...(isDead ? [REPLAY_MODE_RESET] : []));
    seedPromptShapeFromScrollback(id, replayData);
  }
  if (isDead) {
    entry.terminal.write(`\r\n[Process exited with code ${exitInfo.exitCode ?? -1}]\r\n`);
    entry.exited = true;
    // As a live exit does: an exited buffer can replay a command start its
    // process never finished, and that command must not read as running.
    applyTerminalSemanticEvents(id, [{ type: 'commandFinish', exitCode: exitInfo.exitCode ?? -1 }]);
  }
  const savedTitle = exitInfo?.title?.trim();
  if (savedTitle && savedTitle !== UNNAMED_PANEL_TITLE) {
    setTerminalUserTitle(id, savedTitle);
  }

  return entry;
}

interface SessionSeed { cwd?: string | null; title?: string | null; shell?: string; untouched?: boolean }

/** A Session's terminal with its saved cwd and title, and no PTY yet. */
function createSeededEntry(id: string, seed: SessionSeed): TerminalEntry {
  const entry = setupTerminalEntry(id, { shell: seed.shell, untouched: seed.untouched ?? false });
  resetTerminalPaneState(id);
  seedTerminalManualCwd(id, seed.cwd);
  const trimmedTitle = seed.title?.trim();
  if (trimmedTitle && trimmedTitle !== UNNAMED_PANEL_TITLE) setTerminalUserTitle(id, trimmedTitle);
  return entry;
}

interface SpawnSeed {
  cwd?: string | null;
  shell?: string;
  args?: string[];
  alert?: PersistedAlertState | null;
}

/** Spawn `entry`'s PTY at `spawnSize`: `alert` seeds the host's state. */
function spawnEntryPty(id: string, entry: TerminalEntry, spawn: SpawnSeed): void {
  entry.spawns = (entry.spawns ?? 0) + 1;
  getPlatform().spawnPty(id, {
    ...spawnSize(entry),
    cwd: spawn.cwd ?? undefined,
    shell: spawn.shell,
    args: spawn.args,
    ...(spawn.alert ? { alert: spawn.alert } : {}),
  });
  seedProcessCwdAfterSpawn(id, entry);
}

/** Type `command` once the fresh shell reaches a prompt. A bare one is seeded
 *  at once, as running until that first prompt finishes it, so it waits for
 *  the shell's own prompt rather than typing into its startup, which swallows
 *  keystrokes; a keyed one (a restored or rehydrated Tool) waits for its launch
 *  prompt as long as its shell lives, and runs only from its write. */
function launchCommand(id: string, command: string, keyed: boolean): void {
  if (!keyed) seedLaunchedCommand(id, command);
  void launchAtPrompt(id, command, { keyed, seed: true, timeoutMs: keyed ? Infinity : SPLIT_PROMPT_TIMEOUT_MS })
    .then((written) => { if (keyed && !written) lapseRun(id); });
}

// A cold restore never replays a transcript — scrollback is not persisted
// (docs/specs/transport.md -> "What is persisted"). What can come back is the
// agent the host interrupted on its way down, which this pane re-runs itself.
export function restoreTerminal(
  id: string,
  opts: SessionSeed & SpawnSeed & {
    resumeCommand?: string | null;
    command?: string | null;
  },
): TerminalEntry {
  const existing = registry.get(id);
  if (existing) return existing;

  const entry = createSeededEntry(id, opts);
  spawnEntryPty(id, entry, opts);

  // Revalidated rather than trusted: the snapshot may have been written by an
  // older detector, and this string is about to be executed.
  const restoredCommand = opts.command?.trim() ? opts.command : null;
  const resume = !restoredCommand && opts.resumeCommand ? normalizeResumeCommand(opts.resumeCommand) : null;
  const command = restoredCommand ?? resume;
  if (command) {
    // A passive notice, not a dialog: the pane has no transcript, so without it
    // an agent simply appears. It also states the discontinuity the resume hides
    // — the interrupted turn did not continue.
    if (resume) entry.terminal.write(`${DIM}⟲ resuming agent session: ${resume}${RESET}\r\n`);
    // A restore spawns every shell at once, and a slow profile can pass 8 s.
    launchCommand(id, command, !resume);
  }

  return entry;
}

const REAPED_NOTICE = `${DIM}⏾ Stopped while idle; it restarts when shown${RESET}`;

/** Write a reaped Tool's notice where its prompt would be. */
function writeReapedNotice(entry: TerminalEntry): void {
  entry.terminal.write(`\r\n${REAPED_NOTICE}\r\n`);
}

/**
 * Kill a reaped Tool's PTY, keeping its terminal: the Session reads as exited,
 * with its scrollback, title, and cwd, until `rehydrateTerminal`
 * (`docs/specs/dor-tool.md` -> Reaping). The finish is applied here, since
 * the standalone host routes no exit for a kill, and the modes a killed TUI
 * left (alternate screen, mouse reports) are reset before the next shell.
 */
export function reapTerminal(id: string): void {
  const entry = registry.get(id);
  if (!entry) return;
  getPlatform().killPty(id);
  entry.exited = true;
  if (getTerminalPaneState(id).currentCommand) applyTerminalSemanticEvents(id, [{ type: 'commandFinish' }]);
  writeReplay(entry, REPLAY_MODE_RESET);
  writeReapedNotice(entry);
}

/** A reaped Tool's Session as a resume, cold restore, or Workspace arrival
 *  rebuilds it: a terminal with no PTY, which `rehydrateTerminal` starts. */
export function createReapedTerminal(id: string, seed: SessionSeed): TerminalEntry {
  const existing = registry.get(id);
  if (existing) return existing;
  const entry = createSeededEntry(id, seed);
  entry.exited = true;
  writeReapedNotice(entry);
  return entry;
}

/**
 * A fresh shell under the same Session id, reusing its terminal, scrollback
 * and user title. A live shell's run reads as finished, as an interrupt would
 * leave it; the host stops the generation it displaces.
 */
export function respawnTerminal(id: string, opts: Omit<SpawnSeed, 'cwd'> & { cwd: string | null }): boolean {
  const entry = registry.get(id);
  if (!entry) return false;
  if (!entry.exited) {
    if (getTerminalPaneState(id).currentCommand) applyTerminalSemanticEvents(id, [{ type: 'commandFinish' }]);
    writeReplay(entry, REPLAY_MODE_RESET);
  }
  const { lastCommand, titleCandidates } = getTerminalPaneState(id);
  // A reaped run's own end was its reap.
  const finished = entry.exited ? null : lastCommand;
  entry.exited = false;
  entry.shellKind = shellCommandKind(opts.shell, PLATFORM_STRING);
  // A new shell: the old one's integration and prompt state are not its own.
  resetTerminalPaneState(id, { lastCommand: finished });
  seedTerminalManualCwd(id, opts.cwd);
  if (titleCandidates.user) setTerminalUserTitle(id, titleCandidates.user.title);
  spawnEntryPty(id, entry, opts);
  return true;
}

/** Start a reaped Tool again (`respawnTerminal`), its command typed once
 *  integration reports a prompt, as cold restore types it. */
export function rehydrateTerminal(id: string, opts: Omit<SpawnSeed, 'cwd'> & { cwd: string | null; command: string }): void {
  if (respawnTerminal(id, opts)) launchCommand(id, opts.command, true);
}

/** Reveal a Session's element in `container`, on xterm's DOM renderer. The caller owns
 *  fitting and then `mountRenderer`: only it knows whether the container's geometry has
 *  settled (`docs/specs/layout.md` -> Animations). */
export function mountElement(id: string, container: HTMLElement): void {
  const entry = registry.get(id);
  if (!entry) return;
  container.appendChild(entry.element);
  // The renderer owns only this mount's GPU resources; xterm state survives it.
  entry.webglRenderer ??= new TerminalWebglRenderer(entry.terminal, entry.element);
}

/** Acquire the GPU renderer of the Session mounted in `container`, after its pane's
 *  first fit to settled geometry (`docs/specs/layout.md` -> Renderer). A caller from an
 *  older mount is a no-op. `onFallback` runs if this mount ends up on the DOM renderer,
 *  whose wider cell needs another fit. */
export function mountRenderer(id: string, container: HTMLElement, onFallback?: () => void): void {
  const entry = registry.get(id);
  if (!entry || entry.element.parentElement !== container) return;
  entry.webglRenderer?.mount(onFallback);
}

/**
 * The buffer as the escape stream that rebuilds it — scrollback, cursor, modes
 * — for a Session about to be handed to another Window
 * (`docs/specs/transport.md` → "Transferring a Workspace"). **Flushed first**:
 * xterm parses writes asynchronously, and the split point the host stamped is
 * everything this Session was *sent*, so anything still queued is drained into
 * the buffer before it is read. Null for a Session this webview does not hold.
 */
export async function serializeTerminal(id: string): Promise<string | null> {
  const entry = registry.get(id);
  if (!entry) return null;
  await flushTerminal(id);
  return serializeTransferTerminal(entry.terminal, entry.serialize);
}

/** Resolves once everything written to the Session so far is in its buffer.
 *  xterm parses asynchronously, so transfer waits here before reading or mounting a rebuilt buffer. */
export function flushTerminal(id: string): Promise<void> {
  const entry = registry.get(id);
  if (!entry) return Promise.resolve();
  return new Promise<void>((resolve) => entry.terminal.write('', resolve));
}

/** Where a hidden aux terminal's xterm element waits between reveals: still in the
 *  document, preserving its DOM state and scrollback. */
let auxParking: HTMLElement | null = null;

/** Park an aux terminal Session's element out of sight without terminating anything;
 *  the next `mountElement` reveals the same element. */
export function parkElement(id: string): void {
  const entry = registry.get(id);
  if (!entry) return;
  entry.webglRenderer?.unmount();
  // Revalidated, not just cached: a host that replaces the body (a docs iframe,
  // a test teardown) would otherwise park every aux terminal in a detached subtree.
  if (!auxParking?.isConnected) {
    auxParking = document.createElement('div');
    auxParking.hidden = true;
    document.body.appendChild(auxParking);
  }
  auxParking.appendChild(entry.element);
}

/** Detach a Session's element from its pane. With `container`, only when it is
 *  still mounted there: cleanup from an older mount cannot detach a newer one.
 *  An aux terminal's element is parked rather than removed. */
export function unmountElement(id: string, container?: HTMLElement): void {
  const entry = registry.get(id);
  if (!entry || (container && entry.element.parentElement !== container)) return;
  if (entry.aux) parkElement(id);
  else {
    entry.webglRenderer?.unmount();
    entry.element.remove();
  }
}

export function disposeAllSessions(): void {
  for (const id of [...registry.keys()]) {
    disposeSession(id);
  }
}

/**
 * Tear this webview's half of a Session down: the listeners,
 * the element and the xterm instance, plus the registry, pane, selection and
 * activity state keyed to it.
 *
 * `kill` is the only difference between the two verbs below, and it is the
 * whole difference between ending a Session and letting another Window take it:
 * the host removes a killed Session's alert entry, and keeps a released one's
 * for the Window that takes the Session over (`docs/specs/alert.md` → Live
 * Workspace transfer).
 */
function teardownSession(id: string, { kill }: { kill: boolean }): void {
  const entry = registry.get(id);
  if (!entry) return;
  entry.cleanup();
  if (kill) getPlatform().killPty(id);
  // Detach before releasing: unlike a minimize, nothing here has to survive, so the
  // fallback renderer the addon's disposal constructs never touches the document.
  // A released Session's context goes too: the target Window mounts its own.
  entry.element.remove();
  entry.webglRenderer?.unmount();
  entry.terminal.dispose();
  registry.delete(id);
  removeTerminalPaneState(id);
  removeMouseSelectionState(id);
  forgetToolReports(id);
  clearToolReap(id);
  clearPreviewTransition(id);
  clearTerminalActivity(id);
  clearSizeHold(id);
}

/** End a Session: the process goes with it. */
export function disposeSession(id: string): void {
  teardownSession(id, { kill: true });
}

/**
 * Detach a Session from this Window WITHOUT killing it — the process keeps
 * running and another Window resumes over it
 * (`docs/specs/transport.md` → "Transferring a Workspace").
 *
 * **Never reachable from a Wall unmount.** A Wall unmounts on a reload, a
 * StrictMode double-mount, and a Workspace switch, and releasing there would
 * silently strand every PTY the Window still owns. Only explicit transfer departure and refused-adoption cleanup may call it.
 */
export function releaseSession(id: string): void {
  teardownSession(id, { kill: false });
}

/** Fit a mounted Session to its host, ahead of its GPU renderer on the cell that will have. */
export function refitSession(id: string): void {
  const entry = registry.get(id);
  // A detached host measures 0x0, which would fit the 2x1 minimum.
  if (!entry?.element.isConnected) return;
  const { width, height } = getComputedStyle(entry.element);
  const grid = fitGrid(id, { width: parseFloat(width) || 0, height: parseFloat(height) || 0 });
  if (grid) entry.terminal.resize(grid.cols, grid.rows);
}

export function getTerminalInstance(id: string): Terminal | null {
  return registry.get(id)?.terminal ?? null;
}

export function getTerminalOverlayDims(id: string): TerminalOverlayDims | null {
  const entry = registry.get(id);
  if (!entry) return null;
  const elementRect = entry.element.getBoundingClientRect();
  const screen = entry.element.querySelector<HTMLElement>('.xterm-screen');
  let cellWidth: number;
  let cellHeight: number;
  let gridLeft: number;
  let gridTop: number;
  if (screen) {
    const screenRect = screen.getBoundingClientRect();
    cellWidth = screenRect.width / entry.terminal.cols;
    cellHeight = screenRect.height / entry.terminal.rows;
    gridLeft = screenRect.left - elementRect.left;
    gridTop = screenRect.top - elementRect.top;
  } else {
    cellWidth = elementRect.width / entry.terminal.cols;
    cellHeight = elementRect.height / entry.terminal.rows;
    gridLeft = 0;
    gridTop = 0;
  }
  return {
    cols: entry.terminal.cols,
    rows: entry.terminal.rows,
    viewportY: entry.terminal.buffer.active.viewportY,
    baseY: entry.terminal.buffer.active.baseY,
    elementLeft: elementRect.left,
    elementTop: elementRect.top,
    elementWidth: elementRect.width,
    elementHeight: elementRect.height,
    cellWidth,
    cellHeight,
    gridLeft,
    gridTop,
  };
}

export function isUntouched(id: string): boolean {
  return registry.get(id)?.untouched ?? false;
}

/** Counts the human input a Session has received (`markSessionTouched`), so a
 *  caller can tell whether the user touched it since an earlier read. */
export function getSessionInputVersion(id: string): number {
  return registry.get(id)?.inputVersion ?? 0;
}

/**
 * Write human-originated input — a keystroke, a paste, the mobile input bar —
 * so every path acknowledges alike (`docs/specs/alert.md` -> Engagement): the
 * host acknowledges it with input as it writes it.
 */
export function writeUserInput(id: string, data: string): void {
  // Typing, a paste, or Pocket's input bar ends a finalized selection — the
  // copy editor over it, or a shadowed drag — on every path alike
  // (docs/specs/mouse-and-clipboard.md §4.5, §3.8). A wheel tick scrolls the
  // program and leaves it be.
  if (getMouseSelectionState(id).selection?.dragging === false && stripMouseReportsFromInput(data).length > 0) {
    setMouseSelection(id, null);
  }
  markSessionTouched(id);
  getPlatform().writePty(id, data, { userInput: true });
}

/**
 * A non-terminal content surface's focus contract, so `focusSession` can drive
 * it like any xterm pane. The iframe surface registers one whose `focus` moves
 * keyboard focus into the instrumented frame (docs/specs/dor-browser.md →
 * "Iframe Focus And Rendering Notes").
 */
export interface SurfaceFocusHandle {
  focus(): void;
  blur(): void;
}

const surfaceFocusHandles = new Map<string, SurfaceFocusHandle>();

export function registerSurfaceFocusHandle(id: string, handle: SurfaceFocusHandle): () => void {
  surfaceFocusHandles.set(id, handle);
  return () => {
    if (surfaceFocusHandles.get(id) === handle) surfaceFocusHandles.delete(id);
  };
}

export function focusSession(id: string, focused: boolean, target: 'surface' | 'terminal' = 'surface'): void {
  // Non-terminal surfaces (iframe) aren't in the xterm registry — route to
  // their focus handle so onClickPanel → enterPassthrough focuses them too.
  const handle = target === 'surface' ? surfaceFocusHandles.get(id) : undefined;
  if (handle) {
    if (focused) handle.focus();
    else handle.blur();
    return;
  }

  const entry = registry.get(id);
  if (!entry) return;

  // DOM focus is never engagement: the Wall reports that from its mode and
  // selection (`docs/specs/alert.md` -> Engagement).
  if (focused) entry.terminal.focus();
  else entry.terminal.blur();
}
