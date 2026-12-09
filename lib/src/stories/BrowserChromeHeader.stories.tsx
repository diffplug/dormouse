import { useEffect, useId, useMemo, useRef } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import {
  ModeContext,
  SelectedIdContext,
  WallActionsContext,
  WindowFocusedContext,
  type WallActions,
} from '../components/wall/wall-context';
import { SurfacePaneHeader } from '../components/wall/SurfacePaneHeader';
import { recordToolDirty } from '../lib/tool-dirty-store';
import { ToolPaneHeader } from '../components/wall/ToolPaneHeader';
import {
  registerAgentBrowserScreen,
  type ChromeSnapshot,
  type RenderMode,
  type ScreenRegistration,
  type ScreenSnapshot,
} from '../components/wall/agent-browser-screen';
import { hostPathDisplay, loopbackPort } from '../components/wall/browser-url';
import { setDevServerResolution } from '../components/wall/agent-browser-ports';
import { flashSurface } from '../components/wall/surface-flash';

/**
 * Playground for the agent-browser surface's browser-chrome header
 * (docs/specs/dor-browser.md → "Browser Chrome"), and for a serving Tool's
 * header, which drops the navigation and address for the Tool's name
 * (docs/specs/layout.md → "Pane header").
 *
 * `SurfacePaneHeader` decides "this is a browser surface" purely from the
 * presence of a screen controller for its `api.id`, and reads URL / key from
 * that controller's chrome snapshot. So the story registers a
 * controller backed by the args and pushes updates as the controls change —
 * exactly the real body→header path, just driven by knobs instead of a live
 * stream. The dev-server chip is wired through the genuine port store.
 */

// Actions log to the console so nav / focus clicks are observable in the story.
const loggingActions: WallActions = {
  onKill: () => console.log('[story] kill'),
  onMinimize: () => console.log('[story] minimize'),
  onSplitH: () => console.log('[story] split left/right'),
  onSplitV: () => console.log('[story] split top/bottom'),
  onZoom: () => console.log('[story] zoom'),
  onClickPanel: () => console.log('[story] click panel'),
  onEnterPanel: () => console.log('[story] enter panel'),
  onFrameLeader: () => console.log('[story] frame leader'),
  onFocusPane: (id) => console.log('[story] focus pane', id),
  onStartRename: () => {},
  onFinishRename: () => ({ accepted: true }),
  onCancelRename: () => {},
  onSwapRenderMode: (id, mode) => console.log('[story] swap render', id, mode),
  onResolveToolApproval: () => {},
};

interface StoryArgs {
  /** Render backend — drives the presentation half of the far-left icon pair. */
  renderMode: RenderMode;
  /** Whether an in-pane agent browser follows pane size or keeps a fixed size. */
  syncEngaged: boolean;
  /** Active tab URL — also the source of the host+path text and loopback port. */
  url: string;
  /** Active tab HTML <title> (shown as the URL's tooltip). */
  htmlTitle: string;
  /** Managed --key; '' = raw --session (no badge), 'default' is skipped. */
  paneKey: string;
  /** Pane label for the dev-server chip; '' = no pane correlates (chip hidden). */
  devServerLabel: string;
  /** Whether the host can run agent-browser commands (false ⇒ nav/resize inert). */
  hostCapable: boolean;
  /** Header width — shrink past 420/360 to watch the splits then nav collapse. */
  width: number;
  /** Render a serving Tool's header instead of a plain browser's. */
  tool: boolean;
  /** The file a Tool was opened on; '' = a Tool named `storybook`, keyed per checkout. */
  toolTarget: string;
  dirty: 'unknown' | 'clean' | 'dirty';
  /** The Tool is the Workspace's preview slot (italic name). */
  preview: boolean;
  /** Whether the surface is the selected/active pane (header highlight). */
  selected: boolean;
  /** Flash the header as `dor webview` does a pane it reused; each switch on
   *  replays it. */
  flash: boolean;
}

