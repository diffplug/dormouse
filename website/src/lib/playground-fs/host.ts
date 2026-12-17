import type { FakePtyAdapter } from "dormouse-lib/lib/platform/fake-adapter";
import type { IframeProxyResult } from "dormouse-lib/lib/platform/iframe-proxy-types";
import type { ToolControlResult, ToolHostRequest } from "dormouse-lib/lib/platform/tool-types";
import type { InteractiveProgram } from "../tutorial-shell";
import { startPlaygroundDor } from "./dor";
import { connectViewerRelay } from "./sw-relay";
import { playgroundIframeUrl, playgroundToolControl } from "./tool-control";
import { PlaygroundViewers, tokenOf, type ViewerRequest } from "./viewers";
import type { VirtualFs } from "./vfs";

type ToolControl = (request: ToolHostRequest) => Promise<ToolControlResult>;

interface ViewerHostOptions {
  onRequest?: (terminalId: string, request: ViewerRequest, status: number) => void;
  /** This host's answer to a Tool request, given the playground's on its files. */
  toolControl?: (request: ToolHostRequest, base: ToolControl) => Promise<ToolControlResult>;
  /** This host's own frame for a page, or none, for the playground's. */
  iframeUrl?: (target: string) => IframeProxyResult | undefined;
}

interface Hosted {
  viewers: PlaygroundViewers;
  toolControl: ToolControl;
  iframeUrl?: ViewerHostOptions["iframeUrl"];
}

/** Every viewer host on an adapter, newest first. The adapter's hooks are one
 *  each, and a page may run two hosts on the one fake adapter, each over its
 *  own files (/tools' walkthrough and its Standalone mockup), so the hooks
 *  route each request to its host. */
const hosts = new WeakMap<FakePtyAdapter, Hosted[]>();

/** A Tool request this host's files cannot answer, which another's may. */
const MISSES = new Set<ToolControlResult["status"]>(["error", "no-file", "unknown-tool"]);

function installHooks(adapter: FakePtyAdapter, list: Hosted[]): void {
  // A save goes to the viewer its path names.
  adapter.saveTool = (request) => {
    const token = tokenOf(request.path);
    return (list.find((host) => host.viewers.owns(token)) ?? list[0]).viewers.hostRequest(request);
  };
  // Anything else, to the newest host that answers it.
  adapter.toolControl = async (request) => {
    let answer: ToolControlResult | undefined;
    let failure: unknown;
    for (const host of list) {
      try {
        answer = await host.toolControl(request);
        if (!MISSES.has(answer.status)) return answer;
      } catch (error) {
        failure ??= error;
      }
    }
    if (answer) return answer;
    throw failure;
  };
  adapter.createIframeProxyUrl = async (target) => {
    for (const host of list) {
      const own = host.iframeUrl?.(target);
      if (own) return own;
    }
    return playgroundIframeUrl(target);
  };
}

/**
 * Serves `fs` through the built-in viewers (docs/specs/tutorial.md ->
 * Playground filesystem): routes the adapter's `toolControl`,
 * `createIframeProxyUrl`, and `saveTool` to it, and returns the shells'
 * filesystem rooted at `cwd`, the `dor` program, and the pastes the tutorial
 * credits. The service worker registers when the first viewer starts. The
 * playground serves its snapshot; the homepage's demos, a few files of their own.
 */
export function installViewerHost(adapter: FakePtyAdapter, fs: VirtualFs, cwd: string, options: ViewerHostOptions = {}) {
  const viewers = new PlaygroundViewers(fs, (id, data) => adapter.sendOutput(id, data), location.origin, options.onRequest);
  const control = playgroundToolControl(fs);
  const hosted: Hosted = {
    viewers,
    toolControl: options.toolControl ? (request) => options.toolControl!(request, control) : control,
    iframeUrl: options.iframeUrl,
  };
  let list = hosts.get(adapter);
  if (!list) {
    hosts.set(adapter, list = []);
    installHooks(adapter, list);
  }
  list.unshift(hosted);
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
      list.splice(list.indexOf(hosted), 1);
      if (!list.length) {
        hosts.delete(adapter);
        delete adapter.toolControl;
        delete adapter.createIframeProxyUrl;
        delete adapter.saveTool;
      }
      void relay?.then((disconnect) => disconnect(), () => {});
    },
  };
}
