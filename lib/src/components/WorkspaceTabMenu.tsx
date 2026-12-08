import { RowMenu, type RowMenuItem } from './RowMenu';
import { workspaceTabElement } from './workspace-tab-elements';
import { nameWorkspace, pinWorkspace, requestWorkspaceClose, requestWorkspaceRename, workspaceCloseRefusal } from './wall/workspace-lifecycle';
import { writeTextToClipboard } from '../lib/clipboard-write';
import { closeWorkspaceMenu, type WorkspaceMenu } from '../lib/workspace-ui-store';
import { type WorkspaceMeta } from '../lib/workspace-store';
import type { WorkspaceId } from '../lib/session-types';

/** Fixed for the anchor's start/end flip; a long id truncates. */
const MENU_WIDTH_PX = 224;

/** The tab's activation button, which a keyboard-opened menu hands focus back
 *  to. Looked up by id: pinning moves the tab into the other group, which
 *  remounts it. */
function tabButton(id: WorkspaceId): HTMLElement | null {
  return workspaceTabElement(id)?.querySelector<HTMLElement>('button') ?? null;
}

/**
 * A Workspace tab's context menu (`docs/specs/layout.md` → "Workspace tabs").
 * Every row runs an existing Workspace verb, so a gesture here and the matching
 * `dor workspace` command take one path. Opened from the store
 * (`openWorkspaceMenu`), which also dismisses it whenever a rename,
 * confirmation, close, or move starts.
 */
export function WorkspaceTabMenu({
  menu,
  workspace,
  onMoveToNewWindow,
  onlyWorkspace,
}: {
  menu: WorkspaceMenu;
  workspace: WorkspaceMeta;
  /** The host's tear-out into a new window; absent on a host with one window. */
  onMoveToNewWindow?: (id: WorkspaceId) => void;
  /** A window's only Workspace never tears out: that would rebuild the same
   *  window under a new label. */
  onlyWorkspace: boolean;
}) {
  const { id } = workspace;
  const pinned = !!workspace.pinned;
  const items: RowMenuItem[] = [
    { key: 'rename', label: 'Rename', restoresFocus: false, run: () => requestWorkspaceRename(id) },
    {
      key: 'auto-name',
      label: 'Use automatic name',
      disabledReason: workspace.nameIsAuto ? 'The name is already automatic' : undefined,
      run: () => { nameWorkspace(id, null); },
    },
    { key: 'pin', label: pinned ? 'Unpin' : 'Pin right', run: () => { pinWorkspace(id, !pinned); } },
    { key: 'copy-id', label: 'Copy id', hint: id, run: () => { void writeTextToClipboard(id); } },
    ...(onMoveToNewWindow
      ? [{
          key: 'new-window',
          label: 'Move to new window',
          disabledReason: onlyWorkspace ? 'The only Workspace in this window' : undefined,
          run: () => onMoveToNewWindow(id),
        }]
      : []),
    {
      key: 'close',
      label: 'Close',
      separatorBefore: true,
      disabledReason: workspaceCloseRefusal(id) ?? undefined,
      run: () => requestWorkspaceClose(id),
    },
  ];

  return (
    <RowMenu
      anchor={workspaceTabElement(id)}
      widthPx={MENU_WIDTH_PX}
      items={items}
      onClose={closeWorkspaceMenu}
      focusReturn={menu.keyboard ? () => tabButton(id) : undefined}
      rowAttribute="data-workspace-menu-item"
      label={`${workspace.name} actions`}
      data-workspace-menu-for={id}
    />
  );
}
