import { useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { hostShown, subscribeHostShown } from '../../lib/host-shown';
import { coveredByZoom, isSeenObserved, type SurfaceSightObserved } from '../../lib/surface-sight';
import { WorkspaceActiveContext, ZoomedIdContext } from './wall-context';

/**
 * Whether a Surface is actually on screen (`lib/src/lib/surface-sight.ts`): its
 * window — or VS Code webview — is shown, its Workspace is the visible one,
 * and its leaf is not **parked** (mounted but out of the tree,
 * docs/specs/tiling-engine.md → "Parked leaves"). Callers gate streaming work
 * on it so a hidden pane stops consuming resources while its daemon/session
 * stays alive. It ignores zoom, for chrome that stays visible in the zoom
 * margin.
 *
 * Pass the pane's `parked` prop; omitting it means "never parked", which is right for
 * any surface rendered outside LathHost.
 */
export function useSurfaceVisibility(parked = false): boolean {
  return isSeenObserved(useSurfaceSight(parked));
}

/** What `useSurfaceVisibility` judges by, as observed, for a caller that
 *  records why (the browser controller's debug ring); given the leaf `id`,
 *  also whether another leaf is zoomed over it. Keeps its identity until an
 *  input changes. */
export function useSurfaceSight(parked = false, id?: string): SurfaceSightObserved {
  const docVisible = useDocumentVisible();
  const workspaceActive = useContext(WorkspaceActiveContext);
  const zoomedId = useContext(ZoomedIdContext);
  const hostShownNow = useSyncExternalStore(subscribeHostShown, hostShown);
  const covered = id !== undefined && coveredByZoom(id, zoomedId);
  return useMemo(
    () => ({ docVisible, hostShown: hostShownNow, workspaceActive, parked, covered }),
    [docVisible, hostShownNow, workspaceActive, parked, covered],
  );
}

/** Whether this window, or VS Code webview, is shown: toast-style timers hold while it is not. */
export function useWindowShown(): boolean {
  const docVisible = useDocumentVisible();
  return useSyncExternalStore(subscribeHostShown, hostShown) && docVisible;
}

function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState<boolean>(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return visible;
}
