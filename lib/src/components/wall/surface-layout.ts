// The Lath tree as the layout expression `dor list` prints and `dor arrange`
// reads (`docs/specs/dor-cli.md` -> "dor arrange"), and each laid-out
// Surface's size.

import { printLayout, type LayoutNode } from 'dor-lib-common/layout-expression';
import type { SurfaceSize } from 'dor/commands/types';
import { normalize, type LathNode, type LathTree } from '../../lib/lath/model';
import { remove } from '../../lib/lath/ops';
import { getTerminalInstance } from '../../lib/terminal-registry';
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

/** The tree `node` lays out, each handle replaced by its Surface id in `ids`,
 *  and `rest` by `current` with every named Surface removed; a `rest` that
 *  leaves nothing drops out. Same-direction nesting flattens and weights
 *  normalize. */
export function arrangedTree(node: LayoutNode, ids: ReadonlyMap<string, string>, current: LathTree): LathTree {
  let rest = current;
  for (const id of ids.values()) rest = remove(rest, id).tree;
  const build = (n: LayoutNode): LathNode | null => {
    if (n.kind === 'leaf') return { kind: 'leaf', id: ids.get(n.ref)! };
    if (n.kind === 'rest') return rest.root;
    const children = n.children.flatMap((child) => {
      const built = build(child.node);
      return built ? [{ node: built, weight: child.weight }] : [];
    });
    return { kind: 'split', dir: n.dir, children };
  };
  const root = build(node);
  return { root: root && normalize(root) };
}

/** A laid-out Surface's size: its terminal's grid, else its pane in CSS
 *  pixels; nothing before either exists. */
export function surfaceSize(store: LathWallStore, id: string, terminalBacked: boolean): { size?: SurfaceSize } {
  if (terminalBacked) {
    const terminal = getTerminalInstance(id);
    return terminal ? { size: { cols: terminal.cols, rows: terminal.rows } } : {};
  }
  const rect = store.leafRect(id);
  return rect ? { size: { width: Math.round(rect.width), height: Math.round(rect.height) } } : {};
}
