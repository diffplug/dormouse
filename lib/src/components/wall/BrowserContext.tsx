import { useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { parseRenderMode } from 'dor-lib-common/browser-providers';
import { defaultBrowserViewportConfig, matchingBrowserViewportPreset, resolveBrowserViewport, type BrowserViewportConfig } from 'dor-lib-common/browser-viewports';
import { getPlatform } from '../../lib/platform';
import { writeTextOrThrow } from '../../lib/clipboard-write';
import { getActivity, subscribeToActivity, toggleSessionTodo } from '../../lib/terminal-registry';
import { useAgentBrowserChromeSnapshot, useAgentBrowserScreenController, useAgentBrowserScreenSnapshot, type RenderMode, type ScreenController } from './agent-browser-screen';
import { useDevServerMatch } from './agent-browser-ports';
import { BROWSER_PROVIDER_GUI } from './browser-automation';
import { iframeRefusal, loopbackPort } from './browser-url';
import { browserUrlFromParams, resolveRenderMode } from './browser-surface';
import { BrowserContextView } from './BrowserContextView';
import { MoveWorkspaceAction } from './MoveWorkspaceAction';
import type { BrowserContextSize, TerminalContextViewProps } from './TerminalContextView';
import { TerminalContextContext, WallActionsContext, type TerminalContextState } from './wall-context';
import { wallHandleOwning } from './wall-handles';

/** A screencast's size row, for a browser's context and a serving Tool's: Resize with pane, or a preset of the
 *  browser configuration the Display modal reads, whose `custom…` closes the context and opens that modal. */
export function useScreencastSize(screen: ScreenController | null, current: RenderMode | undefined, close: () => void): BrowserContextSize | undefined {
  const snapshot = useAgentBrowserScreenSnapshot(screen);
  const { provider, presentation } = current ? parseRenderMode(current) : { provider: null, presentation: null };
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
  if (!screencast || !screen?.hostCapable) return undefined;
  const setting = screen.viewportSetting?.();
  const preset = matchingBrowserViewportPreset(config, setting);
  return {
    resize: !!snapshot?.syncEngaged, preset, presets: config.viewports,
    custom: setting?.mode === 'fixed' && !preset ? setting : undefined,
    onResize: () => screen.actions.engageSync(),
    onPreset: name => screen.actions.applyViewportSetting?.(resolveBrowserViewport(config, name)),
    onCustom: () => { close(); screen.actions.openModal(); },
  };
}

/** A browser Surface's context, read from its screen controller (`docs/specs/dor-browser.md` → Browser Context). */
export function BrowserContext({ id, closing, origin, title, params, placement }: TerminalContextState & {
  title?: string; params?: Record<string, unknown>; placement?: TerminalContextViewProps['placement'];
}) {
  const context = useContext(TerminalContextContext);
  const actions = useContext(WallActionsContext);
  const screen = useAgentBrowserScreenController(id);
  const snapshot = useAgentBrowserScreenSnapshot(screen);
  const chrome = useAgentBrowserChromeSnapshot(screen);
  const todo = useSyncExternalStore(subscribeToActivity, () => getActivity(id).todo === true);
  const url = chrome?.url ?? browserUrlFromParams(params) ?? '';
  const port = loopbackPort(url);
  const match = useDevServerMatch(port);
  const current = snapshot?.renderMode ?? resolveRenderMode(params);
  const { provider } = parseRenderMode(current);
  const size = useScreencastSize(screen, current, context.close);
  const source = wallHandleOwning(id);
  const key = chrome?.key;
  return <BrowserContextView surfaceId={id} title={chrome?.title || title || url} url={url} closing={closing} origin={origin} placement={placement}
    workspaceMove={source?.canMoveSurfaces ? <MoveWorkspaceAction id={id} sourceId={source.workspaceId} /> : undefined}
    todo={todo} served={port === null ? null : match ? { port, label: match.label, onFocus: () => actions.onFocusPane(match.paneId) } : { port }}
    current={current} offered={screen?.renderModes ?? []} iframeRefusal={current === 'iframe' ? null : iframeRefusal(url)} size={size}
    agentCommand={provider ? `${BROWSER_PROVIDER_GUI[provider].cli} ${key ? `--key ${key}` : `--surface ${id}`}` : undefined}
    onClose={context.close} onTodo={() => toggleSessionTodo(id)}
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
