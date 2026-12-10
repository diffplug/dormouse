import type { FakePtyAdapter } from "dormouse-lib/lib/platform/fake-adapter";
import { installViewerHost } from "../lib/playground-fs/host";
import { VirtualFs } from "../lib/playground-fs/vfs";
import { TutorialShell } from "../lib/tutorial-shell";
import comicUrl from "../assets/dor-tools-comic.jpg";
import { builtinHandler } from "@dor-tools/suite/file-viewer-format";
import { isLoopbackHostname } from "dor-lib-common/ip-literal";
import { YOUTUBE_MUSIC_VIDEO, youtubeEmbedUrl } from "../lib/youtube";
import { COMIC_PATH, CWD, DEMO_DEV_PORT, SUITE_DIR, TODO_PATH, TODO_TEXT } from "./vscode-demo/scenes";

/**
 * The homepage demos' built-in Tools: the product's own file viewer, serving
 * a few files through the playground's viewer host and service worker
 * (`../lib/playground-fs/host.ts`), each in a Tool pane whose shell runs its
 * `dor __view-file` as the playground's shells do. Only the demos' own Tool
 * panes get a shell; every other demo terminal keeps its scenario.
 */

type Host = ReturnType<typeof installViewerHost>;

let hostPromise: Promise<Host> | null = null;
let users = 0;

async function startHost(fake: FakePtyAdapter): Promise<Host> {
  const comic = new Uint8Array(await (await fetch(comicUrl)).arrayBuffer());
  const fs = new VirtualFs({ [TODO_PATH]: TODO_TEXT, [COMIC_PATH]: comic });
  const host = installViewerHost(fake, fs, CWD);
  // The ports demo's dev server serves nothing: a browser opening it gets the
  // music video, as the playground's do (`servesDevServer`).
  const framed = fake.createIframeProxyUrl;
  if (framed) {
    const video = youtubeEmbedUrl(YOUTUBE_MUSIC_VIDEO);
    fake.createIframeProxyUrl = async (url, lease) => (isDemoDevServer(url) ? { ok: true, url: video } : framed(url, lease));
  }
  return host;
}

function isDemoDevServer(uri: string): boolean {
  try {
    const url = new URL(uri);
    return isLoopbackHostname(url.hostname) && Number(url.port) === DEMO_DEV_PORT;
  } catch {
    return false;
  }
}

/**
 * Starts the viewer host (once, for every demo using it) and gives each of
 * `ids` a shell as its pane spawns. Resolves once the spawns will find their
 * shells; the returned function releases them, and the host with its last user.
 */
export async function attachViewerTools(fake: FakePtyAdapter, ids: readonly string[]): Promise<() => void> {
  users++;
  hostPromise ??= startHost(fake);
  const host = await hostPromise;
  const shells = new Map<string, TutorialShell>();
  const ensure = (id: string) => {
    if (shells.has(id)) return;
    const shell = new TutorialShell(
      (data) => fake.sendOutput(id, data),
      (name, args, onExit, toolKey) => {
        if (name === "dor") return host.startDor(id, args, CWD, onExit, toolKey);
        // The suite's user Tools, `node <suite>/dist/main.js <kind> <target>`,
        // run the same viewer as the built-in of that kind.
        const builtin = name === "node" && args[0] === `${SUITE_DIR}/dist/main.js` ? builtinHandler("kind", args[1]) : undefined;
        return builtin ? host.startDor(id, [builtin.argv, ...args.slice(2)], CWD, onExit, toolKey) : null;
      },
      { fs: host.shellFs.fs, cwd: CWD, redeemToolLaunch: (launch) => fake.redeemToolLaunch(id, launch) },
    );
    shells.set(id, shell);
    fake.setInputHandler(id, (data) => shell.handleInput(data));
    queueMicrotask(() => shell.showInitialPrompt());
  };
  const stopSpawn = fake.onPtySpawn(({ id, aux }) => {
    if (!aux && ids.includes(id)) ensure(id);
  });
  for (const id of ids) if (fake.hasPty(id)) ensure(id);
  return () => {
    stopSpawn();
    for (const [id, shell] of shells) {
      shell.dispose();
      fake.clearInputHandler(id);
    }
    if (--users === 0) {
      void hostPromise?.then((h) => h.dispose());
      hostPromise = null;
    }
  };
}
