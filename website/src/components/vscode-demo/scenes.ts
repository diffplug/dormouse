import { browserLeafMeta, terminalLeafMeta, toolLeafMeta } from "dormouse-lib/components/wall/lath-wall-engine";
import { BOLD, DIM, OSC_COMMAND_START, OSC_PROMPT_END, OSC_PROMPT_START, RESET, fg, oscCommandLine, oscCwd } from "dormouse-lib/lib/ansi";
import type { LathPersistedLayout } from "dormouse-lib/lib/lath/persistence";
import type { OpenPort } from "dormouse-lib/lib/platform/types";
import type { PersistedDoor } from "dormouse-lib/lib/session-types";
import { builtinHandler } from "@dor-tools/suite/file-viewer-format";
import { wrap } from "../../lib/wrap";
import { YOUTUBE_MUSIC_VIDEO, youtubeEmbedUrl } from "../../lib/youtube";

/**
 * What each homepage Wall demo shows: its Sessions, how the Wall lays them
 * out, and the terminal contexts a cursor tours. Each terminal's output is
 * written once on spawn; nothing plays.
 */

/** The scenes a VS Code window shows. */
export type VsCodeSceneName = "video" | "agent" | "ports";
/** The standalone window's scenes: main, its sidebar, and the Dor Tools
 *  demo's image editor. */
export type StandaloneSceneName = "standalone" | "notes" | "imageTool" | "imageToolTerminal";
export type SceneName = VsCodeSceneName | StandaloneSceneName;

export interface DemoSession {
  command: string;
  /** What it printed after its command line. Absent for a Door, which never
   *  spawns: its state is seeded instead. */
  data?: string;
  ports?: OpenPort[];
  /** A title it set (OSC 0), as an agent CLI names its task. */
  title?: string;
  /** Marked TODO once it spawns. */
  todo?: boolean;
}

export interface DemoScene {
  /** Its own, so the demos' Walls never answer for each other. */
  workspaceId: string;
  sessions: Record<string, DemoSession>;
  layout: LathPersistedLayout;
  doors?: PersistedDoor[];
  /** Panes whose headers a cursor right-clicks in turn, on a loop while the
   *  window is on screen, each opening its terminal context. */
  contextTour?: string[];
  /** Its browser panes' pages take the pointer (to play, to go fullscreen);
   *  the rest of the window stays inert. */
  playable?: boolean;
  /** Its Tool panes run the product's built-in viewers on the homepage's own
   *  files (`../homepage-viewers.ts`). */
  viewers?: boolean;
}

export const CWD = "/Users/you/acorn";

export const TODO_PATH = `${CWD}/TODO.md`;
export const COMIC_PATH = `${CWD}/dor-tools.jpg`;

export const TODO_TEXT = `# TODO

## This week

- [x] Dark mode toggle in settings
- [ ] Streaks across a DST change
- [ ] Empty state before the first habit
- [ ] Cache the weekly chart between renders

## Later

- [ ] Share a habit with a friend
- [ ] Reminders on the phone

## Notes

The web app is \`pnpm dev\` on 3000, the API \`wrangler dev\` on 8787.
`;

/** Where the reader keeps a clone of `dor-tools`, whose suite declares its
 *  built-in Tools again as user Tools (`dor-tools/suite/dormouse.yml`). */
export const SUITE_DIR = "/Users/you/dor-tools/suite";

/** A Tool pane's params for the suite's user Tool `file` on `target`, its copy
 *  of the built-in file viewer, run from the suite's own `dist/`: a Tool with
 *  a source to improve, which "Improve this Tool" opens a terminal at. */
export function suiteFileParams(target: string): Record<string, unknown> {
  const run = ["node", `${SUITE_DIR}/dist/main.js`, "file", target];
  return {
    surfaceType: "tool",
    cwd: CWD,
    command: run.join(" "),
    toolArgv: run,
    toolRender: "iframe",
    toolScope: "user",
    toolPort: "announced",
    toolKey: [target],
    toolName: "file",
    toolTarget: target,
    toolOrigin: { file: `${SUITE_DIR}/dormouse.yml` },
  };
}

/** A Tool pane's params for the built-in file viewer on `target`, as
 *  `dor open` lays one out (`builtinOpenResult`). */
export function builtinFileParams(target: string): Record<string, unknown> {
  const builtin = builtinHandler("tool", "builtin:file")!;
  const run = ["dor", builtin.argv, target];
  return {
    surfaceType: "tool",
    cwd: CWD,
    command: run.join(" "),
    toolArgv: run,
    toolRender: "iframe",
    toolScope: "builtin",
    toolPort: "announced",
    toolKey: [target],
    toolName: builtin.kind,
    toolTarget: target,
  };
}

const GREEN = fg(32);
const RED = fg(31);
const YELLOW = fg(33);
const CYAN = fg(36);
const PROMPT = `${DIM}~/acorn${RESET} ${YELLOW}❯${RESET} `;

