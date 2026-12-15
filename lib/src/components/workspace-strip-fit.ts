import type { WorkspaceId } from '../lib/session-types';

/**
 * Which main tabs the strip shows at their natural widths, the rest going behind
 * its "N more…" control (`docs/specs/layout.md` → "Workspace tabs"). Every
 * width is a tab's own, and `gap` follows each item, so `room` is what the tabs
 * and the control may take together.
 *
 * The tabs that fit lead in store order. A `pinned` tab past them takes the
 * last places, pushing tabs out until it fits, so it shows last; one wider than
 * the room shows anyway and the strip clips it. Returns the hidden ids in store
 * order.
 */
export function fitWorkspaceTabs({ ids, widths, room, gap, moreWidth, pinned }: {
  ids: readonly WorkspaceId[];
  widths: ReadonlyMap<WorkspaceId, number>;
  room: number;
  gap: number;
  moreWidth: number;
  pinned: ReadonlySet<WorkspaceId>;
}): WorkspaceId[] {
  const cost = (id: WorkspaceId) => (widths.get(id) ?? 0) + gap;
  if (ids.reduce((total, id) => total + cost(id), 0) <= room) return [];
  const budget = room - moreWidth - gap;
  const visible: WorkspaceId[] = [];
  let used = 0;
  let index = 0;
  for (; index < ids.length && used + cost(ids[index]) <= budget; index += 1) {
    visible.push(ids[index]);
    used += cost(ids[index]);
  }
  for (const id of ids.slice(index)) {
    if (!pinned.has(id)) continue;
    while (visible.length > 0 && used + cost(id) > budget && !pinned.has(visible[visible.length - 1])) {
      used -= cost(visible.pop()!);
    }
    visible.push(id);
    used += cost(id);
  }
  const shown = new Set(visible);
  return ids.filter((id) => !shown.has(id));
}
