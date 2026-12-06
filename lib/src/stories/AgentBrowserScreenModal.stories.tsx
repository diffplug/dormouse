import { useMemo } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { AgentBrowserScreenModal } from '../components/wall/AgentBrowserScreenModal';
import type { ChromeSnapshot, RenderMode, ScreenController, ScreenSnapshot } from '../components/wall/agent-browser-screen';

interface StoryArgs {
  /** Render backend: anything but a screencast hides the Resolution section. */
  renderMode: RenderMode;
  /** Whether the host can pop out (adds `agent-browser-popout` and `playwright-popout` to the offered render modes). */
  canPopOut: boolean;
  /** Browser CSS viewport + inferred DPR. */
  vpW: number;
  vpH: number;
  vpDpr: number;
  syncEngaged: boolean;
  /** false ⇒ host can't drive the viewport ⇒ a note replaces Resolution. */
  hostCapable: boolean;
  /** The page's URL; an https page refuses the iframe embed. */
  url?: string;
}

// A standalone controller backed by fixed snapshots — no registry, no live
// updates. `snapshot()` and `chrome()` must return stable references for
// useSyncExternalStore, so both are memoised per args.
function useMockController(args: StoryArgs): ScreenController {
  return useMemo<ScreenController>(() => {
    const url = args.url ?? 'http://localhost:5173/';
    const chrome: ChromeSnapshot = { url, displayUrl: url.replace(/^https?:\/\//, ''), title: 'Vite + React', key: null };
    const snapshot: ScreenSnapshot = {
      renderMode: args.renderMode,
      viewport: { w: args.vpW, h: args.vpH, dpr: args.vpDpr },
      syncEngaged: args.syncEngaged,
    };
    return {
      id: 'surface:3',
      subscribe: () => () => {},
      snapshot: () => snapshot,
      subscribeChrome: () => () => {},
      chrome: () => chrome,
      tabs: null,
      urlEditor: null,
      chromeActions: {
        navigate: (url) => console.log('[story] navigate', url),
        back: () => console.log('[story] back'),
        forward: () => console.log('[story] forward'),
        reload: () => console.log('[story] reload'),
      },
      hostCapable: args.hostCapable,
      renderModes: ['agent-browser-screencast', ...(args.canPopOut ? ['agent-browser-popout' as const] : []), 'playwright-screencast', ...(args.canPopOut ? ['playwright-popout' as const] : []), 'iframe'],
      actions: {
        engageSync: () => console.log('[story] engageSync'),
        applyViewportSetting: async (setting) => console.log('[story] applyViewportSetting', setting),
        openModal: () => {},
        setRenderMode: (mode) => console.log('[story] setRenderMode', mode),
      },
    };
  }, [args.renderMode, args.vpW, args.vpH, args.vpDpr, args.syncEngaged, args.hostCapable, args.canPopOut, args.url]);
}

function AgentBrowserScreenModalStory(args: StoryArgs) {
  const controller = useMockController(args);
  return (
    <div className="relative h-[560px] w-[760px] overflow-hidden rounded bg-app-bg font-mono text-terminal-fg">
      <div className="p-4 text-sm text-muted">agent-browser surface — click its display icons to open this.</div>
      <AgentBrowserScreenModal controller={controller} label="surface:3" onClose={() => console.log('[story] close')} />
    </div>
  );
}

const meta: Meta<typeof AgentBrowserScreenModalStory> = {
  title: 'Modals/AgentBrowserScreenModal',
  component: AgentBrowserScreenModalStory,
  argTypes: {
    renderMode: { control: 'inline-radio', options: ['agent-browser-screencast', 'agent-browser-popout', 'playwright-screencast', 'playwright-popout', 'iframe'] },
    canPopOut: { control: 'boolean' },
    vpW: { control: 'number' },
    vpH: { control: 'number' },
    vpDpr: { control: 'number' },
    syncEngaged: { control: 'boolean' },
    hostCapable: { control: 'boolean' },
  },
  // Defaults shared by every story (each story overrides the viewport knobs);
  // a swap-capable, pop-out-capable surface so both new affordances show.
  args: {
    renderMode: 'agent-browser-screencast',
    canPopOut: true,
  },
};

export default meta;
type Story = StoryObj<typeof AgentBrowserScreenModalStory>;

// Synced ⇒ marks Resize with pane.
export const Synced: Story = {
  args: {
    vpW: 980, vpH: 560, vpDpr: 2,
    syncEngaged: true,
    hostCapable: true,
  },
};

// Scaled (an external `set viewport` took over) ⇒ marks Custom, its fields
// prefilled with the live browser dims.
export const ScaledCustom: Story = {
  args: {
    vpW: 1280, vpH: 720, vpDpr: 1,
    syncEngaged: false,
    hostCapable: true,
  },
};

// Host can't drive the viewport ⇒ a note points the user at
// `dor agent-browser set …` instead of Resolution.
export const HostIncapable: Story = {
  args: {
    vpW: 1280, vpH: 720, vpDpr: 1,
    syncEngaged: false,
    hostCapable: false,
  },
};

// Pop-out render mode: same agent-browser as a native OS window, marked
// current; no Resolution (the window owns its own size).
export const Popout: Story = {
  args: {
    renderMode: 'agent-browser-popout',
    vpW: 980, vpH: 560, vpDpr: 2,
    syncEngaged: true,
    hostCapable: true,
  },
};

// Embed (iframe) render mode, marked current; no Resolution (the iframe
// renders at the pane size).
export const EmbedRender: Story = {
  args: {
    renderMode: 'iframe',
    vpW: 980, vpH: 560, vpDpr: 2,
    syncEngaged: true,
    hostCapable: true,
  },
};

// Host can't pop out (e.g. the web host) ⇒ no popout row for either provider;
// the rest renumber by position.
export const NoPopOut: Story = {
  args: {
    canPopOut: false,
    vpW: 980, vpH: 560, vpDpr: 2,
    syncEngaged: true,
    hostCapable: true,
  },
};

// An https page: the embed row keeps its number but is inert, saying why.
export const EmbedRefused: Story = {
  args: {
    url: 'https://example.com/account',
    vpW: 980, vpH: 560, vpDpr: 2,
    syncEngaged: true,
    hostCapable: true,
  },
};
