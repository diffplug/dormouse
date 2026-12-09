import { RowMenu, type RowMenuItem } from './RowMenu';
import { workspaceTabElement } from './workspace-tab-elements';
import { nameWorkspace, pinWorkspaceAsSidebar, requestWorkspaceClose, requestWorkspaceRename, workspaceCloseRefusal, workspaceMoveRefusal, workspaceSidebarRefusal } from './wall/workspace-lifecycle';
import { writeTextToClipboard } from '../lib/clipboard-write';
import { closeWorkspaceMenu, type WorkspaceMenu } from '../lib/workspace-ui-store';
import { isSidebarWorkspace, type WorkspaceMeta } from '../lib/workspace-store';
import type { WorkspaceId } from '../lib/session-types';

/** Fixed for the anchor's start/end flip; a long id truncates. */
const MENU_WIDTH_PX = 224;

/**
 * A Workspace tab's context menu (`docs/specs/layout.md` → "Workspace tabs").
 * Every row runs an existing Workspace verb, so a gesture here and the matching
 * `dor workspace` command take one path; pinning the sidebar has none. Opened
 * from the store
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
  const isSidebar = isSidebarWorkspace(id);
  const items: RowMenuItem[] = [
    { key: 'rename', label: 'Rename', restoresFocus: false, run: () => requestWorkspaceRename(id) },
    {
      key: 'auto-name',
      label: 'Use automatic name',
      disabledReason: workspace.nameIsAuto ? 'The name is already automatic' : undefined,
      run: () => { nameWorkspace(id, null); },
    },
    {
      key: 'sidebar',
      label: isSidebar ? 'Unpin sidebar' : 'Pin as sidebar',
      disabledReason: workspaceSidebarRefusal(id, !isSidebar) ?? undefined,
      run: () => { pinWorkspaceAsSidebar(id, !isSidebar); },
    },
    { key: 'copy-id', label: 'Copy id', hint: id, run: () => { void writeTextToClipboard(id); } },
    ...(onMoveToNewWindow
      ? [{
          key: 'new-window',
          label: 'Move to new window',
          disabledReason: onlyWorkspace ? 'The only Workspace in this window' : workspaceMoveRefusal(id) ?? undefined,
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
      // A keyboard-opened menu hands focus back to the tab's activation button.
      focusReturn={menu.keyboard ? () => workspaceTabElement(id)?.querySelector<HTMLElement>('button') ?? null : undefined}
      rowAttribute="data-workspace-menu-item"
      label={`${workspace.name} actions`}
      data-workspace-menu-for={id}
    />
  );
}
