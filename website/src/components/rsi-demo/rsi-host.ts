import type { FakePtyAdapter } from "dormouse-lib/lib/platform/fake-adapter";
import type { ToolControlResult, ToolHostRequest } from "dormouse-lib/lib/platform/tool-types";
import { BOLD, DIM, RESET, fg } from "dormouse-lib/lib/ansi";
import { isLoopbackHostname } from "dor-lib-common/ip-literal";
import { builtinHandler } from "@dor-tools/suite/file-viewer-format";
import { toolAnnouncement } from "@dor-tools/scaffold/shared";
import { dehydrateSequence } from "@dor-tools/api/osc";
import { captureIframeTheme } from "dormouse-lib/lib/themes/iframe-theme";
import { installViewerHost } from "../../lib/playground-fs/host";
import { playgroundIframeUrl } from "../../lib/playground-fs/tool-control";
import { VIEWER_SCOPE, type ViewerRequest, type ViewerResponse } from "../../lib/playground-fs/viewers";
import { VirtualFs } from "../../lib/playground-fs/vfs";
import { TutorialShell, type InteractiveProgram } from "../../lib/tutorial-shell";
import { disposeDemoSessions } from "../homepage-demos";
import { CWD, FOLDERVIEW_PORT, FOLDERVIEW_RUN, FOLDERVIEW_TOOL, PROJECT_FILES } from "./project";
import { AGENT_PROGRAM, startAgent } from "./rsi-agent";
import { folderviewUpgrade, type FolderviewVersion } from "./folderview-versions";

const FOLDER_ARGV = builtinHandler("tool", "builtin:folder")!.argv;
const INTERRUPT = "\x03";
const GREEN = fg(32);
const CYAN = fg(36);
const RED = fg(31);
const YELLOW = fg(33);

const clock = () => new Date().toTimeString().slice(0, 8);

/**
 * Everything the /rsi demo's Wall runs on, over the fake PTY: the project's
 * files behind the product's own viewers, a shell in every terminal the Wall
 * spawns, `node folderview.js` serving the real folder viewer on the first port free,
 * the project's `dormouse.yml` declaring it as the Tool `folderview`, and a
 * request log in each viewer's terminal, as a real server would print one.
 */
export class RsiHost {
  readonly fs = new VirtualFs(PROJECT_FILES);
  private readonly own: ReturnType<typeof installViewerHost>;
  private readonly shells = new Map<string, TutorialShell>();
  /** Who is waiting for a terminal's shell to come up, or a port to open in it. */
  private readonly shellWaiters = new Map<string, () => void>();
  private readonly portWaiters = new Map<string, () => void>();
  private readonly listening = new Set<string>();
  /** Every Session the Wall spawned here, which this host ends with it. */
  private readonly spawned = new Set<string>();
  private readonly stopSpawn: () => void;
  /** The plain run's page, which its port frames. */
  private plain: { path: string; token: string } | null = null;
  /** Settles once the viewers' service worker is up; rejects where the
   *  browser runs none, such as a page previewed through a proxy. */
  readonly ready: Promise<unknown>;
  /** Which folderview the next page load serves: the one the agent improved. */
  version: FolderviewVersion = 1;

  constructor(private readonly fake: FakePtyAdapter) {
    this.own = installViewerHost(fake, this.fs, CWD, (id, request, status) => this.log(id, request, status));
    const { viewers } = this.own;
    const handle = viewers.handle.bind(viewers);
    // The improved folderview: the same page with what the agent added.
    viewers.handle = async (token: string, request: ViewerRequest): Promise<ViewerResponse | null> => {
      const response = await handle(token, request);
      if (!response || request.method !== "GET" || request.route !== "" || typeof response.body !== "string") return response;
      if (!response.headers["Content-Type"]?.startsWith("text/html") || !response.body.includes('id="tree"')) return response;
      const body = folderviewUpgrade(this.version, response.body, this.fs);
      return { ...response, body: token === this.plain?.token ? wearTheme(body) : body };
    };
    const toolControl = fake.toolControl!;
    fake.toolControl = (request) => this.toolControl(request, toolControl);
    fake.createIframeProxyUrl = async (target) => {
      const url = new URL(target);
      if (this.plain && isLoopbackHostname(url.hostname) && Number(url.port) === FOLDERVIEW_PORT && !url.pathname.startsWith(VIEWER_SCOPE)) {
        return { ok: true, url: `${location.origin}${this.plain.path}` };
      }
      return playgroundIframeUrl(target);
    };
    // A Tool's run is typed under a launch key in the pane's shell's syntax;
    // the fake spawns with no shell named, so name a POSIX one.
    const mint = fake.mintToolLaunch.bind(fake);
    fake.mintToolLaunch = async (id, command) => {
      const minted = await mint(id, command);
      return minted && { ...minted, shell: minted.shell ?? "/bin/zsh" };
    };
    this.ready = this.own.connect();
    this.stopSpawn = fake.onPtySpawn(({ id, aux }) => {
      this.spawned.add(id);
      if (!aux) this.attach(id);
    });
  }

