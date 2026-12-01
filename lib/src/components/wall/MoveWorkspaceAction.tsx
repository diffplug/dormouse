import { useSyncExternalStore } from 'react';
import { CaretDownIcon } from '@phosphor-icons/react';
import type { WorkspaceId } from '../../lib/session-types';
import { getWorkspacesSnapshot, subscribeToWorkspaces } from '../../lib/workspace-store';
import { getWorkspaceSurfacesSnapshot, subscribeToWorkspaceSurfaces } from '../../lib/workspace-surfaces';
import { getOtherWindowWorkspaces, subscribeToOtherWindowWorkspaces } from '../../lib/other-window-workspaces';
import { requestSurfaceMove, requestSurfaceMoveToWindow, surfaceMoveRefusal } from './surface-move';
import { getWallHandle } from './wall-handles';
import { ContextSelectAction } from './TerminalContextView';
import { CONTEXT_KEYS, Mnemonic } from './context-keys';

/** With other Windows open, each Window's Workspaces sit under its own header. */
export function MoveWorkspaceAction({ id, sourceId }: { id: string; sourceId: WorkspaceId }) {
  const { workspaces } = useSyncExternalStore(subscribeToWorkspaces, getWorkspacesSnapshot);
  const otherWindows = useSyncExternalStore(subscribeToOtherWindowWorkspaces, getOtherWindowWorkspaces);
  // Membership decides whether New workspace is offered.
  useSyncExternalStore(subscribeToWorkspaceSurfaces, getWorkspaceSurfacesSnapshot);
  const source = getWallHandle(sourceId);
  const refusal = (destination: { workspace: WorkspaceId } | { new: true }) => surfaceMoveRefusal(source, destination) ?? undefined;
  const newRefusal = refusal({ new: true });
  const elsewhereRefusal = surfaceMoveRefusal(source, { new: true }, true) ?? undefined;
  const here = <>
    {workspaces.filter(workspace => workspace.id !== sourceId).map(workspace => {
      const why = refusal({ workspace: workspace.id });
      return <option key={workspace.id} value={workspace.id} disabled={!!why} title={why}>{workspace.id} — {workspace.name}</option>;
    })}
    <option value="+" data-choice-key="n" disabled={!!newRefusal} title={newRefusal}>New workspace</option>
  </>;
  return <ContextSelectAction label="Move to workspace" shortcut={CONTEXT_KEYS.move}
    face={<><Mnemonic text="move to workspace…" k={CONTEXT_KEYS.move} /><CaretDownIcon size={10} weight="fill" /></>}
    onChoose={value => {
      // Another Window's option is `<label> <workspace id>`; neither holds a space.
      const space = value.indexOf(' ');
      if (space > 0) requestSurfaceMoveToWindow(id, value.slice(0, space), value.slice(space + 1));
      else if (value === '+') requestSurfaceMove(id, { new: true });
      else if (value) requestSurfaceMove(id, { workspace: value });
    }}>
    {otherWindows.length === 0 ? here : <>
      <optgroup label="This window">{here}</optgroup>
      {otherWindows.map(other => <optgroup key={other.window} label={`window:${other.window}`}>
        {other.workspaces.map(workspace => <option key={workspace.id} value={`${other.window} ${workspace.id}`} disabled={!!elsewhereRefusal} title={elsewhereRefusal}>
          {workspace.id} — {workspace.name}
        </option>)}
      </optgroup>)}
    </>}
  </ContextSelectAction>;
}
