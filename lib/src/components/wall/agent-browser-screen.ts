/** Per-surface bridge from browser bodies to their separate header and modal;
 * see docs/specs/dor-browser.md → "Browser Chrome". */
import { useSyncExternalStore } from 'react';
import { parseRenderMode, type BrowserAutomationProvider, type SurfaceRenderMode } from 'dor-lib-common/browser-providers';
import type { BrowserViewportSetting } from 'dor-lib-common/browser-viewports';
import type { BrowserTabs } from './browser-tabs';

/** Canonical renderer values, one per provider presentation plus the embed
 *  (`dor-lib-common/src/browser-providers.ts`); defaulting belongs to
 *  `resolveRenderMode`. */
export type RenderMode = SurfaceRenderMode;

type ProviderAlias = BrowserAutomationProvider;

/** How an automated browser's human view is presented: resizing with the
 *  pane, at a fixed size, or popped out. */
export type BrowserView = 'resize' | 'fixed' | 'popout';
export const BROWSER_VIEWS: readonly BrowserView[] = ['resize', 'fixed', 'popout'];

/** Capability-first browser display identity shared by pane chrome, the Display
 *  modal, and minimized Doors: a provider's view, the embed, or the native
 *  webview. The automated modes always carry the robot; the second glyph
 *  describes the view. */
export type BrowserDisplayMode = 'iframe' | 'webview' | `${ProviderAlias}-${BrowserView}`;

/** `provider`'s display mode for `view`. */
export function displayModeFor(provider: BrowserAutomationProvider, view: BrowserView): BrowserDisplayMode {
  return `${provider}-${view}`;
}

/** The view a display mode presents, or an undriven renderer. */
export function displayView(mode: BrowserDisplayMode): BrowserView | 'iframe' | 'webview' {
  return mode === 'iframe' || mode === 'webview' ? mode : mode.slice(mode.lastIndexOf('-') + 1) as BrowserView;
}

export function browserDisplayMode(
  snapshot: Pick<ScreenSnapshot, 'renderMode' | 'syncEngaged'>,
): BrowserDisplayMode {
  const parsed = parseRenderMode(snapshot.renderMode);
  if (parsed.provider === null) return parsed.presentation;
  return displayModeFor(parsed.provider, parsed.presentation === 'popout' ? 'popout' : snapshot.syncEngaged ? 'resize' : 'fixed');
}

export interface ScreenSnapshot {
  /** The surface's current render backend, always supplied — only persisted
   *  params can lack one, and `resolveRenderMode` is the single place that
   *  answers for those. Together with `syncEngaged`, drives the surface's
   *  shared browser display identity. */
  renderMode: RenderMode;
  /** The browser's live CSS viewport + inferred device pixel ratio. */
  viewport: { w: number; h: number; dpr: number };
  syncEngaged: boolean;
}

export interface ScreenActions {
  /** Follow the pane pixel-for-pixel (Dormouse-side behavior, not native). */
  engageSync(): void;
  applyViewportSetting?(setting: BrowserViewportSetting): Promise<void>;
  /** Open the screen modal for this surface. */
  openModal(): void;
  /** Swap this surface's render backend in place, preserving the target
   *  (docs/specs/dor-browser.md → "Display Modal And Render Swaps"). This is
   *  the single entry point for every mode, including `popout` (relaunch headed
   *  — docs/specs/dor-browser.md → "Pop-Out"). With `url`, the Surface also
   *  goes there — a relaunch opens it, so no navigation races the relaunch.
   *  Absent until the swap is wired; the modal hides its Render section
   *  without it. */
  setRenderMode?(mode: RenderMode, opts?: { url?: string; viewport?: BrowserViewportSetting }): void;
}

/** What the browser-chrome header reads about the active tab
 *  (docs/specs/dor-browser.md → "Browser Chrome"). Updated on its
 *  own cadence (tab stream messages), separate from the screen snapshot which
 *  churns on resize. */
export interface ChromeSnapshot {
  /** Active tab's full URL — used to extract the loopback port + as a tooltip
   *  fallback. */
  url: string;
  /** Active tab's host+path (header primary text). */
  displayUrl: string;
  /** Active tab's HTML `<title>` (header tooltip), or null. */
  title: string | null;
  /** Managed `--key` for this surface, or null for raw `--session` / no key.
   *  The header shows a badge for non-`default` keys only. */
  key: string | null;
}

