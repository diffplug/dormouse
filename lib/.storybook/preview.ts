import './snapshot-clock';
import type { Preview } from '@storybook/react';
import { useEffect, useLayoutEffect, StrictMode } from 'react';
import { createElement } from 'react';
import './preview.css';
import { initPlatform, type FakeScenario } from '../src/lib/platform';
import {
  applyAlertSettingsFromHost,
  clearTerminalActivity,
  disposeAllSessions,
  getActivity,
  getActivitySnapshot,
  getTerminalInstance,
  getTerminalPaneStateSnapshot,
  setTerminalActivity,
  removeTerminalPaneState,
  resetPushDevices,
  resetTerminalPaneState,
  setPushDevices,
  type ActivityState,
  type AlertSettings,
  type PushDevicesState,
  type TerminalPaneState,
} from '../src/lib/terminal-registry';
import { createAlertEpisode } from '../src/lib/alert-episode';
import { computeDynamicPalette } from '../src/lib/themes/dynamic-palette';
import {
  clearAllAlertSpeechStates,
  setAlertSpeechState,
  type AlertSpeechState,
} from '../src/lib/alert-speech-state';
import { SNAPSHOT_EDITOR_FONT_FAMILY, VSCODE_THEMES, VSCODE_THEME_TYPES } from './themes';
import {
  makeStubBurrowLink,
  type PrimedBurrow,
} from '../src/host/remote/test-burrow-link';
import { makeStubAgentSkills, makeStubManagedVoicePort, makeStubUpdatesPort } from '../src/lib/platform/test-ports';
import type { AgentSkillStatus } from '../src/lib/platform/types';
import { resetAgentSkills } from '../src/lib/agent-skills-store';
import { cfg } from '../src/cfg';
import type { DormouseTheme } from '../src/lib/themes';
import { clearPersistedShellSelection, seedShellStore } from '../src/lib/shell-store';
import type { ShellEntry } from '../src/lib/shell-defaults';
import { getWorkspacesSnapshot, resetWorkspaces, setWorkspaces, type WorkspaceMeta, type WorkspaceSidebar } from '../src/lib/workspace-store';
import { resetWorkspaceSurfaces, setWorkspaceSurfaces } from '../src/lib/workspace-surfaces';
import { resetWorkspaceUi } from '../src/lib/workspace-ui-store';
import { resetSurfaceIdPool } from '../src/lib/surface-ids';
import { ALARM_UPSELL_SHOWN_AT_KEY } from '../src/lib/alarm-upsell';

/** `parameters.primedWorkspaces`: the Window a Workspace story renders. */
interface PrimedWorkspaces {
  workspaces: WorkspaceMeta[];
  /** Defaults to the first. */
  activeId?: string;
  /** A pinned sidebar, and the main Workspace beside it (`docs/specs/layout.md` → "Sidebar"). */
  sidebar?: WorkspaceSidebar;
  mainId?: string;
  /** Member Surface ids per Workspace id, for the union indicators. */
  membership?: Record<string, string[]>;
}

/** Written during render, not in the effect below: the strip and the Window read
 *  the Workspace store on their FIRST render, so priming a frame later would
 *  paint the default single Workspace first. Re-applied only when it differs, so
 *  a re-render never notifies a subscriber mid-render. */
function applyPrimedWorkspaces(primed: PrimedWorkspaces | undefined): void {
  if (!primed) return;
  const current = getWorkspacesSnapshot();
  const activeId = primed.activeId ?? primed.workspaces[0]?.id;
  const same = current.activeId === activeId
    && current.sidebar?.id === primed.sidebar?.id && current.sidebar?.collapsed === primed.sidebar?.collapsed
    && current.workspaces.length === primed.workspaces.length
    && current.workspaces.every((ws, i) => ws.id === primed.workspaces[i].id && ws.name === primed.workspaces[i].name);
  if (same) return;
  setWorkspaces({ workspaces: primed.workspaces, activeId, mainId: primed.mainId, sidebar: primed.sidebar ?? null });
  resetWorkspaceSurfaces();
  for (const [id, surfaceIds] of Object.entries(primed.membership ?? {})) {
    setWorkspaceSurfaces(id, surfaceIds);
  }
}

/** Fallback for one frame when the renderer is not painting (see `afterFrame`).
 *  Matches `paintFrame()` in `settle-terminals.ts`: long enough that a slow-but-real
 *  frame still wins the race, so the fallback only ever covers a renderer that is
 *  not painting at all. */
const FRAME_FALLBACK_MS = 100;

// Initialize fake platform once at module scope
const fakePlatform = initPlatform('fake');

