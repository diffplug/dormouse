// What `dor list` reports of the layout: the Lath tree as a layout expression,
// and each laid-out Surface's size (`docs/specs/dor-cli.md` -> "Current
// Implemented Commands").

import { printLayout, type LayoutNode } from 'dor-lib-common/layout-expression';
import type { SurfaceSize } from 'dor/commands/types';
import type { LathNode, LathTree } from '../../lib/lath/model';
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