  /** Types `text` into terminal `id`, as a reader's keys would arrive. */
  type(id: string, text: string): void {
    this.shells.get(id)?.handleInput(text);
  }

  /** Writes `text` to terminal `id`, as its program would. */
  print(id: string, text: string): void {
    this.fake.sendOutput(id, text);
  }

  /** Resolves once a server in terminal `id` listens on its port. */
  whenListening(id: string): Promise<void> {
    if (this.listening.has(id)) return Promise.resolve();
    return new Promise((resolve) => this.portWaiters.set(id, resolve));
  }

  /** Resolves once terminal `id` has its shell. */
  whenShell(id: string): Promise<void> {
    if (this.shells.has(id)) return Promise.resolve();
    return new Promise((resolve) => this.shellWaiters.set(id, resolve));
  }

  dispose(): void {
    this.stopSpawn();
    for (const [id, shell] of this.shells) {
      shell.dispose();
      this.fake.clearInputHandler(id);
    }
    this.shells.clear();
    this.own.dispose();
    disposeDemoSessions(this.fake, [...this.spawned]);
  }

  private attach(id: string): void {
    if (this.shells.has(id)) return;
    const send = (data: string) => this.fake.sendOutput(id, data);
    const shell = new TutorialShell(
      send,
      (name, args, onExit, toolKey) => {
        if (name === "dor") return this.own.startDor(id, args, shell.cwd ?? CWD, onExit, toolKey);
        if (name === "node" && args.length === 1 && args[0] === "folderview.js") return new Folderview(this, id, send, onExit, toolKey);
        if (name === AGENT_PROGRAM) return startAgent(send, onExit);
        return null;
      },
      { fs: this.own.shellFs.fs, cwd: CWD, redeemToolLaunch: (launch) => this.fake.redeemToolLaunch(id, launch) },
    );
    this.shells.set(id, shell);
    this.fake.setInputHandler(id, (data) => shell.handleInput(data));
    shell.showInitialPrompt();
    this.shellWaiters.get(id)?.();
    this.shellWaiters.delete(id);
  }

  private async toolControl(request: ToolHostRequest, base: (request: ToolHostRequest) => Promise<ToolControlResult>): Promise<ToolControlResult> {
    if (request.op !== "lookup") return base(request);
    const path = `${CWD}/dormouse.yml`;
    if (request.name !== FOLDERVIEW_TOOL) return { status: "unknown-tool", projectRoot: CWD, path, names: [FOLDERVIEW_TOOL] };
    return { status: "ok", projectRoot: CWD, path, name: FOLDERVIEW_TOOL, run: FOLDERVIEW_RUN, render: "iframe", port: "announced", key: null, warnings: [] };
  }

  /** One request a viewer answered, in its terminal. */
  private log(id: string, { method, route, search }: ViewerRequest, status: number): void {
    // The editors' own polling would bury the rest.
    if ((route === "state" && method === "GET") || route === "save-poll") return;
    const color = status < 300 ? GREEN : status < 400 ? YELLOW : RED;
    this.fake.sendOutput(id, `${DIM}${clock()}${RESET} ${BOLD}${method}${RESET} /${route}${search} ${color}${status}${RESET}\r\n`);
  }

  /** `node folderview.js`: the folder viewer on this folder, on its port. */
  startFolderview(id: string, toolKey: string | undefined) {
    const viewer = this.own.viewers.open(id, FOLDER_ARGV, [CWD], CWD, toolKey);
    if (viewer instanceof Error) return viewer;
    return {
      token: viewer.token,
      path: viewer.path,
      ready: this.own.connect(),
      listen: () => {
        this.fake.setOpenPorts(id, [{ protocol: "tcp", family: "IPv4", address: "127.0.0.1", port: FOLDERVIEW_PORT, pid: 4173, processName: "node" }]);
        this.listening.add(id);
        this.portWaiters.get(id)?.();
        this.portWaiters.delete(id);
        if (!toolKey) this.plain = { path: viewer.path, token: viewer.token };
      },
      close: () => {
        this.own.viewers.close(viewer.token);
        this.fake.setOpenPorts(id, []);
        this.listening.delete(id);
        if (this.plain?.token === viewer.token) this.plain = null;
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
      this.send(`${GREEN}➜${RESET}  folderview on ${CYAN}http://localhost:${BOLD}${FOLDERVIEW_PORT}${RESET}${CYAN}/${RESET}\r\n`);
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
