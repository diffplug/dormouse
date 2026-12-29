import type { WorkspaceId } from './session-types';

/**
 * Which Surfaces belong to which Workspace, published by every mounted Wall on
 * each Lath commit (`docs/specs/layout.md` → "Workspaces"). The Activity store is
 * module-global and spans every Workspace, so this membership map is what turns it
 * into a per-Workspace projection (`computeWorkspaceUnion` in
 * `lib/src/lib/workspace-union.ts`).
 */

type Membership = ReadonlyMap<WorkspaceId, readonly string[]>;

let membership: Membership = new Map();
const listeners = new Set<() => void>();

function emit(next: Membership): void {
  membership = next;
  listeners.forEach((listener) => listener());
}

/** Publish a Workspace's member Surfaces (panes ∪ doors). Element-wise equal input
 *  is dropped, so a Wall may call this on every commit without waking the strip. */
export function setWorkspaceSurfaces(workspaceId: WorkspaceId, surfaceIds: readonly string[]): void {
  const old = membership.get(workspaceId);
  if (old?.length === surfaceIds.length && old.every((id, i) => id === surfaceIds[i])) return;
  emit(new Map(membership).set(workspaceId, [...surfaceIds]));
}

/** Drop a Workspace's membership entirely (its Wall is gone). */
export function clearWorkspaceSurfaces(workspaceId: WorkspaceId): void {
  if (!membership.has(workspaceId)) return;
  const next = new Map(membership);
  next.delete(workspaceId);
  emit(next);
}

/** Whether any mounted Workspace holds `surfaceId`, a pane or a Door of any kind. */
export function isWorkspaceSurface(surfaceId: string): boolean {
  for (const ids of membership.values()) if (ids.includes(surfaceId)) return true;
  return false;
}

/** Stable snapshot reference (changes only on mutation) for `useSyncExternalStore`. */
export function getWorkspaceSurfacesSnapshot(): Membership {
  return membership;
}

export function subscribeToWorkspaceSurfaces(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Forget every Workspace's membership (tests). */
export function resetWorkspaceSurfaces(): void {
  if (membership.size === 0) return;
  emit(new Map());
}