/** A Selfie render of the built Storybook, which sets `__SELFIE_RENDER__`
 *  before any story code loads. It must render deterministically. */
const visualSnapshot = (globalThis as { __SELFIE_RENDER__?: boolean }).__SELFIE_RENDER__ === true;

// Pin animations at T=0 for deterministic snapshots.
if (visualSnapshot) {
  cfg.marchingAnts.paused = true;
  cfg.alert.ringingPaused = true;
  // A blinking cursor is captured on-or-off depending on the frame; freeze it to a
  // stable solid block so the terminal contributes no non-determinism.
  cfg.terminal.cursorBlink = false;
  // Keep terminals on the DOM renderer. WebGL paints into a <canvas>, which
  // snapshots as an opaque bitmap and varies with the GPU/driver the runner
  // happens to get; styled spans diff deterministically.
  cfg.terminal.webglRenderer = false;
  // Snap pane splits/restores to their final geometry instead of tweening. A
  // mid-tween split resizes panes through many transient widths, and xterm's DOM
  // renderer can latch a frame where a pane is still narrow — freezing its last
  // line clipped (`user@dormouse:~$` → `user@do`) even after the layout settles.
  // Instant geometry removes that race at the source.
  cfg.layout.animate = false;
  // Let the illegal-rename warning stand. It normally removes itself three
  // seconds after it appears, which a play function cannot outrun: whether it is
  // still on screen at capture time depends on how loaded the runner is.
  cfg.overlays.warningAutoDismissMs = 0;
  cfg.overlays.tooltipDelayMs = 0;
  // One kill-confirm letter rather than a random one per prompt.
  cfg.killConfirm.char = 'q';
  // Zero every CSS transition. Unlike the keyframe animations above, each of
  // which has a static substitute, transitions are started by state that lands
  // AFTER first paint — the primed-state decorator applies two rAFs in, which
  // kicks off the header palette's `transition-colors` crossfade — so a capture
  // can land mid-tween. Only the duration is overridden, so the resting
  // appearance is unchanged; it is simply reached on the first frame. An author
  // `!important` outranks even inline transition declarations (the selection ring's
  // unfocus-saturate fade), so a snapshot showing such a fade already finished
  // is expected, not a regression.
  const snapshotStyles = document.createElement('style');
  snapshotStyles.textContent =
    '*, *::before, *::after { transition-duration: 0s !important; transition-delay: 0s !important; }' +
    // A spinner (the status slot's, the context's "opening…") is captured at
    // whatever angle the frame lands on; at rest it is upright.
    '.animate-spin { animation: none !important; }' +
    // The founding plan's glint and sparkles loop forever; at rest the glint
    // holds its starting angle and the sparkles are whole.
    '.founding-glow, .founding-twinkle { animation: none !important; }' +
    // xterm's custom scrollbar auto-reveals after input, focus, or resize and
    // fades on a timer. Its visibility at capture time says nothing about the
    // story. Hide only its paint; retain the scrollable element and its layout.
    '.xterm .xterm-scrollable-element > .xterm-scrollbar { visibility: hidden !important; }';
  document.head.appendChild(snapshotStyles);
}

// Collect all CSS variable names across all themes for cleanup
const ALL_THEME_VARS = new Set(
  Object.values(VSCODE_THEMES).flatMap((theme) => Object.keys(theme)),
);

const DYNAMIC_PALETTE_VARS = [
  '--color-door-bg',
  '--color-door-fg',
  '--color-focus-ring',
  '--color-alarm-vs-header-active',
  '--color-alarm-vs-header-inactive',
  '--color-alarm-vs-door',
  '--color-alarm-vs-terminal',
] as const;
// Falls back to the first bundled theme, so a renamed or removed bundle cannot
// leave stories without theme vars.
const PREFERRED_STORYBOOK_THEME = 'Light (Visual Studio)';
const FIRST_STORYBOOK_THEME = Object.keys(VSCODE_THEMES)[0] ?? '';
const DEFAULT_STORYBOOK_THEME = VSCODE_THEMES[PREFERRED_STORYBOOK_THEME]
  ? PREFERRED_STORYBOOK_THEME
  : FIRST_STORYBOOK_THEME;

function setStylePropertyIfChanged(
  style: CSSStyleDeclaration,
  name: string,
  value: string,
) {
  if (style.getPropertyValue(name) === value) return;
  style.setProperty(name, value);
}

function removeStylePropertyIfPresent(style: CSSStyleDeclaration, name: string) {
  if (!style.getPropertyValue(name)) return;
  style.removeProperty(name);
}

