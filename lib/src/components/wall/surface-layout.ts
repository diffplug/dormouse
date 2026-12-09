// The Lath tree as the layout expression `dor list` prints and `dor arrange`
// reads (`docs/specs/dor-cli.md` -> "dor arrange"), and each laid-out
// Surface's size.

import { printLayout, type LayoutNode } from 'dor-lib-common/layout-expression';
import type { SurfaceSize } from 'dor/commands/types';
import { leaves, normalize, type LathNode, type LathTree } from '../../lib/lath/model';
import { remove } from '../../lib/lath/ops';
import { getSizeHolds } from '../../lib/size-hold-store';
import { fitGrid, getTerminalInstance } from '../../lib/terminal-registry';
import { PANE_HEADER_HEIGHT_PX } from '../design';
import type { LathWallStore } from './lath-wall-store';

function toLayoutNode(node: LathNode): LayoutNode {
  if (node.kind === 'leaf') return { kind: 'leaf', ref: node.id };
  return { kind: 'split', dir: node.dir, children: node.children.map((child) => ({ node: toLayoutNode(child.node), weight: child.weight })) };
}

/** The tree's panes as a layout expression with their stored weights; Doors
 *  and zoom are not in it. Undefined for an empty tree. */
export function lathLayoutExpression(tree: LathTree): string | undefined {
  return tree.root ? printLayout(toLayoutNode(tree.root)) : undefined;
}

/** What arranging to `node` does, its handles already resolved to Surface
 *  ids: the tree to commit, the panes it minimizes, and the Doors it restores;
 *  or why it is refused. `rest` stands for `current` with every named Surface
 *  removed, and drops out when that leaves nothing. Same-direction nesting
 *  flattens and weights normalize. */
export function planArrange(
  node: LayoutNode, current: LathTree, minimizeOthers: boolean, focusedId: string | undefined,
): { tree: LathTree; minimize: string[]; restored: string[] } | string {
  const named: string[] = [];
  let hasRest = false;
  const walk = (n: LayoutNode): void => {
    if (n.kind === 'leaf') named.push(n.ref);
    else if (n.kind === 'rest') hasRest = true;
    else for (const child of n.children) walk(child.node);
  };
  walk(node);
  if (hasRest && minimizeOthers) return 'rest keeps the Surfaces you did not name and --minimize-others minimizes them: use one';
  const paned = leaves(current);
  const unplaced = paned.filter((id) => !named.includes(id));
  if (!hasRest && unplaced.length > 0 && !minimizeOthers) {
    return `${unplaced.join(', ')} ${unplaced.length === 1 ? 'is' : 'are'} not placed: name ${unplaced.length === 1 ? 'it' : 'them'}, add rest, or pass --minimize-others`;
  }
  const minimize = hasRest ? [] : unplaced;
  if (focusedId !== undefined && minimize.includes(focusedId)) return `${focusedId} is focused and would be minimized; name it in the layout`;
  let rest = current;
  if (hasRest) for (const id of named) rest = remove(rest, id).tree;
  const build = (n: LayoutNode): LathNode | null => {
    if (n.kind === 'leaf') return { kind: 'leaf', id: n.ref };
    if (n.kind === 'rest') return rest.root;
    const children = n.children.flatMap((child) => {
      const built = build(child.node);
      return built ? [{ node: built, weight: child.weight }] : [];
    });
    return { kind: 'split', dir: n.dir, children };
  };
  const root = build(node);
  return { tree: { root: root && normalize(root) }, minimize, restored: named.filter((id) => !paned.includes(id)) };
}

/** A laid-out Surface's size once its committed layout settles, never an
 *  animation's: its terminal's grid as a fit to that box would make it (a size
 *  hold's, or with no box or cell metrics, the current one), else its content
 *  box in CSS pixels; nothing before either exists. */
export function surfaceSize(store: LathWallStore, id: string, terminalBacked: boolean): { size?: SurfaceSize } {
  const rect = store.settledRect(id);
  // A leaf lays out as its fixed-height header over the body.
  const box = rect && { width: rect.width, height: Math.max(0, rect.height - PANE_HEADER_HEIGHT_PX) };
  if (terminalBacked) {
    const terminal = getTerminalInstance(id);
    if (!terminal) return {};
    const goal = box && getSizeHolds(id).length === 0 ? fitGrid(id, box) : null;
    return { size: goal ?? { cols: terminal.cols, rows: terminal.rows } };
  }
  return box ? { size: { width: Math.round(box.width), height: Math.round(box.height) } } : {};
}
