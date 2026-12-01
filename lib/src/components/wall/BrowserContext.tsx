import { useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { BROWSER_PROVIDER_IDS, parseRenderMode, renderModeFor } from 'dor-lib-common/browser-providers';
import { defaultBrowserViewportConfig, type BrowserViewportConfig, type BrowserViewportSetting } from 'dor-lib-common/browser-viewports';
import { getPlatform } from '../../lib/platform';
import { writeTextOrThrow } from '../../lib/clipboard-write';
import { getActivitySnapshot, subscribeToActivity, toggleSessionTodo } from '../../lib/terminal-registry';
import { useAgentBrowserChromeSnapshot, useAgentBrowserScreenController, useAgentBrowserScreenSnapshot } from './agent-browser-screen';
import { useDevServerMatch } from './agent-browser-ports';
import { iframeRefusal, loopbackPort } from './browser-url';
import { resolveRenderMode } from './browser-surface';
import { BrowserContextView, type BrowserContextSize, type BrowserOrigin } from './BrowserContextView';
import { MoveWorkspaceAction } from './MoveWorkspaceAction';
import type { TerminalContextViewProps } from './TerminalContextView';
import { ModeContext, TerminalContextContext, WallActionsContext, type TerminalContextState } from './wall-context';
import { wallHandleOwning } from './wall-handles';

/** The preset `setting` matches, or '' for any other size. */
function presetOf(config: BrowserViewportConfig, setting: BrowserViewportSetting | undefined): string {
  if (setting?.mode !== 'fixed') return '';
  return Object.entries(config.viewports).find(([, size]) => size.width === setting.width && size.height === setting.height
    && (setting.dpr === undefined || size.dpr === setting.dpr))?.[0] ?? '';
}

/** A browser Surface's context, read from its screen controller (`docs/specs/dor-browser.md` → Browser Context). */
export function BrowserContext({ id, keyboard = false, closing, origin, title, params, placement }: TerminalContextState & {
  title?: string; params?: Record<string, unknown>; placement?: TerminalContextViewProps['placement'];
}) {
  const context = useContext(TerminalContextContext);
  const actions = useContext(WallActionsContext);
  // A keyboard opening keeps its keys while the Wall stays in command mode.
  const wallMode = useContext(ModeContext);
  const shortcuts = keyboard && wallMode === 'command';
  const screen = useAgentBrowserScreenController(id);
  const snapshot = useAgentBrowserScreenSnapshot(screen);
  const chrome = useAgentBrowserChromeSnapshot(screen);
  const todo = useSyncExternalStore(subscribeToActivity, getActivitySnapshot).get(id)?.todo === true;
  const url = chrome?.url ?? (typeof params?.url === 'string' ? params.url : '');
  const port = loopbackPort(url);
  const match = useDevServerMatch(port);
  const current = snapshot?.renderMode ?? resolveRenderMode(params);
  const provider = parseRenderMode(current).provider;
  const offered = screen?.renderModes ?? [];
  const screencast = provider !== null && parseRenderMode(current).presentation === 'screencast';
  const [config, setConfig] = useState<BrowserViewportConfig>(defaultBrowserViewportConfig);
  // The presets this browser's project and user configure, as the Display modal reads them.
  useEffect(() => {
    if (!screencast) return;
    let active = true;
    void getPlatform().toolControl?.({ op: 'browser-config', cwd: screen?.cwd ?? '' }).then(result => {
      if (active && result.status === 'browser-config') setConfig(result.config);
    }, () => {});
    return () => { active = false; };
  }, [screencast, screen?.cwd]);
  const setting = screen?.viewportSetting?.();
  const fixedSize = (name: string): BrowserViewportSetting => {
    const size = config.viewports[name];
    return { mode: 'fixed', width: size.width, height: size.height, ...(size.dpr !== undefined ? { dpr: size.dpr } : {}) };
  };
  const apply = async (next: BrowserViewportSetting) => {
    if (!screen?.actions.applyViewportSetting) throw new Error('This browser’s size cannot be set here.');
    await screen.actions.applyViewportSetting(next);
  };
  const size: BrowserContextSize | undefined = screencast && screen ? {
    resize: !!snapshot?.syncEngaged,
    preset: presetOf(config, setting),
    presets: config.viewports,
    custom: setting?.mode === 'fixed' ? setting : undefined,
    disabled: screen.hostCapable ? undefined : 'This host cannot size this browser',
    // Off leaves the page at its last Fixed size, else the configured default.
    onResize: on => on ? screen.actions.engageSync() : apply(setting?.mode === 'fixed' ? setting : fixedSize(config.defaultViewport)),
    onPreset: name => apply(fixedSize(name)),
    onCustom: () => { context.close(); screen.actions.openModal(); },
  } : undefined;
  const served: BrowserOrigin = port === null ? null
    : match ? { label: match.label, port, onFocus: () => actions.onFocusPane(match.paneId) } : { port };
  const source = wallHandleOwning(id);
  const key = chrome?.key;
  return <BrowserContextView surfaceId={id} title={chrome?.title || title || url} url={url} closing={closing} origin={origin} shortcuts={shortcuts} placement={placement}
    workspaceMove={source?.canMoveSurfaces ? <MoveWorkspaceAction id={id} sourceId={source.workspaceId} /> : undefined}
    todo={todo} served={served}
    display={{
      current,
      providers: BROWSER_PROVIDER_IDS.filter(candidate => offered.includes(renderModeFor(candidate, 'screencast'))),
      canIframe: offered.includes('iframe') && (current === 'iframe' || iframeRefusal(url) === null),
      canWebview: offered.includes('webview'),
    }}
    size={size}
    agent={provider ? { command: `dor ${provider} ${key ? `--key ${key}` : `--surface ${id}`}` } : { renderer: current === 'webview' ? 'webview' : 'iframe' }}
    onClose={context.close} onTodo={() => toggleSessionTodo(id)}
    onBack={() => screen?.chromeActions.back()} onForward={() => screen?.chromeActions.forward()} onReload={() => screen?.chromeActions.reload()}
    onCopy={text => writeTextOrThrow(text)}
    onDisplay={async mode => {
      if (mode !== 'system') {
        if (mode !== current) screen?.actions.setRenderMode?.(mode);
        return;
      }
      const refusal = await getPlatform().openExternal?.(url);
      if (refusal) throw new Error(refusal);
    }} />;
}