function publishDynamicPalette(body: HTMLElement, ctx: CanvasRenderingContext2D) {
  const dynamicPalette = computeDynamicPalette(getComputedStyle(body), ctx);

  for (const key of DYNAMIC_PALETTE_VARS) {
    const value = dynamicPalette[key];
    if (value) setStylePropertyIfChanged(body.style, key, value);
    else removeStylePropertyIfPresent(body.style, key);
  }
}

function applyStorybookTheme(themeName: string) {
  const theme = VSCODE_THEMES[themeName];
  const themeType = VSCODE_THEME_TYPES[themeName];
  const root = document.documentElement;
  const body = document.body;

  // Clear all theme variables first to prevent stale values from previous theme.
  // Storybook writes both root and body: root simulates VSCode's host globals,
  // body matches applyTheme(), which is what standalone/website use.
  for (const key of ALL_THEME_VARS) {
    removeStylePropertyIfPresent(root.style, key);
    removeStylePropertyIfPresent(body.style, key);
  }
  for (const key of DYNAMIC_PALETTE_VARS) {
    removeStylePropertyIfPresent(body.style, key);
  }

  if (theme) {
    for (const [key, value] of Object.entries(theme)) {
      const resolvedValue = visualSnapshot && key === '--vscode-editor-font-family'
        ? SNAPSHOT_EDITOR_FONT_FAMILY
        : value;
      root.style.setProperty(key, resolvedValue);
      body.style.setProperty(key, resolvedValue);
    }
  }

  body.classList.toggle('vscode-light', themeType === 'light');
  body.classList.toggle('vscode-dark', themeType !== 'light');

  const ctx = document.createElement('canvas').getContext('2d');
  if (ctx) publishDynamicPalette(body, ctx);
}

function resolveStorybookTheme(requestedThemeName: string | undefined) {
  if (requestedThemeName && VSCODE_THEMES[requestedThemeName]) {
    return requestedThemeName;
  }
  return DEFAULT_STORYBOOK_THEME;
}

/**
 * Prime one Session's Activity as its host would publish it: ringing always
 * carries an episode. An id already ringing keeps its own, so a re-prime does
 * not restart the arrival burst.
 */
function primeActivity(id: string, state: Partial<ActivityState>): void {
  const current = getActivity(id);
  const next = { ...current, ...state };
  const episode = next.status !== 'ALERT_RINGING'
    ? null
    : state.episode ?? (current.status === 'ALERT_RINGING' ? current.episode : null) ?? createAlertEpisode();
  setTerminalActivity(id, { ...next, episode });
}

/** The agents the last story primed, so a re-render keeps the stub and its installs. */
let lastPrimedAgentSkills: AgentSkillStatus[] | undefined;