function BrowserChromeStory(args: StoryArgs) {
  // Unique per story instance so autodocs (which mounts several at once) don't
  // collide on one registry id.
  const surfaceId = useId();
  const registrationRef = useRef<ScreenRegistration | null>(null);
  useEffect(() => {
    recordToolDirty(surfaceId, args.dirty === 'unknown' ? null : args.dirty === 'dirty');
    return () => recordToolDirty(surfaceId, null);
  }, [surfaceId, args.dirty]);

  const screenSnapshot: ScreenSnapshot = useMemo(() => ({
    renderMode: args.renderMode,
    viewport: { w: 1280, h: 720, dpr: 1 },
    syncEngaged: args.syncEngaged,
  }), [args.renderMode, args.syncEngaged]);

  const chromeSnapshot: ChromeSnapshot = useMemo(() => ({
    url: args.url,
    displayUrl: hostPathDisplay(args.url),
    title: args.htmlTitle || null,
    key: args.paneKey || null,
  }), [args.url, args.htmlTitle, args.paneKey]);

  // Register on mount; re-register when hostCapable flips or the renderer
  // gains or loses tabs (both fixed at registration time). The update effects
  // below keep the snapshots live.
  const tabbed = args.renderMode !== 'iframe' && !args.tool;
  useEffect(() => {
    const registration = registerAgentBrowserScreen(surfaceId, {
      snapshot: screenSnapshot,
      chrome: chromeSnapshot,
      actions: {
        engageSync: () => console.log('[story] engageSync'),
        applyViewportSetting: async (setting) => console.log('[story] applyViewportSetting', setting),
        openModal: () => console.log('[story] openModal'),
        setRenderMode: (mode) => console.log('[story] setRenderMode', mode),
      },
      chromeActions: {
        navigate: (url) => console.log('[story] navigate', url),
        back: () => console.log('[story] back'),
        forward: () => console.log('[story] forward'),
        reload: () => console.log('[story] reload'),
      },
      ...(tabbed ? { tabs: {
        snapshot: () => [],
        open: () => console.log('[story] new tab'),
        select: (tabId: string) => console.log('[story] select tab', tabId),
        close: (tabId: string) => console.log('[story] close tab', tabId),
        reload: (tabId: string) => console.log('[story] reload tab', tabId),
      } } : {}),
      hostCapable: args.hostCapable,
    });
    registrationRef.current = registration;
    return () => {
      registration.dispose();
      registrationRef.current = null;
    };
    // Re-register only when the surface id, host capability or tabs change; the
    // live snapshots are kept current by the two update effects below.
  }, [surfaceId, args.hostCapable, tabbed]);

  useEffect(() => {
    registrationRef.current?.update(screenSnapshot);
  }, [screenSnapshot]);

  useEffect(() => {
    registrationRef.current?.updateChrome(chromeSnapshot);
  }, [chromeSnapshot]);

  // Stand in for the Wall's port→pane correlation: when the URL is loopback,
  // publish (or clear) a match for its port so the chip renders.
  const port = loopbackPort(args.url);
  useEffect(() => {
    if (port == null) return;
    const label = args.devServerLabel.trim();
    setDevServerResolution(port, label ? { paneId: 'term-dev', fallbackTitle: label } : null);
  }, [port, args.devServerLabel]);

  useEffect(() => {
    if (args.flash) flashSurface(surfaceId);
  }, [surfaceId, args.flash]);

  const Header = args.tool ? ToolPaneHeader : SurfacePaneHeader;
  const toolParams = {
    surfaceType: 'tool', url: args.url, renderMode: args.renderMode, syncEngaged: args.syncEngaged,
    ...(args.toolTarget
      ? { command: `view ${args.toolTarget}`, toolName: 'viewer', toolKey: ['viewer', args.toolTarget], toolTarget: args.toolTarget }
      : { command: 'pnpm storybook', toolName: 'storybook', toolKey: ['storybook', '/Users/me/dormouse.open-folder'] }),
    ...(args.preview ? { toolPreview: true } : {}),
  };
  return (
    <ModeContext.Provider value="passthrough">
      <SelectedIdContext.Provider value={args.selected ? surfaceId : null}>
        <WindowFocusedContext.Provider value={true}>
          {/* No ZoomedIdContext provider: its `null` default is exactly this
              story's un-zoomed header. */}
          <WallActionsContext.Provider value={loggingActions}>
            <div style={{ width: args.width }}>
              {/* Preserve the compact 26px visual baseline for these isolated headers. */}
              <div className="bg-app-bg" style={{ height: 26 }}>
                <Header
                  id={surfaceId}
                  title={args.htmlTitle || hostPathDisplay(args.url)}
                  params={args.tool ? toolParams : undefined}
                />
              </div>
            </div>
          </WallActionsContext.Provider>
        </WindowFocusedContext.Provider>
      </SelectedIdContext.Provider>
    </ModeContext.Provider>
  );
}