const lines = (...rows: string[]) => rows.join("\r\n");

/** A shell prompt that ran `command`, marked with the shell-integration
 *  sequences Dormouse's own integration emits, so each header derives its
 *  command and cwd as it would from a real shell. */
export const ran = (command: string) =>
  `${oscCwd(CWD)}${OSC_PROMPT_START}${PROMPT}${OSC_PROMPT_END}${command}\r\n${oscCommandLine(command)}${OSC_COMMAND_START}`;

const listening = (port: number, pid: number): OpenPort => ({ protocol: "tcp", family: "IPv4", address: "127.0.0.1", port, pid, processName: "node" });

const vite = (port: number, ...after: string[]) => lines(
  "",
  `  ${GREEN}${BOLD}VITE${RESET} ${GREEN}v7.1.4${RESET}  ${DIM}ready in${RESET} ${BOLD}284${RESET} ${DIM}ms${RESET}`,
  "",
  `  ${GREEN}➜${RESET}  ${BOLD}Local${RESET}:   ${CYAN}http://localhost:${BOLD}${port}${RESET}${CYAN}/${RESET}`,
  `  ${GREEN}➜${RESET}  ${DIM}${BOLD}Network${RESET}${DIM}: use ${RESET}${BOLD}--host${RESET}${DIM} to expose${RESET}`,
  ...after,
);

const hmr = (time: string, file: string) => `${DIM}${time}${RESET} ${CYAN}${BOLD}[vite]${RESET} ${GREEN}hmr update${RESET} ${DIM}${file}${RESET}`;

const metaFor = (sessions: Record<string, DemoSession>, ...ids: string[]) =>
  Object.fromEntries(ids.map((id) => [id, terminalLeafMeta(sessions[id].command)]));

const doorsFor = (sessions: Record<string, DemoSession>, ...ids: string[]): PersistedDoor[] =>
  ids.map((id) => ({ id, ...terminalLeafMeta(sessions[id].command) }));

// --- "Tmux with browsers": two Workspaces in one VS Code window, the music
// video in an editor tab and an agent in the bottom panel, its dev server a Door. ---

// Surface ids as the app mints them, distinct across the demos since they
// share the registry.
const W = {
  video: "surface:1",
  agent: "surface:2",
  dev: "surface:3",
};

/** The panel's terminal is about this wide in columns. */
const PANEL_COLUMNS = 80;

const VIDEO: DemoScene = {
  workspaceId: "vscode-demo-editor",
  sessions: {},
  layout: {
    version: 1,
    tree: { root: { kind: "leaf", id: W.video } },
    leafMeta: { [W.video]: browserLeafMeta("Dormouse music video", { url: youtubeEmbedUrl(YOUTUBE_MUSIC_VIDEO) }) },
  },
  playable: true,
};

/** The agent that finished the dark mode toggle, wrapped to `columns`, and
 *  its dev server, a Door. */
const agentSessions = (agent: string, dev: string, columns: number): Record<string, DemoSession> => ({
  [agent]: {
    command: "claude",
    title: "✳ Dark mode toggle",
    todo: true,
    data: lines(
      `${YELLOW}>${RESET} add a dark mode toggle to settings`,
      "",
      `${YELLOW}●${RESET} Edit ${BOLD}src/pages/Settings.tsx${RESET} ${GREEN}+24${RESET} ${RED}-3${RESET}`,
      `${YELLOW}●${RESET} Edit ${BOLD}src/theme.ts${RESET} ${GREEN}+11${RESET}`,
      `${YELLOW}●${RESET} Ran ${BOLD}pnpm vitest run src/theme.test.ts${RESET}`,
      `  ${DIM}✓ 6 passed${RESET}`,
      "",
      ...wrap("Done. The toggle is in Settings and follows the system theme until you choose, and the dev server has picked up both files.", columns),
      "",
      `${DIM}✻ Worked for 41s · done 11:25 AM${RESET}`,
      `${DIM}${"─".repeat(columns)}${RESET}`,
      `${YELLOW}>${RESET} `,
    ),
  },
  [dev]: { command: "pnpm dev" },
});

const AGENT_SESSIONS = agentSessions(W.agent, W.dev, PANEL_COLUMNS);

const AGENT: DemoScene = {
  workspaceId: "vscode-demo-panel",
  sessions: AGENT_SESSIONS,
  layout: {
    version: 1,
    tree: { root: { kind: "leaf", id: W.agent } },
    leafMeta: metaFor(AGENT_SESSIONS, W.agent),
  },
  doors: doorsFor(AGENT_SESSIONS, W.dev),
};

// --- The same two, standalone: the video over the agent in one Workspace,
// its dev server a Door. ---

const S = {
  video: "surface:8",
  agent: "surface:9",
  dev: "surface:10",
};

