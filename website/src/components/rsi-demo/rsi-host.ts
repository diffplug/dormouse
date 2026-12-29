import type { FakePtyAdapter } from "dormouse-lib/lib/platform/fake-adapter";
import type { ToolControlResult, ToolHostRequest } from "dormouse-lib/lib/platform/tool-types";
import { BOLD, DIM, RESET, fg } from "dormouse-lib/lib/ansi";
import { isLoopbackHostname } from "dor-lib-common/ip-literal";
import { builtinHandler } from "@dor-tools/suite/file-viewer-format";
import { toolAnnouncement } from "@dor-tools/scaffold/shared";
import { dehydrateSequence } from "@dor-tools/api/osc";
import { captureIframeTheme } from "dormouse-lib/lib/themes/iframe-theme";
import { installViewerHost } from "../../lib/playground-fs/host";
import { VIEWER_SCOPE, type ViewerRequest, type ViewerResponse } from "../../lib/playground-fs/viewers";
import { VirtualFs } from "../../lib/playground-fs/vfs";
import { TutorialShell, type InteractiveProgram } from "../../lib/tutorial-shell";
import { disposeDemoSessions } from "../homepage-demos";
import { CLEAR, CWD, FOLDERVIEW_JS, FOLDERVIEW_PORT, FOLDERVIEW_RUN, FOLDERVIEW_TOOL, LISTENING, PROJECT_FILES, PROMPT } from "./project";
import { listening } from "../vscode-demo/scenes";
import { FOLDERVIEW_JS_V2, folderviewUpgrade } from "./folderview-versions";
import type { FakePtyResizeDetail } from "dormouse-lib/lib/platform/fake-adapter";
import { IDS } from "./rsi-tour";

const FOLDER_ARGV = builtinHandler("tool", "builtin:folder")!.argv;
const INTERRUPT = "\x03";
const GREEN = fg(32);
const RED = fg(31);
const YELLOW = fg(33);

/** Where the plain run's page logs: nowhere, since the tour writes that terminal. */
const PLAIN_LOG = "rsi-plain";

const clock = () => new Date().toTimeString().slice(0, 8);

/**
 * What the /tools demo's Wall runs on, over the fake PTY: the project's files
 * behind the product's own viewers, and a shell in each Tool pane, where
 * `node folderview.js` serves the real folder viewer and logs its requests,
 * as a real server would. The plain run's page is served from the start, for
 * the browser pane the tour opens on its port; the tour writes the two
 * terminals itself (`./rsi-tour.ts`).
 */
export class RsiHost {
  readonly fs = new VirtualFs(PROJECT_FILES);
  private readonly own: ReturnType<typeof installViewerHost>;
  private readonly shells = new Map<string, TutorialShell>();
  /** Every Session the Wall spawned here, which this host ends with it. */
  private readonly spawned = new Set<string>();
  private readonly stopSpawn: () => void;
  /** The plain run's page, which its port frames. */
  private readonly plain: { path: string; token: string };
  /** The improved Tool's page, which serves the agent's version. */
  private readonly improved = new Set<string>();
  /** Settles once the viewers' service worker is up; rejects where the
   *  browser runs none, such as a page previewed through a proxy. */
  readonly ready: Promise<unknown>;

