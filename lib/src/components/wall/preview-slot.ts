/**
 * The Workspace's preview slots (`docs/specs/dor-tool.md` -> Preview slot): at
 * most one Tool Surface per key per Workspace whose params carry the mark,
 * `toolPreview` — `true` on the unkeyed slot, the key on a keyed one — which a
 * preview retargets in place. The launch orchestration lives in
 * `use-dor-control.ts`; this module holds its param reads, its decision order,
 * the retarget's leaf commit, and the one pin path.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { getToolDirtySnapshot, subscribeToToolDirty } from '../../lib/tool-dirty-store';
import type { ToolKeyScope } from '../../lib/platform/tool-types';
import {
  isPreviewSlotFor,
  isPreviewSlotParams,
  isToolParams,
  previewSlotKeyFromParams,
  TOOL_IDENTITY_PARAMS,
  toolKeysEqual,
  toolScopeFromParams,
  type ToolIdentityParams,
} from './browser-surface';
import { stringParam } from './dor-control-shared';
import { becomeToolMeta, type LathWallEngine } from './lath-wall-engine';
import type { LeafMeta } from './lath-wall-store';
import { retireToolRun } from './use-tool-serving';
import { clearHoldLapse } from '../../lib/tool-run-hold';

/** The canonical path an `open` or a `$TARGET` gave this Tool, if any. */
function toolTargetFromParams(params: unknown): string | undefined {
  return stringParam((params as { toolTarget?: unknown } | null | undefined)?.toolTarget);
}

/** A resolved Tool, as a launch compares it with a Surface's params. */
interface ResolvedTool { scope?: ToolKeyScope; name?: string; run: string | readonly string[] }

/** Whether a Tool Surface was launched from this resolved Tool: the same scope,
 *  name, and run, arguments included. Its target is compared separately. */
function runsSameTool(params: unknown, tool: ResolvedTool): boolean {
  if (!isToolParams(params) || toolScopeFromParams(params) !== tool.scope || params.toolName !== tool.name) return false;
  if (typeof tool.run === 'string') return params.toolArgv === undefined && params.command === tool.run;
  return toolKeysEqual(params.toolArgv, tool.run);
}

/** What a Tool launch does about the preview slots, in the decision order of
 *  `docs/specs/dor-tool.md` -> Preview slot. */
type PreviewSlotDecision =
  /** Answer with this Surface as it stands, revealed — focus-neutrally when
   *  `quiet` — pinning it first when `pin`. */
  | { kind: 'existing'; id: string; quiet: boolean; pin: boolean }
  /** Run the resolved Tool in the slot in place: `rerun` when it is already
   *  the slot's Tool and target, whose command is not running; `own` when the
   *  slot is the caller's own keyed slot, answered before its interrupt. */
  | { kind: 'retarget'; id: string; rerun: boolean; own: boolean }
  /** Place the launch as usual, after pinning `pin` — the caller's own slot,
   *  whose `dor` awaiting the answer is never interrupted. */
  | { kind: 'place'; pin: string | null };

/** A marked slot as a launch reads it; `live` while its command runs. */
export interface PreviewSlotState { id: string; params: unknown; live: boolean }

export function decidePreviewSlot(launch: {
  preview: boolean;
  /** The preview's slot key; undefined for the unkeyed slot. */
  slotKey?: string;
  fresh: boolean;
  callerId: string | undefined;
  tool: ResolvedTool;
  /** The canonical path the lookup resolved (`ToolLookupResult` `target`);
   *  undefined for a named Tool, whose arguments stand for it. */
  target: string | undefined;
  /** A pinned Tool with this launch's key; read only when the slot might
   *  otherwise answer. */
  keyedMatch: () => { id: string } | null;
  /** Every marked slot in the Workspace, of any key. */
  slots: readonly PreviewSlotState[];
}): PreviewSlotDecision {
  const place = (pin: string | null = null): PreviewSlotDecision => ({ kind: 'place', pin });
  const retarget = (slot: PreviewSlotState, rerun: boolean): PreviewSlotDecision =>
    ({ kind: 'retarget', id: slot.id, rerun, own: launch.preview && launch.slotKey !== undefined && slot.id === launch.callerId });
  /** Whether a slot shows this launch's target: its file, or for a named Tool
   *  without one, the Tool with these arguments. */
  const showsTarget = (slot: PreviewSlotState): boolean => launch.target !== undefined
    ? toolTargetFromParams(slot.params) === launch.target
    : toolTargetFromParams(slot.params) === undefined && runsSameTool(slot.params, launch.tool);
  /** The slot already given this Tool for this target: kept as it stands while
   *  its command runs, else re-run in place. */
  const showsLaunch = (slot: PreviewSlotState, pin: boolean): PreviewSlotDecision | null => {
    if (!runsSameTool(slot.params, launch.tool) || toolTargetFromParams(slot.params) !== launch.target) return null;
    return slot.live ? { kind: 'existing', id: slot.id, quiet: !pin, pin } : retarget(slot, true);
  };
  if (launch.preview) {
    // A pinned Tool already showing this file is revealed, never replaced.
    const pinned = launch.keyedMatch();
    if (pinned) return { kind: 'existing', id: pinned.id, quiet: true, pin: false };
    const slot = launch.slots.find(candidate => isPreviewSlotFor(candidate.params, launch.slotKey));
    if (!slot) return place();
    const shown = showsLaunch(slot, false);
    if (shown) return shown;
    // A request from the unkeyed slot's own Session (a viewer shown in it)
    // keeps the slot: pinned, it is where the new slot splits from. Unsaved
    // changes pinned it already (`usePreviewSlotPin`). A keyed slot's own
    // Session retargets it, answered first.
    return slot.id === launch.callerId && launch.slotKey === undefined ? place(slot.id) : retarget(slot, false);
  }
  // Opening what a slot of any key shows keeps it (pin by open); `--fresh`
  // bypasses it, and an anonymous Tool shows nothing a slot could.
  if (launch.fresh || (launch.target === undefined && launch.tool.name === undefined)) return place();
  const slot = launch.slots.find(showsTarget);
  if (!slot) return place();
  // A pinned Tool with the resolved key is the keyed reuse that follows,
  // leaving the slot untouched.
  if (launch.keyedMatch()) return place();
  // From the slot's own Session, pinned, it is an ordinary keyed Tool for the
  // reuse that follows, which never interrupts the `dor` asking.
  if (slot.id === launch.callerId) return place(slot.id);
  // The slot's own Tool is pinned; another Tool for the same file replaces
  // the slot's, then pins it.
  return showsLaunch(slot, true) ?? retarget(slot, false);
}