export interface ChromeActions {
  /** Native `open <url>` — navigate the active tab to a new URL. */
  navigate(url: string): void;
  /** Native `back` — move history back one entry (no-op at the start). */
  back(): void;
  /** Native `forward` — move history forward one entry (no-op at the end). */
  forward(): void;
  /** Native `reload` — reload the active tab. */
  reload(): void;
}

/** `snapshot()` and `chrome()` feed useSyncExternalStore, so each must return
 *  the same object until its own channel notifies; a fresh object per call
 *  loops React's render. `registerAgentBrowserScreen` builds the only
 *  production implementation. */
export interface ScreenController {
  readonly id: string;
  subscribe(listener: () => void): () => void;
  snapshot(): ScreenSnapshot;
  readonly actions: ScreenActions;
  /** Browser-chrome (URL / key) channel — separate subscription so
   *  tab updates don't churn the screen snapshot and vice versa. */
  subscribeChrome(listener: () => void): () => void;
  chrome(): ChromeSnapshot;
  readonly chromeActions: ChromeActions;
  /** The Surface's tabs, or null for a single-page renderer
   *  (docs/specs/dor-browser.md → "Tabs"). */
  readonly tabs: BrowserTabs | null;
  /** Whether the host can drive this Surface's browser (false ⇒ resizes inert). */
  readonly hostCapable: boolean;
  /** The render modes this Surface can take — the Display modal offers these
   *  (and the current mode) and nothing else. `offeredRenderModes` answers for
   *  a host and Surface kind. */
  readonly renderModes: readonly RenderMode[];
  readonly cwd?: string;
  readonly viewportSetting?: () => BrowserViewportSetting;
}

interface ScreenEntry {
  snapshot: ScreenSnapshot;
  listeners: Set<() => void>;
  chrome: ChromeSnapshot;
  chromeListeners: Set<() => void>;
  controller: ScreenController;
}

const registry = new Map<string, ScreenEntry>();
const presenceListeners = new Set<() => void>();
/** Told of every registration, renderer, and chrome change: what a page listing reads. */
const pageListeners = new Set<() => void>();

function emitPages(): void {
  for (const listener of pageListeners) listener();
}

function emitPresence(): void {
  for (const listener of presenceListeners) listener();
  emitPages();
}

export interface ScreenRegistration {
  /** Push a new snapshot; notifies subscribers. Callers should pass a fresh
   *  object only when something actually changed (the panel gates on flip /
   *  dim change to avoid thrashing the header per frame). */
  update(snapshot: ScreenSnapshot): void;
  /** Push a new browser-chrome snapshot (URL / key); notifies the
   *  chrome subscribers. Gated by the panel on its tab effects. */
  updateChrome(chrome: ChromeSnapshot): void;
  dispose(): void;
}

/** Register a surface's screen controller (panel mount). `actions` /
 *  `chromeActions` must be stable objects whose methods read the panel's
 *  current closures (e.g. via refs), so the controller never goes stale across
 *  panel re-renders. */
export function registerAgentBrowserScreen(
  id: string,
  init: {
    snapshot: ScreenSnapshot;
    actions: ScreenActions;
    chrome: ChromeSnapshot;
    chromeActions: ChromeActions;
    /** Absent: a single-page renderer. */
    tabs?: BrowserTabs;
    hostCapable: boolean;
    /** Absent: no render swap to offer. */
    renderModes?: readonly RenderMode[];
    cwd?: string;
    viewportSetting?: () => BrowserViewportSetting;
  },
): ScreenRegistration {
  const entry: ScreenEntry = {
    snapshot: init.snapshot,
    listeners: new Set(),
    chrome: init.chrome,
    chromeListeners: new Set(),
    controller: {
      id,
      subscribe(listener) {
        entry.listeners.add(listener);
        return () => entry.listeners.delete(listener);
      },
      snapshot: () => entry.snapshot,
      actions: init.actions,
      subscribeChrome(listener) {
        entry.chromeListeners.add(listener);
        return () => entry.chromeListeners.delete(listener);
      },
      chrome: () => entry.chrome,
      chromeActions: init.chromeActions,
      tabs: init.tabs ?? null,
      hostCapable: init.hostCapable,
      renderModes: init.renderModes ?? [],
      cwd: init.cwd,
      viewportSetting: init.viewportSetting,
    },
  };
  registry.set(id, entry);
  emitPresence();
  return {
    update(snapshot) {
      const swapped = snapshot.renderMode !== entry.snapshot.renderMode;
      entry.snapshot = snapshot;
      for (const listener of entry.listeners) listener();
      if (swapped && registry.get(id) === entry) emitPages();
    },
    updateChrome(chrome) {
      entry.chrome = chrome;
      for (const listener of entry.chromeListeners) listener();
      if (registry.get(id) === entry) emitPages();
    },
    dispose() {
      if (registry.get(id) === entry) {
        registry.delete(id);
        emitPresence();
      }
    },
  };
}

