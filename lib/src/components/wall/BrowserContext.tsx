import { useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { parseRenderMode } from 'dor-lib-common/browser-providers';
import { defaultBrowserViewportConfig, matchingBrowserViewportPreset, PANE_SYNC_PRESET, resolveBrowserViewport, type BrowserViewportConfig } from 'dor-lib-common/browser-viewports';
import { getPlatform } from '../../lib/platform';
import { writeTextOrThrow } from '../../lib/clipboard-write';
import { getActivity, subscribeToActivity, toggleSessionTodo } from '../../lib/terminal-registry';
import { useAgentBrowserChromeSnapshot, useAgentBrowserScreenController, useAgentBrowserScreenSnapshot } from './agent-browser-screen';
import { useDevServerMatch } from './agent-browser-ports';
import { BROWSER_PROVIDER_GUI } from './browser-automation';
import { iframeRefusal, loopbackPort } from './browser-url';
import { browserUrlFromParams, resolveRenderMode } from './browser-surface';
import { BrowserContextView, type BrowserContextSize } from './BrowserContextView';
import { MoveWorkspaceAction } from './MoveWorkspaceAction';
import type { TerminalContextViewProps } from './TerminalContextView';
import { ModeContext, TerminalContextContext, WallActionsContext, type TerminalContextState } from './wall-context';
import { wallHandleOwning } from './wall-handles';

/** A browser Surface's context, read from its screen controller (`docs/specs/dor-browser.md` → Browser Context). */
export function BrowserContext({ id, keyboard = false, closing, origin, title, params, placement }: TerminalContextState & {
  title?: string; params?: Record<string, unknown>; placement?: TerminalContextViewProps['placement'];
}) {
  const context = useContext(TerminalContextContext);
  const actions = useContext(WallActionsContext);
  // A keyboard opening keeps its keys while the Wall stays in command mode.
  const wallMode = useContext(ModeContext);
  const screen = useAgentBrowserScreenController(id);
  const snapshot = useAgentBrowserScreenSnapshot(screen);
  const chrome = useAgentBrowserChromeSnapshot(screen);
  const todo = useSyncExternalStore(subscribeToActivity, () => getActivity(id).todo === true);
  const url = chrome?.url ?? browserUrlFromParams(params) ?? '';
  const port = loopbackPort(url);
  const match = useDevServerMatch(port);
  const current = snapshot?.renderMode ?? resolveRenderMode(params);
  const { provider, presentation } = parseRenderMode(current);
  const screencast = provider !== null && presentation === 'screencast';
  const [config, setConfig] = useState<BrowserViewportConfig>(defaultBrowserViewportConfig);
  // The presets the Display modal reads for this browser's project and user.
  useEffect(() => {
    if (!screencast) return;
    let active = true;
    void getPlatform().toolControl?.({ op: 'browser-config', cwd: screen?.cwd ?? '' }).then(result => {
      if (active && result.status === 'browser-config') setConfig(result.config);
    }, () => {});
    return () => { active = false; };
  }, [screencast, screen?.cwd]);
  const setting = screen?.viewportSetting?.();
  const preset = matchingBrowserViewportPreset(config, setting);
  const resize = !!snapshot?.syncEngaged;
  const size: BrowserContextSize | undefined = screencast && screen?.hostCapable ? {
    resize, preset, presets: config.viewports,
    custom: setting?.mode === 'fixed' && !preset ? setting : undefined,
    // Off keeps the last Fixed size, else the configured default, else desktop.
    onToggleResize: () => resize
      ? screen.actions.applyViewportSetting?.(setting?.mode === 'fixed' ? setting
        : resolveBrowserViewport(config, config.defaultViewport === PANE_SYNC_PRESET ? 'desktop' : config.defaultViewport))
      : screen.actions.engageSync(),
    onPreset: name => screen.actions.applyViewportSetting?.(resolveBrowserViewport(config, name)),
    onCustom: () => { context.close(); screen.actions.openModal(); },
  } : undefined;
  const offered = (screen?.renderModes ?? []).filter(mode => mode !== 'iframe' || current === 'iframe' || iframeRefusal(url) === null);
  const source = wallHandleOwning(id);
  const key = chrome?.key;
  return <BrowserContextView surfaceId={id} title={chrome?.title || title || url} url={url} closing={closing} origin={origin} shortcuts={keyboard && wallMode === 'command'} placement={placement}
    workspaceMove={source?.canMoveSurfaces ? <MoveWorkspaceAction id={id} sourceId={source.workspaceId} /> : undefined}
    todo={todo} served={port === null ? null : match ? { port, label: match.label, onFocus: () => actions.onFocusPane(match.paneId) } : { port }}
    current={current} offered={offered} size={size}
    agentCommand={provider ? `${BROWSER_PROVIDER_GUI[provider].cli} ${key ? `--key ${key}` : `--surface ${id}`}` : undefined}
    onClose={context.close} onTodo={() => toggleSessionTodo(id)}
    onBack={() => screen?.chromeActions.back()} onForward={() => screen?.chromeActions.forward()} onReload={() => screen?.chromeActions.reload()}
    onCopy={writeTextOrThrow}
    onDisplay={async mode => {
      if (mode !== 'system') {
        if (mode !== current) screen?.actions.setRenderMode?.(mode);
        return;
      }
      const refusal = await getPlatform().openExternal?.(url);
      if (refusal) throw new Error(refusal);
    }} />;
}
