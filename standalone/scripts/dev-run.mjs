// Shared plumbing for the two dev runners beside this file — `dev-standalone.mjs`
// (native Tauri) and `dev-agent-browser.mjs` (innerdogfood). Both scope a dev run
// to one worktree and both own Vite in-process, so the rules for deriving the
// worktree id and for binding/advertising the dev server live here once.
import { createServer } from 'vite';
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const standaloneDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const repoRoot = path.resolve(standaloneDir, '..');

// The canonical path, so a worktree reached through a symlink is the same run
// rather than a second one with its own ports, app data and browser session.
export async function worktreeId() {
  return createHash('sha256').update(await realpath(repoRoot)).digest('hex').slice(0, 16);
}

// Own Vite in this process: the bound port is read off its listener and close()
// tears down its watchers too. A TCP readiness probe could find another run.
// `define` is injected into the page only, never process.env.
export async function startDevVite(define) {
  const port = Number(process.env.DORMOUSE_BROWSER_DEV_VITE_PORT || 0);
  const options = {
    root: standaloneDir,
    define,
    server: {
      // Bound below; these are for Vite's own rebind on a config restart.
      // strictPort so a taken port fails that rebind instead of drifting.
      host: '127.0.0.1',
      port,
      strictPort: true,
      // Vite owns this listener's request path, so the bridge's guard module
      // cannot run on it; these two stand in for it, pinned here rather than
      // inherited. `cors: false` because Vite's default admits every
      // `http://localhost:*` origin, and the modules served here carry the
      // browser-dev bridge token (`VITE_DORMOUSE_BROWSER_DEV_HOST`, baked in by
      // `dev-agent-browser.mjs`) — a page in the developer's own browser must
      // not be able to read it. Nothing reads this server cross-origin: the app
      // page is served from it, and the bridge is a separate origin sending its
      // own headers. `allowedHosts: []` is Vite's own default, restated so a
      // widening is a visible diff — it is the anti-DNS-rebind Host check the
      // bridge makes for itself.
      cors: false,
      allowedHosts: [],
      // Share Vite's listener, including when TAURI_DEV_HOST is inherited.
      ws: { host: 'localhost', port: 0, protocol: 'ws' },
    },
  };
  const vite = await createServer(options);
  // Never `vite.listen()`: Vite resolves port 0 by probing a free port and
  // releasing it before binding, which races other runs (a parallel run took
  // the port in between, "Port N is already in use"). The listener's own
  // listen(0) binds atomically, and Vite wraps it to start its environments
  // first. A pinned port that is taken fails with EADDRINUSE. A restart
  // re-resolves `options`, so it must name the bound port or the page moves.
  const { httpServer } = vite;
  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, '127.0.0.1', () => { httpServer.off('error', reject); resolve(); });
  });
  options.server.port = httpServer.address().port;
  return { vite, origin: `http://localhost:${options.server.port}` };
}
