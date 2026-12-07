import { useState, useSyncExternalStore } from 'react';
import type { WorkspaceId } from '../../lib/session-types';
import { getWorkspacesSnapshot, subscribeToWorkspaces } from '../../lib/workspace-store';
import { getWorkspaceSurfacesSnapshot, subscribeToWorkspaceSurfaces } from '../../lib/workspace-surfaces';
import { getOtherWindowWorkspaces, subscribeToOtherWindowWorkspaces } from '../../lib/other-window-workspaces';
import { requestSurfaceMove, requestSurfaceMoveToWindow, surfaceMoveRefusal } from './surface-move';
import { getWallHandle } from './wall-handles';
import { ContextAction, ContextChoices, type ContextChoice } from './TerminalContextView';
import { CONTEXT_KEYS, Mnemonic } from './context-keys';

/** With other Windows open, each Window's Workspaces sit under its own heading. */
export function MoveWorkspaceAction({ id, sourceId }: { id: string; sourceId: WorkspaceId }) {
  const { workspaces } = useSyncExternalStore(subscribeToWorkspaces, getWorkspacesSnapshot);
  const otherWindows = useSyncExternalStore(subscribeToOtherWindowWorkspaces, getOtherWindowWorkspaces);
  // Membership decides whether New workspace is offered.
  useSyncExternalStore(subscribeToWorkspaceSurfaces, getWorkspaceSurfacesSnapshot);
  const [choosing, setChoosing] = useState(false);
  const source = getWallHandle(sourceId);
  const newRefusal = surfaceMoveRefusal(source, { new: true }) ?? undefined;
  const elsewhereRefusal = surfaceMoveRefusal(source, { new: true }, true) ?? undefined;
  const here = otherWindows.length ? 'This window' : undefined;
  const choices: ContextChoice[] = [
    ...workspaces.filter(workspace => workspace.id !== sourceId).map(workspace => {
      const why = surfaceMoveRefusal(source, { workspace: workspace.id }) ?? undefined;
      return { text: `${workspace.id} — ${workspace.name}`, label: why, disabled: !!why, group: here, onChoose: () => requestSurfaceMove(id, { workspace: workspace.id }) };
    }),
    { text: 'New workspace', key: 'n', label: newRefusal, disabled: !!newRefusal, group: here, onChoose: () => requestSurfaceMove(id, { new: true }) },
    ...otherWindows.flatMap(other => other.workspaces.map(workspace => ({
      text: `${workspace.id} — ${workspace.name}`, label: elsewhereRefusal, disabled: !!elsewhereRefusal, group: `window:${other.window}`,
      onChoose: () => requestSurfaceMoveToWindow(id, other.window, workspace.id),
    }))),
  ];
  return <>
    <ContextAction label="Move to workspace" shortcut={CONTEXT_KEYS.move} keyInLabel onClick={() => setChoosing(true)}><Mnemonic text="move to workspace…" k={CONTEXT_KEYS.move} /></ContextAction>
    {choosing && <ContextChoices label="Move to workspace" choices={choices} onClose={() => setChoosing(false)} />}
  </>;
}
