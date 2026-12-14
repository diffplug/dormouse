import type { Terminal } from '@xterm/xterm';
import { WebglAddon } from '@xterm/addon-webgl';
import { cfg } from '../cfg';

/** Whether a mount tries WebGL at all. The WebGL2 check keeps jsdom runs from logging a
 *  getContext failure per terminal. */
export const webglEnabled = () => cfg.terminal.webglRenderer && typeof WebGL2RenderingContext !== 'undefined';

/** One mounted terminal's renderer. The xterm, PTY, and other addons outlive it. */
export class TerminalWebglRenderer {
  private addon: WebglAddon | undefined;
  private loseContext: (() => void) | undefined;
  private canvasSizeObserver: MutationObserver | undefined;
  private attempted = false;

  constructor(private terminal: Terminal, private host: HTMLElement) {
    this.markDom();
  }

  /** The renderer this mount keeps once it has made its one GPU attempt; undefined before. */
  get kept(): 'gpu' | 'dom' | undefined {
    return this.attempted ? (this.addon ? 'gpu' : 'dom') : undefined;
  }

  /** `onFallback` runs if an attempt fails, or its context is lost later, leaving this mount on DOM. */
  mount(onFallback?: () => void): void {
    // A failed or evicted renderer stays on DOM until a real unmount/remount;
    // focus and metadata updates must not compete repeatedly for context slots.
    if (this.attempted) return;
    this.attempted = true;
    this.markDom();
    if (!webglEnabled()) return;

    const existingCanvases = new Set(this.host.querySelectorAll('canvas'));
    try {
      const addon = new WebglAddon();
      this.addon = addon;
      addon.onContextLoss(() => {
        if (this.addon !== addon) return;
        this.release();
        onFallback?.();
      });
      try {
        this.terminal.loadAddon(addon);
      } finally {
        // A throwing activation can still leave a live context behind, and only a
        // captured handle can lose it explicitly.
        this.captureContext(existingCanvases);
      }
      this.host.setAttribute('data-renderer', 'webgl');
    } catch {
      this.release();
      onFallback?.();
    }
  }

  unmount(): void {
    this.release();
    this.attempted = false;
  }

  private markDom(): void {
    this.host.setAttribute('data-renderer', 'dom');
  }

  private captureContext(existingCanvases: Set<HTMLCanvasElement>): void {
    // The pinned addon synchronously adds initialized WebGL and 2D link canvases
    // during activation. Read only its NEW canvases: getContext returns the
    // existing WebGL2 context (null for a canvas already initialized as 2D).
    // Never probe pre-existing ImageAddon canvases or the shared atlas canvas.
    // This avoids depending on the addon's private _renderer/_gl fields.
    for (const canvas of this.host.querySelectorAll('canvas')) {
      if (existingCanvases.has(canvas)) continue;
      try {
        const gl = canvas.getContext('webgl2');
        if (!gl) continue;
        this.observeCanvasSize(canvas);
        const extension = gl.getExtension('WEBGL_lose_context');
        if (extension) {
          this.loseContext = () => {
            if (!gl.isContextLost()) extension.loseContext();
          };
        }
        return;
      } catch {
        // One canvas refusing a probe is not the renderer's canvas being absent:
        // keep scanning. A capture that finds nothing keeps a healthy renderer,
        // leaving only context-slot reclamation to GC.
      }
    }
  }

  private observeCanvasSize(canvas: HTMLCanvasElement): void {
    // The addon sizes its GL viewport from the grid, then snaps the buffer to
    // devicePixelContentBoxSize. Chromium emulation can report host pixels
    // there while the grid uses emulated pixels, cropping the visible rows.
    const matchGrid = () => {
      const grid = this.terminal.dimensions?.device.canvas;
      if (!grid?.width || !grid.height) return;
      // Keep the addon's ordinary fractional-DPR pixel snapping.
      const tolerance = Math.ceil(canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1);
      if (Math.abs(canvas.width - grid.width) <= tolerance && Math.abs(canvas.height - grid.height) <= tolerance) return;
      canvas.width = grid.width;
      canvas.height = grid.height;
      this.terminal.refresh(0, this.terminal.rows - 1);
    };
    this.canvasSizeObserver = new MutationObserver(matchGrid);
    this.canvasSizeObserver.observe(canvas, { attributes: true, attributeFilter: ['width', 'height'] });
    matchGrid();
  }

  private release(): void {
    this.canvasSizeObserver?.disconnect();
    this.canvasSizeObserver = undefined;
    const addon = this.addon;
    const loseContext = this.loseContext;
    this.addon = undefined;
    this.loseContext = undefined;
    this.markDom();
    // Dispose first: it drops the addon's context-loss listeners and its atlas-cache
    // ownership, and restores xterm's DOM renderer at the SAME grid (other compatible
    // terminals keep the shared atlas alive). Both steps are contained so a throwing
    // addon or extension cannot abort the caller's teardown.
    try {
      addon?.dispose();
    } catch (error) {
      console.error('[terminal-webgl] addon dispose threw; teardown continues', error);
    }
    try {
      loseContext?.();
    } catch (error) {
      console.error('[terminal-webgl] explicit context loss threw; teardown continues', error);
    }
  }
}