/**
 * A retarget's leaf commit: retire the Surface's previous run and make it the
 * resolved Tool in one leaf write, keeping its directory, a user rename, and
 * the mark — unless `pin` is given, which the write then goes through. The
 * caller has interrupted the old command; it reveals and types the new one.
 */
export function retargetToolLeaf(
  lath: LathWallEngine,
  id: string,
  tool: { title: string; identity: ToolIdentityParams },
  pin?: PreviewSlotPin['pin'],
): void {
  retireToolRun(lath, id);
  // The old Tool's lapse, if any, speaks for no run of the new one.
  clearHoldLapse(id);
  const meta = lath.getMeta(id);
  if (!meta) return;
  // A failed navigation's banner was about the document being replaced, and
  // a held rehydrate about the run being retired.
  const kept = Object.fromEntries(Object.entries(meta.params ?? {})
    .filter(([name]) => !TOOL_IDENTITY_PARAMS.has(name) && name !== 'toolNavigationError' && name !== 'toolRehydrate'));
  const next = becomeToolMeta(meta, tool.title, { ...kept, ...tool.identity });
  if (pin) pin(id, next);
  else lath.store.setMeta(id, next);
}

export interface PreviewSlotPin {
  /** Clear the mark, leaving an ordinary Tool that keeps its key. Every pin —
   *  by open, by unsaved state, by a header double-click — goes through here. A
   *  retarget passes the leaf it writes, which is written without the mark. */
  pin: (id: string, next?: LeafMeta) => void;
  /** Pin every marked Surface of `key` but a new `slot`, closing or not, so
   *  the Workspace keeps one slot per key whatever becomes of a close in flight. */
  pinOthers: (slot: string, key: string | undefined) => void;
  /** The slot of `key` this Wall pinned last; runtime only, never persisted. */
  lastPinned: (key: string | undefined) => string | null;
}

/** Pinning for one Wall, including the immediate pin on an unsaved-changes
 *  report. The dirty store is renderer-global; only this Wall's leaves match. */
export function usePreviewSlotPin(lath: LathWallEngine): PreviewSlotPin {
  // The unkeyed slot's under '', which no key is.
  const lastPinnedByKey = useRef(new Map<string, string>());
  const pin = useCallback((id: string, next?: LeafMeta) => {
    const meta = next ?? lath.getMeta(id);
    if (!meta?.params || (!next && !isPreviewSlotParams(meta.params))) return;
    const key = previewSlotKeyFromParams(meta.params) ?? '';
    const { toolPreview: _toolPreview, ...params } = meta.params;
    lath.store.setMeta(id, { ...meta, params });
    lastPinnedByKey.current.set(key, id);
  }, [lath]);
  const pinOthers = useCallback((slot: string, key: string | undefined) => {
    // A snapshot is immutable: each pin commits a new one.
    for (const [id, meta] of lath.store.getSnapshot().leafMeta) {
      if (id !== slot && isPreviewSlotFor(meta.params, key)) pin(id);
    }
  }, [lath, pin]);
  const lastPinned = useCallback((key: string | undefined) => lastPinnedByKey.current.get(key ?? '') ?? null, []);
  useEffect(() => {
    const pinDirty = () => {
      for (const [id, dirty] of getToolDirtySnapshot()) if (dirty) pin(id);
    };
    pinDirty();
    return subscribeToToolDirty(pinDirty);
  }, [pin]);
  return useMemo(() => ({ pin, pinOthers, lastPinned }), [pin, pinOthers, lastPinned]);
}
