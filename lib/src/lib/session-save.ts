import { isToolKeyScope, isToolRender } from './platform/tool-types';
import { validToolSlot } from '@dor-tools/api/osc';
import { isBrowserViewportSetting } from 'dor-lib-common/browser-viewports';
import { normalizeAlertDeliveryOverrides, type AlertDeliveryOverrides } from './alert-delivery-model';
import type { PlatformAdapter } from './platform/types';
import { browserPersistedPane, isToolCommandArgv, PERSISTED_SESSION_VERSION, readPersistedSession, toPersistedAlertState, type PersistedDoor, type PersistedPane, type PersistedSession, type PersistedToolMetadata, type PersistedSurfaceType } from './session-types';
import { getActivity, getInheritableCwd, getLivePersistedAlertState, getTerminalPaneState, isUntouched } from './terminal-registry';
import { UNNAMED_PANEL_TITLE } from './terminal-state';
import { isToolReaped } from './tool-reap-store';
import { readToolLaunch, readToolOrigin } from './platform/tool-types';

function previousPaneMap(previous: PersistedSession | null): Map<string, PersistedPane> {
  if (!previous) return new Map();
  return new Map(previous.panes.map((pane) => [pane.id, pane]));
}

export interface SavePaneInput {
  id: string;
  title: string;
  surfaceType?: PersistedSurfaceType;
  params?: Record<string, unknown>;
}

/** What one save may skip. See `SessionFlushRequest.probeCwd`. */
export interface SaveOptions {
  alertDelivery?: AlertDeliveryOverrides;
  /** Re-read each terminal pane's cwd from the host. Defaults to true; `false`
   *  keeps what the previous record held, else the reported local directory. */
  probeCwd?: boolean;
}

/**
 * Every terminal pane's cwd, in one host round trip where the adapter can do
 * that. `null` means the caller asked not to probe at all, so each pane keeps
 * its previous value.
 */
async function probeCwds(
  platform: PlatformAdapter,
  ids: string[],
  probe: boolean,
): Promise<Record<string, string | null> | null> {
  if (!probe || ids.length === 0) return null;
  if (platform.getCwds) return platform.getCwds(ids);
  const answers = await Promise.all(ids.map((id) => platform.getCwd(id)));
  const cwds: Record<string, string | null> = {};
  ids.forEach((id, index) => { cwds[id] = answers[index]; });
  return cwds;
}

/** The Surfaces whose cwd a save probes: every non-browser pane and Door. */
export function cwdSurfaceIds(panes: SavePaneInput[], doors: PersistedDoor[]): string[] {
  const probed = new Map<string, boolean>();
  for (const pane of panes) probed.set(pane.id, pane.surfaceType !== 'browser' && toolLaunchCwd(pane.surfaceType, pane.params) === undefined);
  for (const door of doors) probed.set(door.id, door.component !== 'browser' && toolLaunchCwd(door.component, door.params) === undefined);
  return [...probed].filter(([, probe]) => probe).map(([id]) => id);
}

/** A Tool restarts where the host launched it, never where its terminal last
 *  reported or wandered to: that directory is where its command runs. */
function toolLaunchCwd(kind: string | undefined, params: Record<string, unknown> | undefined): string | undefined {
  return kind === 'tool' && typeof params?.cwd === 'string' ? params.cwd : undefined;
}

/**
 * Build one Workspace's `PersistedSession` from its live panes and Doors.
 *
 * Exported for the transfer verb, which needs the record WITHOUT publishing it:
 * the Workspace is leaving this Window, so its record belongs in the payload
 * rather than in this Window's aggregator
 * (`prepareWorkspaceTransfer` in `lib/src/components/wall/workspace-transfer.ts`).
 */
