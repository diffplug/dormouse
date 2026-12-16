import { RowMenu, type RowMenuItem } from './RowMenu';
import { workspaceTabElement } from './workspace-tab-elements';
import { nameWorkspace, ONLY_WORKSPACE_REFUSAL, requestWorkspaceClose, requestWorkspaceRename, toggleSidebar, toggleSidebarPin, workspaceCloseRefusal, workspaceMoveRefusal, workspaceSidebarRefusal } from './wall/workspace-lifecycle';
import { writeTextToClipboard } from '../lib/clipboard-write';
import { closeWorkspaceMenu, type WorkspaceMenu } from '../lib/workspace-ui-store';
import { getWorkspacesSnapshot, moveWorkspace, showWorkspace, type WorkspaceMeta } from '../lib/workspace-store';
import type { WorkspaceId } from '../lib/session-types';

/** Fixed for the anchor's start/end flip; a long id truncates. */
const MENU_WIDTH_PX = 224;
/** Why the sidebar's own tab never reorders (`docs/specs/layout.md` → "Sidebar"). */
const SIDEBAR_REORDER_REFUSAL = 'The sidebar always leads';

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
  onActivate,
}: {
  menu: WorkspaceMenu;
  workspace: WorkspaceMeta;
  /** The host's tear-out into a new window; absent on a host with one window. */
  onMoveToNewWindow?: (id: WorkspaceId) => void;
  /** A window's only Workspace never tears out: that would rebuild the same
   *  window under a new label. */
  onlyWorkspace: boolean;
  /** The strip's activation, as a click on a tab. */
  onActivate: (id: WorkspaceId) => void;
}) {
  const { id } = workspace;
  const { sidebar, workspaces, mainId, activeId } = getWorkspacesSnapshot();
  const isSidebar = sidebar?.id === id;
  // The main tabs' ends: the store keeps the sidebar ahead of them.
  const index = workspaces.findIndex((entry) => entry.id === id);
  const first = sidebar ? 1 : 0;
  const last = workspaces.length - 1;
  // Hiding the main tab shows the first other one instead, as no Workspace's
  // tab leaves the strip while it is on screen. A keyboard in the sidebar stays
  // there, as when pinning the main Workspace.
  const shown = mainId === id;
  const successor = workspaces[index === first ? first + 1 : first];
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
      disabledReason: workspaceSidebarRefusal(id) ?? undefined,
      run: () => { toggleSidebarPin(id); },
    },
    { key: 'copy-id', label: 'Copy id', hint: id, run: () => { void writeTextToClipboard(id); } },
    {
      key: 'first',
      label: 'Reorder to first',
      separatorBefore: true,
      shortcut: { key: 'ArrowLeft', glyph: '←' },
      disabledReason: isSidebar ? SIDEBAR_REORDER_REFUSAL : index === first ? 'Already first' : undefined,
      run: () => { moveWorkspace(id, first); },
    },
    {
      // Last in the strip, which is the end of "N more…" once tabs overflow.
      key: 'hide',
      label: 'Hide and move to last',
      shortcut: { key: 'h', glyph: 'h' },
      disabledReason: isSidebar ? SIDEBAR_REORDER_REFUSAL
        : first === last ? 'The only tab'
        : index === last && !shown ? 'Already last' : undefined,
      run: () => {
        moveWorkspace(id, last);
        if (!shown || !successor) return;
        if (activeId === mainId) onActivate(successor.id);
        else showWorkspace(successor.id);
      },
    },
    ...(onMoveToNewWindow
      ? [{
          key: 'new-window',
          label: 'Move to new window',
          disabledReason: onlyWorkspace ? ONLY_WORKSPACE_REFUSAL : workspaceMoveRefusal(id) ?? undefined,
          run: () => onMoveToNewWindow(id),
        }]
      : []),
    {
      separatorBefore: true,
      // The sidebar never closes, so its last row is its tab's toggle.
      ...(isSidebar
        ? { key: 'collapse', label: sidebar.collapsed ? 'Expand sidebar' : 'Collapse sidebar', run: toggleSidebar }
        : { key: 'close', label: 'Close', disabledReason: workspaceCloseRefusal(id) ?? undefined, run: () => requestWorkspaceClose(id) }),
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
