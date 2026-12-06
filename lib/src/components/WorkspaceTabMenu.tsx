import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { clsx } from 'clsx';
import { menuRowKey, MenuRowKey, OVERLAY_MAX_HEIGHT, POPUP_MENU_ITEM_CLASS, PopupButtonRow, portalToBody } from './design';
import { useAnchoredMenu, useCloseOnOutsideAndEscape } from './use-anchored-menu';
import { workspaceTabElement } from './workspace-tab-elements';
import { nameWorkspace, pinWorkspace, requestWorkspaceClose, requestWorkspaceRename, workspaceCloseRefusal } from './wall/workspace-lifecycle';
import { writeTextToClipboard } from '../lib/clipboard-write';
import { closeWorkspaceMenu, type WorkspaceMenu } from '../lib/workspace-ui-store';
import { type WorkspaceMeta } from '../lib/workspace-store';
import type { WorkspaceId } from '../lib/session-types';

/** Fixed for the anchor's start/end flip; a long id truncates. */
const MENU_WIDTH_PX = 224;

interface MenuItem {
  key: string;
  label: string;
  /** Shown muted at the row's end. */
  hint?: string;
  /** Why the row does nothing, which also makes it inert. */
  disabledReason?: string;
  separatorBefore?: boolean;
  /** False when the action puts focus somewhere itself (the rename editor). */
  restoresFocus?: boolean;
  run: () => void;
}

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
  const menuRef = useRef<HTMLDivElement | null>(null);
  // What a mouse-opened menu hands focus back to: whatever held it before.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  const anchorRef = useRef<HTMLElement | null>(workspaceTabElement(id));
  const restoreFocus = () => (menu.keyboard ? tabButton(id) : opener)?.focus({ preventScroll: true });
  // Under the tab, left edges aligned, or right edges where the menu would run
  // off the window's right (a pinned tab at the title bar's end).
  const { setTriggerEl, setMenuEl, menuStyle, onMenuKeyDown } = useAnchoredMenu(true, MENU_WIDTH_PX, {
    align: 'auto',
    onClose: () => {
      closeWorkspaceMenu();
      restoreFocus();
    },
  });
  useLayoutEffect(() => setTriggerEl(anchorRef.current), [setTriggerEl]);
  useCloseOnOutsideAndEscape(true, menuRef, closeWorkspaceMenu, { anchor: anchorRef });

  // Every row is always there, so its number never moves; one that does not
  // apply says why (`docs/specs/layout.md` → "Workspace tabs").
  const items: MenuItem[] = [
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

  const activate = (item: MenuItem) => {
    if (item.disabledReason) return;
    // Committed before focus returns, so a pinned tab's remount is in place.
    flushSync(() => {
      closeWorkspaceMenu();
      item.run();
    });
    if (item.restoresFocus !== false) restoreFocus();
  };

  return portalToBody(
    <PopupButtonRow
      ref={(element: HTMLDivElement | null) => { menuRef.current = element; setMenuEl(element); }}
      role="menu"
      aria-label={`${workspace.name} actions`}
      data-workspace-menu-for={id}
      className={clsx('flex-col py-1', OVERLAY_MAX_HEIGHT.popover)}
      style={menuStyle}
      onKeyDown={onMenuKeyDown}
      // A keyboard-opened menu takes focus before the browser's own context
      // menu event lands on it.
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item, index) => (
        <div key={item.key} className="contents">
          {item.separatorBefore && <div role="separator" className="my-1 border-t border-border" />}
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            data-workspace-menu-item={item.key}
            aria-keyshortcuts={menuRowKey(index)}
            aria-disabled={item.disabledReason ? true : undefined}
            aria-description={item.disabledReason}
            title={item.disabledReason}
            className={POPUP_MENU_ITEM_CLASS}
            onClick={() => activate(item)}
          >
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.hint && <span className="min-w-0 shrink truncate pl-4 text-muted">{item.hint}</span>}
            <MenuRowKey k={menuRowKey(index)} />
          </button>
        </div>
      ))}
    </PopupButtonRow>,
  );
}