export async function buildPersistedSession(
  platform: PlatformAdapter,
  panes: SavePaneInput[],
  doors: PersistedDoor[] = [],
  // The native Lath persisted layout (docs/specs/tiling-engine.md → "Persistence").
  // The only layout Dormouse writes.
  lathLayout?: unknown,
  previous?: PersistedSession | null,
  options: SaveOptions = {},
): Promise<PersistedSession> {
  // One probe for the whole set: a terminal pane's cwd is the only field here
  // that costs a host round trip.
  const cwds = await probeCwds(platform, cwdSurfaceIds(panes, doors), options.probeCwd !== false);
  return assemblePersistedSession(panes, doors, lathLayout, previous, cwds, options.alertDelivery);
}

/**
 * `buildPersistedSession` past its probe, synchronously: `cwds` null keeps each
 * terminal's previous cwd, else its reported local directory. A Surface move publishes both Workspaces with no
 * await between ownership change and publication.
 */
export function assemblePersistedSession(
  panes: SavePaneInput[],
  doors: PersistedDoor[],
  lathLayout: unknown,
  previous: PersistedSession | null | undefined,
  cwds: Record<string, string | null> | null,
  alertDeliveryOverrides?: AlertDeliveryOverrides,
): PersistedSession {
  const previousPanes = previousPaneMap(previous ?? null);
  const allPanes = new Map<string, { id: string; title: string; surfaceType: PersistedSurfaceType; params?: Record<string, unknown> }>();
  for (const pane of panes) {
    allPanes.set(pane.id, {
      id: pane.id,
      title: pane.surfaceType === 'tool' ? persistedToolTitle(pane.id) : persistedVisiblePaneTitle(pane.title),
      surfaceType: pane.surfaceType ?? 'terminal',
      params: pane.params,
    });
  }
  const persistedDoors = doors.map((door) => ({
    ...door,
    title: persistedDoorTitle(door.id, door.title, door.component),
  }));
  for (const item of persistedDoors) {
    // A Door's component is the leaf's kind: a minimized tool must persist as
    // 'tool', or its row round-trips as a plain terminal.
    const doorSurfaceType = item.component === 'browser' || item.component === 'tool'
      ? item.component
      : 'terminal';
    allPanes.set(item.id, { id: item.id, title: item.title, surfaceType: doorSurfaceType, params: item.params });
  }

  const persisted: PersistedPane[] = [...allPanes.values()].map((pane) => {
    const previousPane = previousPanes.get(pane.id);
    if (pane.surfaceType === 'browser') {
      // The activity store already holds this surface's TODO; persist it as the
      // alert blob, projected to the persisted fields.
      const activity = getActivity(pane.id);
      return browserPersistedPane(pane, activity.todo ? toPersistedAlertState(activity) : null);
    }

    const liveAlert = getLivePersistedAlertState(pane.id);
    const launchCwd = toolLaunchCwd(pane.surfaceType, pane.params);
    const terminalPane: PersistedPane = {
      id: pane.id,
      title: pane.title,
      // The probe answers nothing on Windows; the shell's own report then does.
      // A save that skipped the probe keeps the previous record first: without
      // shell integration the report is only the spawn directory.
      cwd: launchCwd ?? (cwds ? cwds[pane.id] ?? getInheritableCwd(pane.id) ?? previousPane?.cwd
        : previousPane?.cwd ?? getInheritableCwd(pane.id)) ?? null,
      untouched: isUntouched(pane.id),
      alert: liveAlert ?? previousPane?.alert ?? null,
    };
    if (pane.surfaceType !== 'tool') return terminalPane;
    const command = toolCommandFromParams(pane.params) ?? previousPane?.command;
    const metadata = toolMetadataFromParams(pane.params) ?? previousPane?.tool;
    const tool = metadata && withReapedMark(metadata, isToolReaped(pane.id));
    return {
      ...terminalPane,
      surfaceType: 'tool',
      ...(command ? { command } : {}),
      ...(tool ? { tool } : {}),
    };
  });
  const alertDelivery = normalizeAlertDeliveryOverrides(alertDeliveryOverrides ?? previous?.alertDelivery);
  return {
    version: PERSISTED_SESSION_VERSION,
    ...(Object.keys(alertDelivery).length ? { alertDelivery } : {}),
    panes: persisted,
    doors: persistedDoors,
    ...(lathLayout !== undefined ? { lathLayout } : {}),
  };
}

