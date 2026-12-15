import type { FakePtyAdapter } from "dormouse-lib/lib/platform/fake-adapter";
import type { InteractiveProgram } from "../tutorial-shell";
import { startPlaygroundDor } from "./dor";
import { connectViewerRelay } from "./sw-relay";
import { playgroundIframeUrl, playgroundToolControl } from "./tool-control";
import { PlaygroundViewers, type ViewerRequest } from "./viewers";
import type { VirtualFs } from "./vfs";

/**
 * Serves `fs` through the built-in viewers (docs/specs/tutorial.md ->
 * Playground filesystem): installs the adapter's `toolControl` and
 * `createIframeProxyUrl`, and returns the shells' filesystem rooted at `cwd`,
 * the `dor` program, and the pastes the tutorial credits. The service worker
 * registers when the first viewer starts. The playground serves its snapshot;
 * the homepage's demos, a few files of their own.
 */
export function installViewerHost(
  adapter: FakePtyAdapter,
  fs: VirtualFs,
  cwd: string,
  onRequest?: (terminalId: string, request: ViewerRequest, status: number) => void,
) {
  const viewers = new PlaygroundViewers(fs, (id, data) => adapter.sendOutput(id, data), location.origin, onRequest);
  adapter.toolControl = playgroundToolControl(fs);
  adapter.createIframeProxyUrl = playgroundIframeUrl;
  adapter.saveTool = (request) => viewers.hostRequest(request);
  let relay: Promise<() => void> | undefined;
  const connect = () => relay ??= connectViewerRelay(viewers);
  return {
    viewers,
    shellFs: { fs, cwd },
    startDor: (terminalId: string, args: string[], cwd: string, onExit: (exitCode?: number) => void, toolKey?: string): InteractiveProgram =>
      startPlaygroundDor({ adapter, terminalId, args, cwd, fs, viewers, relay: connect, onExit, toolKey }),
    subscribeToPastes: (listener: () => void) => viewers.subscribeToPastes(listener),
    /** Registers the service worker now, rather than when the first viewer starts. */
    connect,
    dispose: () => {
      delete adapter.toolControl;
      delete adapter.createIframeProxyUrl;
      delete adapter.saveTool;
      void relay?.then((disconnect) => disconnect(), () => {});
    },
  };
}