export function getAgentBrowserScreenController(id: string): ScreenController | null {
  return registry.get(id)?.controller ?? null;
}

/** Every registered controller, in registration order. */
export function listAgentBrowserScreenControllers(): ScreenController[] {
  return [...registry.values()].map((entry) => entry.controller);
}

/**
 * Hear of every change a listing of the pages could read: a controller
 * registered or gone, a renderer swapped, a URL or title moved.
 */
export function subscribeAgentBrowserScreenPages(listener: () => void): () => void {
  pageListeners.add(listener);
  return () => {
    pageListeners.delete(listener);
  };
}

export function subscribeAgentBrowserScreenPresence(listener: () => void): () => void {
  presenceListeners.add(listener);
  return () => {
    presenceListeners.delete(listener);
  };
}

// --- URL editor requests (a new tab hands its header the keyboard) ---

const urlEditListeners = new Map<string, Set<() => void>>();

/** Ask the Surface's header to open its URL editor, empty. */
export function requestBrowserUrlEdit(id: string): void {
  for (const listener of urlEditListeners.get(id) ?? []) listener();
}

export function subscribeBrowserUrlEdit(id: string, listener: () => void): () => void {
  let listeners = urlEditListeners.get(id);
  if (!listeners) urlEditListeners.set(id, listeners = new Set());
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size && urlEditListeners.get(id) === listeners) urlEditListeners.delete(id);
  };
}

// --- screen modal open state (one at a time) ---

let modalSurfaceId: string | null = null;
const modalListeners = new Set<() => void>();

function emitModalChange(): void {
  for (const listener of modalListeners) listener();
}

export function openAgentBrowserScreenModal(id: string): void {
  if (modalSurfaceId === id) return;
  modalSurfaceId = id;
  emitModalChange();
}

export function closeAgentBrowserScreenModal(): void {
  if (modalSurfaceId === null) return;
  modalSurfaceId = null;
  emitModalChange();
}

export function getOpenAgentBrowserScreenModalId(): string | null {
  return modalSurfaceId;
}

export function subscribeAgentBrowserScreenModal(listener: () => void): () => void {
  modalListeners.add(listener);
  return () => {
    modalListeners.delete(listener);
  };
}

// --- React hooks ---

/** The controller for a surface, or null if it isn't an agent-browser surface.
 *  Re-renders when controllers register/unregister (presence). */
export function useAgentBrowserScreenController(id: string): ScreenController | null {
  return useSyncExternalStore(
    subscribeAgentBrowserScreenPresence,
    () => getAgentBrowserScreenController(id),
  );
}

const NO_SUBSCRIBE = () => () => {};

/** A controller's live snapshot (render mode, sync, viewport), or null. Re-renders on
 *  every published snapshot for that controller. */
export function useAgentBrowserScreenSnapshot(controller: ScreenController | null): ScreenSnapshot | null {
  return useSyncExternalStore(
    controller ? controller.subscribe : NO_SUBSCRIBE,
    () => controller?.snapshot() ?? null,
  );
}

/** A controller's display identity alone, or null: re-renders only when it
 *  changes, never for a viewport change the snapshot also publishes. */
export function useAgentBrowserDisplayMode(controller: ScreenController | null): BrowserDisplayMode | null {
  return useSyncExternalStore(
    controller ? controller.subscribe : NO_SUBSCRIBE,
    () => { const snapshot = controller?.snapshot(); return snapshot ? browserDisplayMode(snapshot) : null; },
  );
}

/** A controller's live browser-chrome snapshot (URL / key), or
 *  null for a non-browser surface. Re-renders only on tab/status changes. */
export function useAgentBrowserChromeSnapshot(controller: ScreenController | null): ChromeSnapshot | null {
  return useSyncExternalStore(
    controller ? controller.subscribeChrome : NO_SUBSCRIBE,
    () => controller?.chrome() ?? null,
  );
}

/** The surface id whose screen modal is open, or null. */
export function useOpenAgentBrowserScreenModalId(): string | null {
  return useSyncExternalStore(subscribeAgentBrowserScreenModal, getOpenAgentBrowserScreenModalId);
}
