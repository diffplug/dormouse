/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetWorkspaceUi } from '../../lib/workspace-ui-store';
import { registerWallHandle, resetWallHandles, stubWallHandle, type WallHandle } from './wall-handles';
import { setWorkspaceTransferPending } from '../../lib/window-session-aggregator';
import { requestSurfaceMove } from './surface-move';
import { surfaceWorkspaceDrag } from './surface-workspace-drag';

vi.mock('./surface-move', async importOriginal => ({ ...await importOriginal<typeof import('./surface-move')>(), requestSurfaceMove: vi.fn() }));

let count: number;
let sourceTab: HTMLElement;
let targetTab: HTMLElement;
let plus: HTMLElement;
const rect = (left: number, width: number) => ({ left, right: left + width, top: 0, bottom: 30 }) as DOMRect;

beforeEach(() => {
  resetWorkspaceUi();
  count = 2;
  registerWallHandle(stubWallHandle('source', { canMoveSurfaces: true, ownsSurface: id => id === 'pane', surfaceIds: () => Array.from({ length: count }, (_, i) => `pane-${i}`) }));
  document.body.innerHTML = '<div data-workspace-strip><div data-workspace-tab="source"></div><div data-workspace-tab="target"></div><button data-workspace-new></button></div>';
  const strip = document.querySelector<HTMLElement>('[data-workspace-strip]')!;
  sourceTab = document.querySelector<HTMLElement>('[data-workspace-tab="source"]')!;
  targetTab = document.querySelector<HTMLElement>('[data-workspace-tab="target"]')!;
  plus = document.querySelector<HTMLElement>('[data-workspace-new]')!;
  strip.getBoundingClientRect = () => rect(0, 300);
  sourceTab.getBoundingClientRect = () => rect(0, 80);
  targetTab.getBoundingClientRect = () => rect(90, 80);
  plus.getBoundingClientRect = () => rect(260, 30);
});

afterEach(() => {
  surfaceWorkspaceDrag.end();
  resetWallHandles();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

it('uses live tab bounds on release when a tab resizes during the gesture', () => {
  expect(surfaceWorkspaceDrag.hover('pane', 100, 15)).toBe(true);
  expect(targetTab.hasAttribute('data-surface-drop')).toBe(true);
  sourceTab.getBoundingClientRect = () => rect(0, 130);
  targetTab.getBoundingClientRect = () => rect(140, 80);
  expect(surfaceWorkspaceDrag.drop('pane', 100, 15)).toBe(true);
  expect(requestSurfaceMove).not.toHaveBeenCalled();
  expect(targetTab.hasAttribute('data-surface-drop')).toBe(false);
});

it('updates the new-Workspace highlight if source membership changes under the pointer', () => {
  count = 1;
  surfaceWorkspaceDrag.hover('pane', 275, 15);
  expect(plus.hasAttribute('data-surface-drop')).toBe(false);
  count = 2;
  surfaceWorkspaceDrag.hover('pane', 275, 15);
  expect(plus.hasAttribute('data-surface-drop')).toBe(true);
  surfaceWorkspaceDrag.drop('pane', 275, 15);
  expect(requestSurfaceMove).toHaveBeenCalledWith('pane', { new: true });
});

it('leaves the title-bar space after the strip to the host', () => {
  expect(surfaceWorkspaceDrag.hover('pane', 350, 15)).toBe(false);
});

describe('over another shown Wall', () => {
  const placement = { kind: 'edge' as const, path: [], edge: 'left' as const };
  let preview: ReturnType<typeof vi.fn<WallHandle['previewSurfaceDrop']>>;
  let wall: HTMLElement;

  beforeEach(() => {
    preview = vi.fn<WallHandle['previewSurfaceDrop']>(point => point ? placement : null);
    registerWallHandle(stubWallHandle('target', { canMoveSurfaces: true, previewSurfaceDrop: preview }));
    document.body.insertAdjacentHTML('beforeend', '<div data-workspace-wall="source" data-workspace-shown="true"></div><div data-workspace-wall="target" data-workspace-shown="true"></div>');
    document.querySelector<HTMLElement>('[data-workspace-wall="source"]')!.getBoundingClientRect = () => ({ left: 0, right: 360, top: 40, bottom: 900 }) as DOMRect;
    wall = document.querySelector<HTMLElement>('[data-workspace-wall="target"]')!;
    wall.getBoundingClientRect = () => ({ left: 353, right: 1440, top: 40, bottom: 900 }) as DOMRect;
  });

  it('previews the drop in that Wall and moves the Surface to where it showed', () => {
    expect(surfaceWorkspaceDrag.hover('pane', 600, 400)).toBe(true);
    expect(preview).toHaveBeenLastCalledWith({ x: 600, y: 400 });
    expect(surfaceWorkspaceDrag.drop('pane', 610, 410)).toBe(true);
    expect(requestSurfaceMove).toHaveBeenCalledWith('pane', { workspace: 'target' }, placement);
    expect(preview).toHaveBeenLastCalledWith(null);
  });

  it('clears the preview when the pointer goes back to the source Wall, and leaves it its own drop', () => {
    surfaceWorkspaceDrag.hover('pane', 600, 400);
    expect(surfaceWorkspaceDrag.hover('pane', 200, 400)).toBe(false);
    expect(preview).toHaveBeenLastCalledWith(null);
    expect(surfaceWorkspaceDrag.drop('pane', 200, 400)).toBe(false);
    expect(requestSurfaceMove).not.toHaveBeenCalled();
  });

  it('claims but neither previews nor moves where that Wall takes no drop, or the move is refused', () => {
    preview.mockReturnValue(null);
    expect(surfaceWorkspaceDrag.drop('pane', 600, 400)).toBe(true);
    expect(requestSurfaceMove).not.toHaveBeenCalled();
    preview.mockImplementation(point => point ? placement : null);
    setWorkspaceTransferPending('target', true);
    expect(surfaceWorkspaceDrag.hover('pane', 600, 400)).toBe(true);
    expect(preview).toHaveBeenLastCalledWith(null);
    expect(surfaceWorkspaceDrag.drop('pane', 600, 400)).toBe(true);
    expect(requestSurfaceMove).not.toHaveBeenCalled();
    setWorkspaceTransferPending('target', false);
  });

  it('ignores a hidden Wall', () => {
    wall.dataset.workspaceShown = 'false';
    expect(surfaceWorkspaceDrag.hover('pane', 600, 400)).toBe(false);
    expect(preview).not.toHaveBeenCalled();
  });
});