  constructor(private readonly fake: FakePtyAdapter, tools: readonly string[]) {
    this.own = installViewerHost(fake, this.fs, CWD, {
      onRequest: (id, request, status) => this.log(id, request, status),
      toolControl: (request, base) => this.toolControl(request, base),
      // The plain run's port frames its page.
      iframeUrl: (target) => {
        const url = new URL(target);
        return isLoopbackHostname(url.hostname) && Number(url.port) === FOLDERVIEW_PORT && !url.pathname.startsWith(VIEWER_SCOPE)
          ? { ok: true, url: `${location.origin}${this.plain.path}` }
          : undefined;
      },
    });
    const { viewers } = this.own;
    const plain = viewers.open(PLAIN_LOG, FOLDER_ARGV, [CWD], CWD, undefined);
    if (plain instanceof Error) throw plain;
    this.plain = { path: plain.path, token: plain.token };
    const handle = viewers.handle.bind(viewers);
    viewers.handle = async (token: string, request: ViewerRequest): Promise<ViewerResponse | null> => {
      const response = await handle(token, request);
      if (!response || request.method !== "GET" || request.route !== "" || typeof response.body !== "string") return response;
      if (!response.headers["Content-Type"]?.startsWith("text/html") || !response.body.includes('id="tree"')) return response;
      if (token === this.plain.token) return { ...response, body: wearTheme(response.body) };
      return this.improved.has(token) ? { ...response, body: folderviewUpgrade(response.body, this.fs) } : response;
    };
    // A Tool's run is typed under a launch key in the pane's shell's syntax;
    // the fake spawns with no shell named, so name a POSIX one for this
    // host's own Tools, until `dispose` takes the adapter's own back.
    const mint = fake.mintToolLaunch.bind(fake);
    fake.mintToolLaunch = async (id, command) => {
      const minted = await mint(id, command);
      return minted && tools.includes(id) ? { ...minted, shell: minted.shell ?? "/bin/zsh" } : minted;
    };
    this.ready = this.own.connect();
    this.stopSpawn = fake.onPtySpawn(({ id, aux }) => {
      this.spawned.add(id);
      if (!aux && tools.includes(id)) this.attach(id);
    });
  }

  /** Writes `text` to terminal `id`, as its program would, and as no work
   *  done: the tour's terminals never ring for it. */
  print(id: string, text: string): void {
    this.fake.sendOutput(id, text, { skipActivity: true });
  }

  /** The terminal's server has its port open, or not. */
  listen(id: string, open: boolean): void {
    this.fake.setOpenPorts(id, open ? [listening(FOLDERVIEW_PORT, 4173)] : []);
  }

  /** Calls `listener` whenever a terminal is fit to a new size. */
  onResize(listener: (detail: FakePtyResizeDetail) => void): () => void {
    return this.fake.onPtyResize(listener);
  }

  /** folderview.js on disk is the agent's, or the original. */
  edit(edited: boolean): void {
    const source = edited ? FOLDERVIEW_JS_V2 : FOLDERVIEW_JS;
    const path = `${CWD}/folderview.js`;
    if (this.fs.data(path) !== source) this.fs.write(path, source);
  }

  dispose(): void {
    this.stopSpawn();
    for (const [id, shell] of this.shells) {
      shell.dispose();
      this.fake.clearInputHandler(id);
    }
    this.shells.clear();
    this.own.viewers.close(this.plain.token);
    this.own.dispose();
    delete (this.fake as Partial<FakePtyAdapter>).mintToolLaunch;
    disposeDemoSessions(this.fake, [...this.spawned]);
  }

  private attach(id: string): void {
    if (this.shells.has(id)) return;
    const send = (data: string) => this.fake.sendOutput(id, data);
    const shell = new TutorialShell(
      send,
      (name, args, onExit, toolKey) => {
        // The line typed under its Tool key shows as the command it runs,
        // for the terminal the tour lifts its page off.
        if (toolKey) send(`${CLEAR}${PROMPT}${[name, ...args].join(" ")}\r\n`);
        if (name === "dor") return this.own.startDor(id, args, shell.cwd ?? CWD, onExit, toolKey);
        if (name === "node" && args.length === 1 && args[0] === "folderview.js") return new Folderview(this, id, send, onExit, toolKey);
        return null;
      },
      { fs: this.own.shellFs.fs, cwd: CWD, redeemToolLaunch: (launch) => this.fake.redeemToolLaunch(id, launch) },
    );
    this.shells.set(id, shell);
    this.fake.setInputHandler(id, (data) => shell.handleInput(data));
    shell.showInitialPrompt();
  }

