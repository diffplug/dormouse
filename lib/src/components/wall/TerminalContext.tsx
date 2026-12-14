import { useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { registry } from '../../lib/terminal-store';
import { messageOf } from '../../lib/errors';
import { wallHandleOwning } from './wall-handles';
import { MoveWorkspaceAction } from './MoveWorkspaceAction';
import { TerminalPane } from '../TerminalPane';
import { printableExact } from 'dor/commands/terminal-text';
import { SURFACE_CONTROL_METHODS } from 'dor/protocol';
import { TerminalContextView, type ContextFile, type ContextFileAction, type ContextScan, type TerminalContextViewProps } from './TerminalContextView';
import { TerminalContextContext, WallActionsContext, WorkspaceShownContext, type ContextView, type TerminalContextState } from './wall-context';
import { getAux, auxRevision, openAux, resetAux, setAuxVisible, subscribeAuxTerminals } from '../../lib/aux-terminal';
import { isDelayedKillEnabled } from '../../lib/labs-settings';
import { DEFAULT_WORKSPACE_ID } from '../../lib/session-types';
import { getPlatform, IS_MAC, IS_WINDOWS } from '../../lib/platform';
import { createTerminalPaneState, cwdDisplay, DEFAULT_COMMAND_TITLE, deriveSurfaceLabel, formatFullPath, type CwdState } from '../../lib/terminal-state';
import { focusSession, getTerminalInstance, getActivitySnapshot, getTerminalPaneStateSnapshot, subscribeToActivity, subscribeToTerminalPaneState, toggleSessionTodo } from '../../lib/terminal-registry';
import { writeTextOrThrow } from '../../lib/clipboard-write';
import { requestDorControl } from '../../lib/platform/dor-control-dispatch';
import { getToolFiles, subscribeToToolFiles } from '../../lib/tool-files-store';
import { directoryOf } from '../../lib/tool-open-requests';
import { listenerUrlsByPort } from './port-url';
import { offeredRenderModes } from './browser-automation';
import { ToolNavigationButtons } from './ToolNavigationButtons';
import { browserUrlFromParams, isToolParams } from './browser-surface';
import { useAgentBrowserScreenController, useAgentBrowserScreenSnapshot } from './agent-browser-screen';
import { useScreencastSize } from './BrowserContext';

/** Whether the host can open `cwd` in its file manager. On Windows a POSIX
 *  directory opens only where it names a drive (WSL's `/mnt/c`, Git Bash's
 *  `/c`): a distro's own directories are reachable only through its share,
 *  which the host refuses. */
export function canOpenDirectory(cwd: Pick<CwdState, 'path' | 'pathKind' | 'isRemote'>, windows: boolean): boolean {
  if (cwd.isRemote) return false;
  return !windows || cwd.pathKind !== 'posix' || /^\/(?:mnt\/)?[a-z](?:\/|$)/i.test(cwd.path);
}

/** `preview`: the Surface is its Workspace's preview slot, which the context
 *  offers to keep (`docs/specs/layout.md` -> Pane header). */
export function TerminalContext({ id, mode: contextMode, focusRequest, title, closing, origin, warning: openWarning, tool = false, preview = false, placement, params }: TerminalContextState & ContextView & { title?: string; tool?: boolean; preview?: boolean; params?: Record<string, unknown> } & Pick<TerminalContextViewProps, 'placement'>) {
  const context = useContext(TerminalContextContext);
  const actions = useContext(WallActionsContext);
  const workspaceShown = useContext(WorkspaceShownContext);
  const states = useSyncExternalStore(subscribeToTerminalPaneState, getTerminalPaneStateSnapshot);
  const activities = useSyncExternalStore(subscribeToActivity, getActivitySnapshot);
  useSyncExternalStore(subscribeAuxTerminals, auxRevision);
  const announced = useSyncExternalStore(subscribeToToolFiles, () => getToolFiles(id));
  const [scan, setScan] = useState<ContextScan>({ status: 'scanning' });
  const [home, setHome] = useState('');
  const [auxError, setAuxError] = useState('');
  const platform = getPlatform();
  const aux = tool ? undefined : getAux(id);
  const state = states.get(id) ?? createTerminalPaneState();
  const activity = activities.get(id);
  const cwd = state.cwd?.path ? state.cwd : undefined;
  const auxState = aux ? states.get(aux.id) : undefined;
  const auxCwd = auxState?.cwd?.path ? auxState.cwd : undefined;
  // A serving Tool's browser, which the context can swap among the renders this host offers, or Break where it offers one.
  const screen = useAgentBrowserScreenController(id);
  const showing = useAgentBrowserScreenSnapshot(tool ? screen : null)?.renderMode;
  const size = useScreencastSize(tool ? screen : null, showing, context.close);
  const display = (location: CwdState) => cwdDisplay(location, { style: 'full', homePath: home });
  const auxMode = contextMode === 'aux';
  // Each focus request focuses the terminal once it shows; the aux terminal may still be starting.
  // A frame later, as the Wall focuses passthrough: the xterm's mount settles first.
  const focusedRequest = useRef<number | undefined>(undefined);
  const terminalId = !auxMode ? undefined : tool ? id : aux?.id;
  useEffect(() => {
    if (focusRequest === undefined || closing || !terminalId || focusedRequest.current === focusRequest) return;
    const frame = requestAnimationFrame(() => {
      focusedRequest.current = focusRequest;
      if (tool) getTerminalInstance(id)?.focus();
      else focusSession(terminalId, true);
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest, closing, terminalId, tool, id]);
  // The aux terminal starts on its first showing, never for properties alone.
  useEffect(() => {
    if (tool || !auxMode) return;
    let cancelled = false;
    void openAux(id).catch(e => { if (!cancelled) setAuxError(messageOf(e)); });
    return () => { cancelled = true; };
  }, [id, tool, auxMode]);
  useEffect(() => {
    let cancelled = false;
    void platform.terminalContext?.({ op: 'home' }).then(info => { if (!cancelled) setHome(info.home ?? ''); }).catch(() => {});
    void platform.getOpenPorts(id).then(ports => { if (!cancelled) setScan({ status: 'loaded', entries: listenerUrlsByPort(ports) }); }, () => { if (!cancelled) setScan({ status: 'failed' }); });
    return () => { cancelled = true; };
  }, [id, platform]);
  // The aux terminal polls only while the context shows it: an exit or a switch to
  // properties pauses it at once, and so does its Workspace going out of view,
  // which leaves the context open.
  useEffect(() => {
    if (closing || tool || !auxMode || !workspaceShown) return;
    setAuxVisible(id, true);
    return () => setAuxVisible(id, false);
  }, [id, closing, tool, auxMode, workspaceShown]);
  // No focus call: a passthrough source regains xterm focus through its own
  // `isFocused` once the context lets go, and in command mode the Session
  // must not hold focus, or unbound keys would reach its PTY.
  const onClose = context.close;
  const mismatch = !!aux && !!cwd && !!auxCwd && (cwd.path !== auxCwd.path || cwd.isRemote !== auxCwd.isRemote || (cwd.isRemote && cwd.host !== auxCwd.host));
  const source = wallHandleOwning(id);
  // A path and its label are the Tool's text: shown exactly, and acted on only by the user's press.
  const target = typeof params?.toolTarget === 'string' ? params.toolTarget : undefined;
  const files = !tool ? [] : announced.map(({ path, label }): ContextFile => ({
    path, label: label && printableExact(label), display: printableExact(formatFullPath(path, home)),
    canReveal: !!platform.terminalContext && canOpenDirectory({ path, pathKind: path.startsWith('/') ? 'posix' : 'windows', isRemote: false }, IS_WINDOWS),
    shownHere: target !== undefined && path.replace(/[\\/]$/, '') === target.replace(/[\\/]$/, ''),
  }));
  const onFile = async ({ path }: ContextFile, action: ContextFileAction) => {
    // A folder's path ends with its separator.
    const folder = /[\\/]$/.test(path);
    const directory = folder ? path : directoryOf(path);
    if (action === 'copy') return writeTextOrThrow(path);
    if (action === 'reveal') { await platform.terminalContext?.({ op: folder ? 'openDirectory' : 'revealFile', id, path }); return; }
    if (action === 'terminal') context.openTerminal(id, directory);
    // As the Tool's own untrusted `open`: a page that runs its own script asks first.
    else await requestDorControl('context-file', { method: SURFACE_CONTROL_METHODS.tool, surfaceId: id, params: { file: path, cwd: cwd?.isRemote === false ? cwd.path : directory, preview: false, fresh: false, minimized: false, focus: true } }, 'Could not open the file.', { oscOpen: true });
    onClose();
  };
  const warning = openWarning ?? (auxError || (aux && (!cwd || !auxCwd) ? 'Directory comparison unavailable: a terminal has not reported its directory.' : undefined));
  return <TerminalContextView placement={placement} mode={contextMode} onModeChange={context.setMode} terminalRole={tool ? 'tool' : 'aux'} closing={closing} origin={origin} surfaceId={id}
    navigation={tool ? <ToolNavigationButtons id={id} params={params} /> : undefined}
    workspaceMove={source?.canMoveSurfaces ? <MoveWorkspaceAction id={id} sourceId={source.workspaceId} /> : undefined} cwd={cwd ? display(cwd) : 'Directory unknown'} auxCwd={auxCwd && display(auxCwd)} mismatch={mismatch}
    scan={scan} todo={activity?.todo === true} notification={activity?.notification} records={activity?.records}
    commandTitle={(state.currentCommand ?? state.lastCommand)?.displayCommand ?? DEFAULT_COMMAND_TITLE}
    runningCommand={tool && state.currentCommand ? state.currentCommand.rawCommandLine ?? '' : undefined} exited={!!aux && registry.get(aux.id)?.exited} warning={warning}
    explorerLabel={IS_MAC ? 'Reveal in Finder' : IS_WINDOWS ? 'Open in Explorer' : 'Open folder'} canExplore={!!platform.terminalContext && !!cwd && canOpenDirectory(cwd, IS_WINDOWS)}
    offered={offeredRenderModes(false, null).filter(mode => mode !== 'iframe' || !!platform.createIframeProxyUrl)}
    display={screen && showing ? { url: browserUrlFromParams(params) ?? '', current: showing, offered: screen.renderModes, onDisplay: mode => { if (mode !== 'system') screen.actions.setRenderMode?.(mode); }, size } : undefined}
    onClose={onClose} onCopyId={() => writeTextOrThrow(id)} onCopyPath={() => writeTextOrThrow(cwd?.path ?? '')} onImprove={isToolParams(params) ? () => context.improve(id) : undefined}
    onBreak={tool && actions.onBreakTool ? () => actions.onBreakTool!(id) : undefined}
    onExplore={async () => { if (platform.terminalContext && cwd) await platform.terminalContext({ op: 'openDirectory', id, path: cwd.path }); }}
    files={files} onFile={onFile}
    onTodo={() => toggleSessionTodo(id)}
    onPort={(entry, mode) => context.openPort(id, entry, mode)}
    resetAsks={!isDelayedKillEnabled()}
    onReset={async () => {
      await resetAux(id, { workspaceId: source?.workspaceId ?? DEFAULT_WORKSPACE_ID, title: deriveSurfaceLabel(state, title ?? id) });
      await openAux(id);
      context.setMode('aux', true);
    }}
    onPromote={() => context.promote(id)}
    onKeepPreview={preview ? () => actions.onPinPreview?.(id) : undefined}>
    {/* The Tool's xterm itself: `focusSession` would reach its browser Surface's focus handle. */}
    {auxMode && tool && <div data-context-terminal={id} className="h-full px-3 py-2" onFocus={context.terminalFocused} onMouseDown={() => getTerminalInstance(id)?.focus()}><TerminalPane id={id} isFocused={false} /></div>}
    {auxMode && aux && <div data-aux-terminal={aux.id} className="h-full px-3 py-2" onFocus={context.terminalFocused} onMouseDown={() => focusSession(aux.id, true)}><TerminalPane key={aux.id} id={aux.id} isFocused={false} /></div>}
  </TerminalContextView>;
}