// Every input read here needs a dirty trigger in use-session-persistence.ts;
// the unconditional flushes + store-level compare only bound the staleness.
/** Save into the platform's own slot. A Workspace publishes through its
 *  aggregator record instead, behind the ownership-revision fence. */
export async function saveSession(
  platform: PlatformAdapter,
  panes: SavePaneInput[],
  doors: PersistedDoor[] = [],
  lathLayout?: unknown,
  options: SaveOptions = {},
): Promise<void> {
  const previous = readPersistedSession(platform.getState());
  const session = await buildPersistedSession(platform, panes, doors, lathLayout, previous, options);
  platform.saveState(session);
}

/** The command a tool Surface was given, or null when it has none yet — what
 *  persistence records and what a dedupe match re-runs. */
export function toolCommandFromParams(params: Record<string, unknown> | undefined): string | null {
  const command = params?.command;
  return typeof command === 'string' && command.trim() ? command : null;
}

/** The live reaped mark, never the payload, which stays in memory
 *  (`docs/specs/dor-tool.md` -> Reaping). */
function withReapedMark(tool: PersistedToolMetadata, reaped: boolean): PersistedToolMetadata {
  if ((tool.reaped === true) === reaped) return tool;
  const next = { ...tool };
  delete next.reaped;
  return reaped ? { ...next, reaped: true } : next;
}

function toolMetadataFromParams(params: Record<string, unknown> | undefined): PersistedToolMetadata | null {
  if (!params) return null;
  const name = typeof params.toolName === 'string' && params.toolName ? params.toolName : undefined;
  const render = isToolRender(params.toolRender) ? params.toolRender : 'iframe';
  const port = params.toolPort === 'auto' ? 'auto' : 'announced';
  const key = Array.isArray(params.toolKey) && params.toolKey.every((part) => typeof part === 'string')
    ? params.toolKey as string[]
    : undefined;
  const argv = isToolCommandArgv(params.toolArgv) ? [...params.toolArgv] : undefined;
  const origin = readToolOrigin(params.toolOrigin);
  const launch = readToolLaunch(params.toolLaunch);
  return {
    ...(argv ? { argv } : {}), ...(name ? { name } : {}), ...(isToolKeyScope(params.toolScope) ? { scope: params.toolScope } : {}),
    render, port, ...(key ? { key } : {}), ...(isBrowserViewportSetting(params.browserViewport) ? { viewport: params.browserViewport } : {}),
    ...(params.toolPreview === true ? { preview: true as const } : {}),
    ...(validToolSlot(params.toolPreview) ? { previewSlot: params.toolPreview } : {}),
    ...(typeof params.toolTarget === 'string' ? { target: params.toolTarget } : {}),
    ...(origin ? { origin } : {}),
    ...(launch ? { launch } : {}),
  };
}

function persistedVisiblePaneTitle(title: string): string {
  const trimmed = title.trim();
  return trimmed || UNNAMED_PANEL_TITLE;
}

function persistedDoorTitle(id: string, fallback: string, component: string | undefined): string {
  if (component === 'tool') return persistedToolTitle(id);
  const userTitle = getTerminalPaneState(id).titleCandidates.user?.title.trim();
  if (userTitle) return userTitle;
  return component && component !== 'terminal' ? persistedVisiblePaneTitle(fallback) : UNNAMED_PANEL_TITLE;
}

/** Only a user's rename of a Tool persists: a restored title is a user title,
 *  and the URL its browser layer last showed would hide the title its program
 *  announces again when it reruns. */
function persistedToolTitle(id: string): string {
  return getTerminalPaneState(id).titleCandidates.user?.title.trim() || UNNAMED_PANEL_TITLE;
}