  private async toolControl(request: ToolHostRequest, base: (request: ToolHostRequest) => Promise<ToolControlResult>): Promise<ToolControlResult> {
    if (request.op !== "lookup") return base(request);
    const path = `${CWD}/dormouse.yml`;
    if (request.name !== FOLDERVIEW_TOOL) return { status: "unknown-tool", projectRoot: CWD, path, names: [FOLDERVIEW_TOOL] };
    return { status: "ok", projectRoot: CWD, path, name: FOLDERVIEW_TOOL, run: FOLDERVIEW_RUN, render: "iframe", port: "announced", key: null, warnings: [] };
  }

  /** One request a Tool's page made, in its terminal. */
  private log(id: string, { method, route, search }: ViewerRequest, status: number): void {
    // The editors' own polling would bury the rest.
    if ((route === "state" && method === "GET") || route === "save-poll") return;
    const color = status < 300 ? GREEN : status < 400 ? YELLOW : RED;
    this.fake.sendOutput(id, `${DIM}${clock()}${RESET} ${BOLD}${method}${RESET} /${route}${search} ${color}${status}${RESET}\r\n`);
  }

  /** `node folderview.js` in Tool `id`: the folder viewer on this folder, on its port. */
  startFolderview(id: string, toolKey: string | undefined) {
    const viewer = this.own.viewers.open(id, FOLDER_ARGV, [CWD], CWD, toolKey);
    if (viewer instanceof Error) return viewer;
    if (id === IDS.improved) this.improved.add(viewer.token);
    return {
      path: viewer.path,
      ready: this.own.connect(),
      listen: () => this.listen(id, true),
      close: () => {
        this.own.viewers.close(viewer.token);
        this.improved.delete(viewer.token);
        this.listen(id, false);
      },
    };
  }
}

/** The plain run's page in the window's colors. Dormouse themes only a Tool's
 *  page, so an ordinary browser pane would show the browser's own white or
 *  black; this folderview is styled to match, as a script of the reader's
 *  could be. */
function wearTheme(html: string): string {
  const { vars, kind, scheme } = captureIframeTheme();
  const declarations = Object.entries(vars).map(([name, value]) => `${name}:${value}`).join(";");
  const theme = `<style>:root{color-scheme:${scheme};${declarations}}</style>`
    + `<script>addEventListener("DOMContentLoaded",()=>document.body.classList.add(${JSON.stringify(kind)}))</script>`;
  return html.includes("</head>") ? html.replace("</head>", `${theme}</head>`) : theme + html;
}

class Folderview implements InteractiveProgram {
  private run: Exclude<ReturnType<RsiHost["startFolderview"]>, Error> | null = null;
  private done = false;

  constructor(
    private readonly host: RsiHost,
    private readonly id: string,
    private readonly send: (data: string) => void,
    private readonly onExit: (exitCode?: number) => void,
    private readonly toolKey: string | undefined,
  ) {}

  start(): void {
    const run = this.host.startFolderview(this.id, this.toolKey);
    if (run instanceof Error) {
      this.send(`${RED}folderview: ${run.message}${RESET}\r\n`);
      this.finish(1);
      return;
    }
    this.run = run;
    run.ready.then(() => {
      if (this.done) return;
      run.listen();
      this.send(LISTENING);
      if (this.toolKey) this.send(toolAnnouncement({ port: FOLDERVIEW_PORT, path: run.path }, this.toolKey, { title: FOLDERVIEW_TOOL, dehydrate: true }));
    }, (error: unknown) => {
      this.send(`${RED}folderview: ${String(error)}${RESET}\r\n`);
      this.finish(1);
    });
  }

  handleInput(data: string): void {
    if (!data.includes(INTERRUPT)) return;
    if (this.toolKey) this.send(dehydrateSequence(undefined, this.toolKey));
    this.send("^C\r\n");
    this.finish(130);
  }

  dispose(): void {
    if (this.done) return;
    this.done = true;
    this.run?.close();
  }

  private finish(code: number): void {
    this.dispose();
    this.onExit(code);
  }
}