/** The agent's pane is about this wide in columns, under the video and beside the sidebar. */
const STANDALONE_AGENT_COLUMNS = 80;

const STANDALONE_SESSIONS = agentSessions(S.agent, S.dev, STANDALONE_AGENT_COLUMNS);

const STANDALONE: DemoScene = {
  workspaceId: "standalone-demo",
  sessions: STANDALONE_SESSIONS,
  layout: {
    version: 1,
    tree: {
      root: {
        kind: "split",
        dir: "col",
        children: [
          { node: { kind: "leaf", id: S.video }, weight: 0.6 },
          { node: { kind: "leaf", id: S.agent }, weight: 0.4 },
        ],
      },
    },
    leafMeta: {
      [S.video]: browserLeafMeta("Dormouse music video", { url: youtubeEmbedUrl(YOUTUBE_MUSIC_VIDEO) }),
      ...metaFor(STANDALONE_SESSIONS, S.agent),
    },
  },
  doors: doorsFor(STANDALONE_SESSIONS, S.dev),
  playable: true,
};

// --- "Terminals that know their ports": two dev servers, one above the other, each
// right-clicked in turn to show the ports its own process tree listens on. ---

const P = {
  web: "surface:4",
  api: "surface:5",
};

const PORTS_SESSIONS: Record<string, DemoSession> = {
  [P.web]: {
    command: "pnpm dev",
    data: vite(3000, hmr("10:14:52 AM", "/src/pages/Login.tsx"), hmr("10:15:06 AM", "/src/pages/Login.tsx")),
    ports: [listening(3000, 5120), listening(24678, 5120)],
  },
  [P.api]: {
    command: "wrangler dev",
    data: lines(
      "",
      ` ${BOLD}⛅️ wrangler${RESET} 4.38.0`,
      `${DIM}───────────────────${RESET}`,
      "Your Worker has access to the following bindings:",
      `- D1 Databases:`,
      `  - DB: acorn-db ${DIM}(local)${RESET}`,
      `${GREEN}[wrangler:info]${RESET} Ready on ${CYAN}http://localhost:8787${RESET}`,
      `${GREEN}[wrangler:info]${RESET} GET /api/habits ${GREEN}200${RESET} OK ${DIM}(12ms)${RESET}`,
    ),
    ports: [listening(8787, 5288), listening(9229, 5288)],
  },
};

const PORTS: DemoScene = {
  workspaceId: "vscode-demo-ports",
  sessions: PORTS_SESSIONS,
  layout: {
    version: 1,
    tree: {
      root: {
        kind: "split",
        dir: "col",
        children: [
          { node: { kind: "leaf", id: P.web }, weight: 0.5 },
          { node: { kind: "leaf", id: P.api }, weight: 0.5 },
        ],
      },
    },
    leafMeta: metaFor(PORTS_SESSIONS, P.web, P.api),
  },
  contextTour: [P.web, P.api],
};

// --- The product's own viewers, each a built-in Tool on one of the homepage's
// files: the standalone window's sidebar, and the Dor Tools demo's image editor. ---

const V = {
  notes: "surface:12",
  image: "surface:13",
};

/** The Dor Tools demo's Tool, which its tour right-clicks. */
export const IMAGE_TOOL_ID = V.image;

/** The Tool's other face, which the Dor Tools demo explodes out from behind
 *  its page: its terminal, running the viewer. A Session of its own, since one
 *  Session shows in one Wall; its launch line without the key it exports. */
const IMAGE_TERMINAL_ID = "surface:14";
const IMAGE_TERMINAL_SESSIONS: Record<string, DemoSession> = {
  [IMAGE_TERMINAL_ID]: { command: (suiteFileParams(COMIC_PATH).toolArgv as string[]).join(" "), data: "" },
};

const viewerScene = (workspaceId: string, id: string, path: string, params = builtinFileParams(path)): DemoScene => ({
  workspaceId,
  sessions: {},
  layout: {
    version: 1,
    tree: { root: { kind: "leaf", id } },
    leafMeta: { [id]: toolLeafMeta(path.slice(path.lastIndexOf("/") + 1), params) },
  },
  viewers: true,
});

export const SCENES: Record<SceneName, DemoScene> = {
  video: VIDEO,
  agent: AGENT,
  ports: PORTS,
  standalone: STANDALONE,
  notes: viewerScene("standalone-demo-notes", V.notes, TODO_PATH),
  imageTool: viewerScene("homepage-demo-image", V.image, COMIC_PATH, suiteFileParams(COMIC_PATH)),
  imageToolTerminal: {
    workspaceId: "homepage-demo-image-terminal",
    sessions: IMAGE_TERMINAL_SESSIONS,
    layout: { version: 1, tree: { root: { kind: "leaf", id: IMAGE_TERMINAL_ID } }, leafMeta: metaFor(IMAGE_TERMINAL_SESSIONS, IMAGE_TERMINAL_ID) },
  },
};