const meta: Meta<typeof BrowserChromeStory> = {
  title: 'Components/BrowserChromeHeader',
  component: BrowserChromeStory,
  argTypes: {
    renderMode: { control: 'inline-radio', options: ['agent-browser-screencast', 'agent-browser-popout', 'iframe'] },
    syncEngaged: { control: 'boolean' },
    url: { control: 'text' },
    htmlTitle: { control: 'text' },
    paneKey: { control: 'select', options: ['', 'default', 'storybook'] },
    devServerLabel: { control: 'text' },
    hostCapable: { control: 'boolean' },
    width: { control: { type: 'range', min: 80, max: 900, step: 10 } },
    selected: { control: 'boolean' },
    flash: { control: 'boolean', if: { arg: 'tool', truthy: false } },
    tool: { control: 'boolean' },
    toolTarget: { control: 'text', if: { arg: 'tool' } },
    dirty: { control: 'inline-radio', options: ['unknown', 'clean', 'dirty'], if: { arg: 'tool' } },
    preview: { control: 'boolean', if: { arg: 'tool' } },
  },
  args: {
    renderMode: 'agent-browser-screencast',
    syncEngaged: true,
    url: 'http://localhost:5173/app',
    htmlTitle: 'Vite + React',
    paneKey: 'storybook',
    devServerLabel: 'pnpm dev',
    hostCapable: true,
    width: 620,
    tool: false,
    toolTarget: '',
    dirty: 'unknown',
    preview: false,
    selected: true,
    flash: false,
  },
};

export default meta;
type Story = StoryObj<typeof BrowserChromeStory>;

/** Everything on at once: key badge + URL + dev-server chip + nav. */
export const Playground: Story = {};

/** Pop-out render mode — same agent-browser, relaunched as a native OS window;
 *  the far-left chip becomes the open-window glyph. (The pane body is a stub
 *  while the window is up, but the header chrome stays live.) */
export const Popout: Story = {
  args: { renderMode: 'agent-browser-popout' },
};

/** Embed (iframe) render mode — the unified chrome is identical to screencast,
 *  but the far-left chip becomes the frame-corners glyph. Same URL/nav/dev-server
 *  header; only the chip + body renderer differ. */
export const Embed: Story = {
  args: { renderMode: 'iframe' },
};

/** Fixed viewport — robot + picture-in-picture, even if its dimensions happen
 *  to match the pane at this instant. */
export const FixedSize: Story = {
  args: { syncEngaged: false },
};

/** No --key badge, no dev-server match — the bare host+path case. */
export const RawSession: Story = {
  args: { paneKey: '', devServerLabel: '', url: 'https://example.com/docs' },
};

/** Narrow header: the splits collapse first (≤420px), then nav (≤360px); the
 *  zoom/minimize/kill group rides on. */
export const Narrow: Story = {
  args: { width: 340 },
};

/** A pane `dor webview` reused, on the inactive palette: its header flashes
 *  twice, outside the page a pane webview paints over. */
export const Reused: Story = { args: { flash: true, selected: false } };

/** A serving Tool: Display, then Terminal Context, then its name — no
 *  navigation, dev-server chip, or address. */
export const Tool: Story = { args: { tool: true } };

/** Below 356px a Tool's splits go. */
export const NarrowTool: Story = { args: { tool: true, width: 240 } };

/** Below 161px Display goes too; Terminal Context stays. */
export const TinyTool: Story = { args: { tool: true, width: 150 } };

/** Below 125px minimize/kill go; zoom and Terminal Context are the last
 *  controls the header keeps. */
export const SmallestTool: Story = { args: { tool: true, width: 110 } };

export const DirtyTool: Story = { args: { tool: true, dirty: 'dirty' } };
// Clean and unknown render the same chrome; the tri-state is pinned by tool-state.test.ts.
export const CleanTool: Story = { args: { tool: true, dirty: 'clean' } };
// Every boundary reserves the dot, so it moves no control.
export const NarrowDirtyTool: Story = { args: { tool: true, dirty: 'dirty', width: 125 } };

/** A serving Tool in the Workspace's preview slot, named after its file. */
export const PreviewTool: Story = { args: { tool: true, preview: true, toolTarget: '/Users/me/project/README.md', renderMode: 'iframe' } };