const preview: Preview = {
  parameters: {
    layout: 'fullscreen',
  },
  globalTypes: {
    theme: {
      description: 'VSCode theme simulation',
      toolbar: {
        title: 'Theme',
        icon: 'paintbrush',
        items: Object.keys(VSCODE_THEMES),
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: {
    theme: DEFAULT_STORYBOOK_THEME,
  },
  decorators: [
    // Exercise React StrictMode (dev double-invoke) so story-rendered components
    // get the same correctness checks as the app entries (lib web + standalone).
    (Story) => createElement(StrictMode, null, createElement(Story)),
    // Theme switcher: inject --vscode-* CSS variables
    (Story, context) => {
      const requestedThemeName = context.globals.theme as string | undefined;
      const themeName = resolveStorybookTheme(requestedThemeName);

      applyStorybookTheme(themeName);
      useLayoutEffect(() => {
        applyStorybookTheme(themeName);

        const ctx = document.createElement('canvas').getContext('2d');
        if (!ctx) return;

        const update = () => publishDynamicPalette(document.body, ctx);
        const observer = new MutationObserver(update);
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
        observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
        update();

        return () => observer.disconnect();
      }, [themeName]);

      // Force remount on theme change so terminals pick up new colors
      return createElement('div', { key: themeName, style: { display: 'flex', flexDirection: 'column' as const, height: '100vh' } }, createElement(Story));
    },
    // FakePty: set scenario from parameters, clean up on unmount
    (Story, context) => {
      const scenario = (context.parameters?.fakePty as { scenario?: FakeScenario })?.scenario;
      const primedSessionState = context.parameters?.primedSessionState as
        | {
            byId?: Record<string, Partial<ActivityState>>;
            byIndex?: Partial<ActivityState>[];
          }
        | undefined;
      const primedTerminalState = context.parameters?.primedTerminalState as
        | {
            byId?: Record<string, Partial<TerminalPaneState>>;
          }
        | undefined;
      const primedAlertSettings = context.parameters?.primedAlertSettings as
        | Partial<AlertSettings>
        | undefined;
      const primedPushDevices = context.parameters?.primedPushDevices as
        | PushDevicesState
        | undefined;
      const primedAlertSpeech = context.parameters?.primedAlertSpeech as
        | Record<string, AlertSpeechState>
        | undefined;
      const platform = fakePlatform;

      if (scenario) platform.setDefaultScenario(scenario);
      else platform.clearDefaultScenario();

      // The platform fields below are read during render, so they are applied
      // here rather than in the effect below with the rest of the primed state.

      // The VS Code host owns the theme, which is how the Settings dialog
      // decides to hide its Theme row (docs/specs/theme.md). Absent resets to
      // undefined so it cannot leak into the next story.
      platform.hostOwnsTheme = context.parameters?.hostOwnsTheme === true || undefined;

      // Likewise for shell selection: VS Code's native QuickPick owns it, which
      // is how the Settings dialog decides to hide its Shell row.
      platform.hostOwnsShells = context.parameters?.hostOwnsShells === true || undefined;

      // And updates, which VS Code's Marketplace owns: Settings → Network then
      // names it instead of an update check.
      platform.hostOwnsUpdates = context.parameters?.hostOwnsUpdates === true || undefined;

      // The build stamp Settings → About reads — a global here, since
      // Storybook's bundle is built without the stamp's define
      // (`readBuildStamp` in lib/src/lib/build-info.ts). Absent reads as unstamped.
      (globalThis as { __DORMOUSE_BUILD__?: unknown }).__DORMOUSE_BUILD__ = context.parameters?.buildStamp;

      // The updater's port, which only Standalone's main window has: a story
      // about Settings → Network's update checks names the last successful
      // check (`null` for none), and every other story has no updater.
      const primedUpdates = context.parameters?.primedUpdates as
        | { checkedAt: number | null }
        | undefined;
      platform.updates = primedUpdates ? makeStubUpdatesPort(primedUpdates.checkedAt) : undefined;

      // Managed voice's port, with a token saved or not, and whether speak
      // last answered that the plan lapsed; absent is a build that offers none.
      const primedManagedVoice = context.parameters?.primedManagedVoice as
        | import('../src/lib/platform/managed-voice-types').ManagedVoiceStatus
        | undefined;
      platform.managedVoice = primedManagedVoice
        ? makeStubManagedVoicePort(primedManagedVoice.configured, primedManagedVoice.notEntitled, primedManagedVoice)
        : undefined;

      // And the same seam again for the Settings dialog's Remote control
      // section, which renders nothing without a Host service behind the
      // webview (`docs/specs/relay.md`). Absent is the honest default for a
      // fake platform, so only the stories about that section prime a stub.
      // Read during render like the fields above: the store reads `burrow`
      // when the section first subscribes, which is after this decorator's
      // render body and before any effect.
      const primedBurrow = context.parameters?.primedBurrow as
        | PrimedBurrow
        | undefined;
      platform.burrow = primedBurrow
        ? makeStubBurrowLink(primedBurrow)
        : undefined;

      // Agent skills, which only a desktop host reads: absent is a host
      // without them. The store keeps the last answer, so a story that primes
      // other agents than the one before forgets it here, during render, before
      // the Baseboard or Settings subscribes.
      const primedAgentSkills = context.parameters?.primedAgentSkills as AgentSkillStatus[] | undefined;
      if (primedAgentSkills !== lastPrimedAgentSkills) {
        lastPrimedAgentSkills = primedAgentSkills;
        platform.agentSkills = primedAgentSkills ? makeStubAgentSkills(primedAgentSkills) : undefined;
        resetAgentSkills();
      }

      // A picker story's selection must not change later stories' theme restore.
      window.localStorage.removeItem('dormouse:active-theme');
      // Nor may one story's alarm-toggle line spend the next one's day.
      window.localStorage.removeItem(ALARM_UPSELL_SHOWN_AT_KEY);

      // Installed themes normally arrive from OpenVSX and live in localStorage,
      // which every story shares — so a story that wants them names them, and
      // every other story clears them.
      const primedInstalledThemes = context.parameters?.primedInstalledThemes as
        | DormouseTheme[]
        | undefined;
      if (primedInstalledThemes?.length) {
        window.localStorage.setItem(
          'dormouse:installed-themes',
          JSON.stringify(primedInstalledThemes),
        );
      } else {
        window.localStorage.removeItem('dormouse:installed-themes');
      }

      // Shells are detected by the host at boot and seeded into a module store,
      // which no story runs — so a story that wants the Shell row names its
      // shells, and every other story empties the store (seeding nothing is what
      // emptying it is). Clear the persisted choice because localStorage is
      // shared like the themes above. An unchanged shell list intentionally
      // preserves the live choice across re-renders (and same-list stories) so
      // the render-time seed does not notify subscribers; `shell-store.ts`
      // documents that tradeoff.
      const primedShells = context.parameters?.primedShells as ShellEntry[] | undefined;
      clearPersistedShellSelection();
      seedShellStore(primedShells ?? []);

      // The Workspace model a strip / Window story renders, and the membership
      // its indicators project. Activity for those members is primed with the
      // rest below, two frames in.
      applyPrimedWorkspaces(context.parameters?.primedWorkspaces as PrimedWorkspaces | undefined);

      useEffect(() => {
        let cancelled = false;
        let raf = 0;
        let timer = 0;
        // Play functions gate on this marker (`waitForPrimedState`). Priming lands
        // two rAFs after mount, so a play function that acts on a fixed timer can
        // drive the pre-primed header — clicking a TODO pill that has not rendered
        // yet, or opening a dialog that then re-measures against different content.
        delete document.documentElement.dataset.storyPrimed;

        const applyPrimedState = () => {
          // Alarm settings (`docs/specs/alert.md` -> Alarm settings) leak between
          // stories the same way the rule set above does. No merge needed:
          // applyAlertSettingsFromHost normalizes, so a partial — or undefined —
          // resets every field it does not name.
          applyAlertSettingsFromHost(primedAlertSettings);
          // The push-device list is renderer-only derived state normally written
          // by the Burrow, which no story runs — so a story that wants the
          // Alarm dialog's device line names one, and every other story resets
          // to `no-burrow`.
          setPushDevices(primedPushDevices ?? { status: 'no-burrow', devices: [] });
          clearAllAlertSpeechStates();
          for (const [id, state] of Object.entries(primedAlertSpeech ?? {})) {
            setAlertSpeechState(id, state);
          }
          // Preserve host activity from terminals just spawned for this story;
          // clear only component fixtures that have no terminal behind them.
          for (const id of getActivitySnapshot().keys()) {
            if (!getTerminalInstance(id)) clearTerminalActivity(id);
          }
          for (const id of getTerminalPaneStateSnapshot().keys()) {
            removeTerminalPaneState(id);
          }

          for (const [id, state] of Object.entries(primedTerminalState?.byId ?? {})) {
            resetTerminalPaneState(id, state);
          }

          for (const [id, state] of Object.entries(primedSessionState?.byId ?? {})) {
            primeActivity(id, state);
          }

          const sessionIds = [...getActivitySnapshot().keys()];
          primedSessionState?.byIndex?.forEach((state, index) => {
            const id = sessionIds[index];
            if (id) {
              primeActivity(id, state);
            }
          });

          document.documentElement.dataset.storyPrimed = 'true';
        };

        // Two frames in, so the story's own mount effects (sessions created, panes
        // laid out) have run before `byIndex` reads the session order.
        //
        // Each frame is `rAF` OR a short timer, whichever comes first — never rAF
        // alone. A renderer that is not painting (a hidden or occluded tab, a
        // throttled background window) never fires rAF at all, which would leave
        // every primed story rendering its unprimed default: no TODO pill, no
        // notification, no alarm treatment. `settle-terminals.ts` holds the same
        // rule for the same reason.
        const afterFrame = (fn: () => void) => {
          let done = false;
          const run = () => {
            if (done || cancelled) return;
            done = true;
            fn();
          };
          raf = window.requestAnimationFrame(run);
          timer = window.setTimeout(run, FRAME_FALLBACK_MS);
        };
        afterFrame(() => afterFrame(applyPrimedState));

        return () => {
          cancelled = true;
          window.cancelAnimationFrame(raf);
          window.clearTimeout(timer);
          delete document.documentElement.dataset.storyPrimed;
          applyAlertSettingsFromHost(undefined);
          resetPushDevices();
          clearAllAlertSpeechStates();
          clearTerminalActivity();
          for (const id of getTerminalPaneStateSnapshot().keys()) {
            removeTerminalPaneState(id);
          }
          platform.clearDefaultScenario();
          disposeAllSessions();
          // Nor its Surface numbers: each story mints from `surface:1`, past its fixtures.
          resetSurfaceIdPool();
          // A story must not leak its Workspaces into the next one.
          resetWorkspaces();
          resetWorkspaceSurfaces();
          resetWorkspaceUi();
        };
      }, [platform, primedSessionState, primedTerminalState, primedAlertSettings, primedPushDevices, primedAlertSpeech]);

      return createElement(Story);
    },
  ],
};

export default preview;
