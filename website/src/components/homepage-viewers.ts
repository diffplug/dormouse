import type { FakePtyAdapter } from "dormouse-lib/lib/platform/fake-adapter";
import { installViewerHost } from "../lib/playground-fs/host";
import { VirtualFs } from "../lib/playground-fs/vfs";
import { TutorialShell } from "../lib/tutorial-shell";
import comicUrl from "../assets/dor-tools-comic.jpg";
import { builtinHandler } from "@dor-tools/suite/file-viewer-format";
import { serveScriptedDevServer } from "../lib/dev-server-program";
import { COMIC_PATH, CWD, DEMO_DEV_PORT, SUITE_DIR, TODO_PATH, TODO_TEXT } from "./vscode-demo/scenes";

/**
 * The homepage demos' built-in Tools: the product's own file viewer, serving
 * a few files through the playground's viewer host and service worker
 * (`../lib/playground-fs/host.ts`), each in a Tool pane whose shell runs its
 * `dor __view-file` as the playground's shells do. Only the demos' own Tool
 * panes get a shell; every other demo terminal keeps its scenario.
 */

type Host = ReturnType<typeof installViewerHost> & {
  /** Settles once every demo file is in place. */
  files: Promise<void>;
};

let host: Host | null = null;
let users = 0;

function startHost(fake: FakePtyAdapter): Host {
  const fs = new VirtualFs({ [TODO_PATH]: TODO_TEXT });
  const viewers = installViewerHost(fake, fs, CWD);
  // Fetched while the Walls mount and the service worker registers, not before.
  const files = fetch(comicUrl).then((response) => response.arrayBuffer()).then((bytes) => fs.write(COMIC_PATH, new Uint8Array(bytes)));
  void viewers.connect().catch((error: unknown) => console.error(error));
  // The ports demo's dev server serves nothing: a browser opening it gets the
  // music video, as the playground's do.
  const unserve = serveScriptedDevServer(DEMO_DEV_PORT);
  return {
    ...viewers,
    files,
    dispose: () => {
      unserve();
      viewers.dispose();
    },
  };
}

/**
 * Starts the viewer host (once, for every demo using it) and gives each of
 * `ids` a shell as its pane spawns; the returned function releases them, and
 * the host with its last user.
 */
export function attachViewerTools(fake: FakePtyAdapter, ids: readonly string[]): () => void {
  users++;
  const own = (host ??= startHost(fake));
  const shells = new Map<string, TutorialShell>();
  let released = false;
  const ensure = (id: string) => {
    if (shells.has(id)) return;
    const shell = new TutorialShell(
      (data) => fake.sendOutput(id, data),
      (name, args, onExit, toolKey) => {
        if (name === "dor") return own.startDor(id, args, CWD, onExit, toolKey);
        // The suite's user Tools, `node <suite>/dist/main.js <kind> <target>`,
        // run the same viewer as the built-in of that kind.
        const builtin = name === "node" && args[0] === `${SUITE_DIR}/dist/main.js` ? builtinHandler("kind", args[1]) : undefined;
        return builtin ? own.startDor(id, [builtin.argv, ...args.slice(2)], CWD, onExit, toolKey) : null;
      },
      { fs: own.shellFs.fs, cwd: CWD, redeemToolLaunch: (launch) => fake.redeemToolLaunch(id, launch) },
    );
    shells.set(id, shell);
    fake.setInputHandler(id, (data) => shell.handleInput(data));
    // A Tool's run is typed at this prompt, so it waits for the file it opens.
    void own.files.then(() => released || shell.showInitialPrompt(), (error: unknown) => console.error(error));
  };
  const stopSpawn = fake.onPtySpawn(({ id, aux }) => {
    if (!aux && ids.includes(id)) ensure(id);
  });
  for (const id of ids) if (fake.hasPty(id)) ensure(id);
  return () => {
    released = true;
    stopSpawn();
    for (const [id, shell] of shells) {
      shell.dispose();
      fake.clearInputHandler(id);
    }
    if (--users === 0) {
      own.dispose();
      host = null;
    }
  };
}
