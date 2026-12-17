/**
 * Everything `/comparison` says: one write-up per alternative, then the table.
 *
 * The page links readers here to suggest corrections, so this file is the one
 * place a claim is stated — `website/src/pages/Comparison.tsx` only renders it.
 * Every table row must answer for every tool; the `Record` makes a missing one
 * a type error rather than a blank cell.
 */
import type { ReactNode } from "react";
import { CODE_CLASS, LINK_CLASS } from "dormouse-lib/site/docs-tokens";
import { sitePath } from "dormouse-lib/site/site-paths";

export type Support = "yes" | "partial" | "no" | "unknown";

/** A bare verdict, or one with a few words of qualification under it. */
export type Cell = Support | { support: Support; note: string };

export type Tool = {
  id: ToolId;
  name: string;
  /** Where the name links. Omitted for Dormouse, which the reader is already on. */
  href?: string;
  /** What the tool is, in a few words, under its name. */
  blurb: string;
};

export type ToolId = "dormouse" | "cmux" | "claude-desktop" | "codex-app" | "rex" | "herdr" | "t3code";

export type ComparisonRow = { label: string; cells: Record<ToolId, Cell> };

export type ComparisonGroup = { title: string; rows: readonly ComparisonRow[] };

/** Repo-relative path of this file, for the page's "let us know" link. */
export const COMPARISON_SOURCE_PATH = "website/src/lib/comparison.tsx";

/** Columns, left to right. Dormouse first; the page highlights it. */
export const TOOLS: readonly Tool[] = [
  { id: "dormouse", name: "Dormouse", blurb: "Terminal, browsers, and Tools for VS Code and desktop" },
  { id: "t3code", name: "T3 Code", href: "https://t3.codes", blurb: "Agent threads on desktop, web, and phone" },
  { id: "cmux", name: "cmux", href: "https://github.com/manaflow-ai/cmux", blurb: "Native macOS app, plus a TUI" },
  {
    id: "claude-desktop",
    name: "Claude Desktop",
    href: "https://claude.com/download",
    blurb: "Anthropic's desktop app",
  },
  {
    id: "codex-app",
    name: "Codex app",
    href: "https://developers.openai.com/codex/app",
    blurb: "OpenAI's desktop app (in ChatGPT)",
  },
  { id: "rex", name: "Rex", href: "https://www.superlogical.com/rex", blurb: "Native terminal on a multiplexer server" },
  { id: "herdr", name: "herdr", href: "https://herdr.dev", blurb: "Agent multiplexer, as a TUI or its own app" },
];

export const COMPARISON: readonly ComparisonGroup[] = [
  {
    title: "Where it runs",
    rows: [
      {
        label: "macOS",
        cells: {
          dormouse: "yes",
          cmux: "yes",
          herdr: "yes",
          t3code: "yes",
          rex: "yes",
          "claude-desktop": "yes",
          "codex-app": "yes",
        },
      },
      {
        label: "Windows",
        cells: {
          dormouse: "yes",
          cmux: { support: "partial", note: "TUI only; desktop app is macOS only" },
          herdr: "yes",
          t3code: "yes",
          rex: { support: "partial", note: "App in alpha; server available" },
          "claude-desktop": "yes",
          "codex-app": "yes",
        },
      },
      {
        label: "Linux",
        cells: {
          dormouse: "yes",
          cmux: { support: "partial", note: "TUI only; desktop app is macOS only" },
          herdr: "yes",
          t3code: "yes",
          rex: { support: "partial", note: "Server only" },
          "claude-desktop": { support: "partial", note: "Beta" },
          "codex-app": { support: "partial", note: "Preview, in the ChatGPT app" },
        },
      },
      {
        label: "Inside VS Code",
        cells: {
          dormouse: "yes",
          cmux: { support: "partial", note: "TUI in the integrated terminal" },
          herdr: { support: "partial", note: "TUI in the integrated terminal" },
          t3code: "no",
          rex: "no",
          "claude-desktop": { support: "no", note: "Separate extension" },
          "codex-app": { support: "no", note: "Separate extension" },
        },
      },
      {
        label: "Source available",
        cells: {
          dormouse: { support: "yes", note: "FSL, MIT after two years; Dor Tools is MIT" },
          cmux: { support: "yes", note: "GPL-3.0; its server is BSL 1.1" },
          herdr: { support: "yes", note: "Apache-2.0" },
          t3code: { support: "yes", note: "MIT" },
          rex: "no",
          "claude-desktop": "no",
          "codex-app": "no",
        },
      },
    ],
  },
  {
    title: "Terminals",
    rows: [
      {
        label: "Runs any CLI agent, unmodified",
        cells: {
          dormouse: "yes",
          cmux: "yes",
          herdr: "yes",
          t3code: { support: "partial", note: "Many agents, through their SDKs or ACP, not their TUIs" },
          rex: "yes",
          "claude-desktop": { support: "no", note: "Claude only" },
          "codex-app": { support: "no", note: "Codex only" },
        },
      },
      {
        label: "Tiled panes",
        cells: {
          dormouse: "yes",
          cmux: "yes",
          herdr: "yes",
          t3code: { support: "partial", note: "Side panels per thread, not arbitrary terminal splits" },
          rex: "yes",
          "claude-desktop": { support: "partial", note: "Drag-and-drop session panels, not arbitrary terminal splits" },
          "codex-app": { support: "partial", note: "Side panels per thread, not arbitrary terminal splits" },
        },
      },
      {
        label: "Mouse-first selection and copy",
        cells: {
          dormouse: "yes",
          cmux: { support: "partial", note: "Shift-drag where a program takes the mouse" },
          herdr: { support: "partial", note: "Drag-to-copy; Shift bypasses mouse capture" },
          t3code: { support: "partial", note: "GUI thread; standard selection in its terminal" },
          rex: { support: "partial", note: "Shift-drag where a program takes the mouse" },
          "claude-desktop": { support: "partial", note: "GUI chat; standard selection in its terminal" },
          "codex-app": { support: "partial", note: "GUI thread; standard selection in its terminal" },
        },
      },
      {
        label: "Sessions survive a restart",
        cells: {
          dormouse: { support: "partial", note: "Restores layout, Tools, and supported agents; live processes end on quit" },
          cmux: { support: "partial", note: "Restores layout, scrollback, and agents; local processes end on quit" },
          herdr: { support: "yes", note: "Background server keeps processes running" },
          t3code: { support: "yes", note: "Threads persist; its background service keeps agents running" },
          rex: { support: "yes", note: "Its server keeps processes running; programs can resume" },
          "claude-desktop": { support: "partial", note: "Conversations persist; local shells end on quit" },
          "codex-app": { support: "partial", note: "Threads persist; cloud tasks keep running" },
        },
      },
      {
        label: "A CLI the agent can script",
        cells: {
          dormouse: { support: "yes", note: "dor, staged on PATH" },
          cmux: { support: "yes", note: "cmux + socket API" },
          herdr: "yes",
          t3code: { support: "yes", note: "t3, plus an MCP server" },
          rex: { support: "yes", note: "rex" },
          "claude-desktop": "no",
          "codex-app": "no",
        },
      },
    ],
  },
  {
    title: "Alerts",
    rows: [
      {
        label: "Alerts when an agent needs you",
        cells: {
          dormouse: { support: "yes", note: "Zero configuration" },
          cmux: "yes",
          herdr: "yes",
          t3code: "yes",
          rex: { support: "yes", note: "For programs that report their status" },
          "claude-desktop": "yes",
          "codex-app": "yes",
        },
      },
      {
        label: "Spoken alerts",
        cells: {
          dormouse: { support: "yes", note: "Opt-in; system voice is free" },
          cmux: { support: "no", note: "A notification command can call say" },
          herdr: { support: "no", note: "Third-party voice plugins exist" },
          t3code: { support: "no", note: "Voice input, not spoken alerts" },
          rex: { support: "no", note: "Sounds only" },
          "claude-desktop": "no",
          "codex-app": { support: "no", note: "Voice chat, not spoken alerts" },
        },
      },
      {
        label: "Push notifications",
        cells: {
          dormouse: { support: "yes", note: "To your phone, through Pocket" },
          cmux: { support: "partial", note: "iOS TestFlight beta, with cmux Pro" },
          herdr: { support: "partial", note: "In-app banner; push via third-party plugins" },
          t3code: { support: "yes", note: "To its iOS and Android apps, through T3 Connect" },
          rex: { support: "unknown", note: "None documented for its phone app" },
          "claude-desktop": { support: "yes", note: "To the Claude app, with Remote Control on" },
          "codex-app": { support: "yes", note: "To the ChatGPT mobile app" },
        },
      },
      {
        label: "Tracks your attention to minimize interruptions",
        cells: {
          dormouse: { support: "yes", note: "Only alerts for what you haven't seen" },
          cmux: { support: "partial", note: "Suppresses while the active workspace is focused" },
          herdr: { support: "partial", note: "Tracks unread completions until a pane is focused" },
          t3code: { support: "partial", note: "Mutes alerts while its phone app is in front" },
          rex: { support: "partial", note: "Notifies while Rex is in the background" },
          "claude-desktop": { support: "partial", note: "Notifies when you aren't viewing the session" },
          "codex-app": "unknown",
        },
      },
    ],
  },
  {
    title: "Browsers",
    rows: [
      {
        label: "Browser panes beside your terminals",
        cells: {
          dormouse: "yes",
          cmux: { support: "yes", note: "macOS app" },
          herdr: { support: "partial", note: "Third-party plugin" },
          t3code: { support: "yes", note: "Browser in the thread's side panel" },
          rex: { support: "partial", note: "In-app browser on iPhone and iPad only" },
          "claude-desktop": { support: "yes", note: "Browser pane, local sessions" },
          "codex-app": { support: "yes", note: "In-app browser pane" },
        },
      },
      {
        label: "An agent can drive them",
        cells: {
          dormouse: "yes",
          cmux: "yes",
          herdr: { support: "partial", note: "Third-party plugin" },
          t3code: "yes",
          rex: { support: "no", note: "An agent can open a link, not operate the page" },
          "claude-desktop": { support: "yes", note: "In its Browser pane" },
          "codex-app": "yes",
        },
      },
      {
        label: "Unmodified browser automation",
        cells: {
          dormouse: { support: "yes", note: "Playwright, agent-browser" },
          cmux: { support: "no", note: "Built-in API (WebKit or Chromium fork)" },
          herdr: { support: "partial", note: "Third-party plugin (CDP)" },
          t3code: { support: "no", note: "Uses its own preview tools" },
          rex: { support: "no", note: "No pane shows an automated browser" },
          "claude-desktop": { support: "no", note: "Uses its own browser tools" },
          "codex-app": { support: "no", note: "Uses its own browser tools" },
        },
      },
      {
        label: "Feels native, no lag",
        cells: {
          dormouse: {
            support: "partial",
            note: "Webview (macOS/Windows standalone) and local iframe panes have none; agent-driven panes lag slightly",
          },
          cmux: "yes",
          herdr: { support: "no", note: "Plugins stream frames" },
          t3code: { support: "yes", note: "Native tabs on desktop; web and phone stream" },
          rex: { support: "partial", note: "No desktop pane; an in-app browser on iPhone and iPad" },
          "claude-desktop": { support: "yes", note: "Embedded Electron browser" },
          "codex-app": { support: "yes", note: "Embedded in-app browser; cloud streams" },
        },
      },
    ],
  },
  {
    title: "Files, dev servers, and tools",
    rows: [
      {
        label: "Opens Markdown, images, and source in a pane",
        cells: {
          dormouse: { support: "yes", note: "Editors plus folder tree; no PDF or diff view" },
          cmux: { support: "partial", note: "Markdown and diff viewers" },
          herdr: { support: "partial", note: "Third-party plugins only" },
          t3code: { support: "yes", note: "Files, diffs, and PDF previews beside the thread" },
          rex: { support: "partial", note: "Quick Look previews, not panes" },
          "claude-desktop": { support: "yes", note: "File, diff, and plan panes" },
          "codex-app": { support: "yes", note: "Artifacts viewer, diff pane" },
        },
      },
      {
        label: "Dev servers declared in a file you commit",
        cells: {
          dormouse: { support: "yes", note: "dormouse.yml; detects or receives the port, doesn't assign one" },
          cmux: { support: "yes", note: ".cmux/\u200bcmux.json" },
          herdr: "no",
          t3code: { support: "yes", note: "t3.json scripts, each with a preview URL" },
          rex: { support: "no", note: "Its config is per user (init.lua)" },
          "claude-desktop": { support: "yes", note: ".claude/\u200blaunch.json; can pick a free port" },
          "codex-app": { support: "yes", note: "Actions in .codex; no port handling found" },
        },
      },
      {
        label: "Add your own panes",
        cells: {
          dormouse: { support: "yes", note: "Dor Tools protocol (dormouse.yml); any language; no gallery" },
          cmux: { support: "partial", note: "Terminal and browser layouts, fixed URLs" },
          herdr: { support: "yes", note: "User-scoped plugins and mods, with a marketplace" },
          t3code: { support: "no", note: "MCP Apps render in the thread; a custom frontend replaces the whole UI" },
          rex: { support: "no", note: "A pane is always a terminal; Lua adds actions" },
          "claude-desktop": { support: "no", note: "MCP Apps render in chat, not as layout panes" },
          "codex-app": { support: "no", note: "Plugin panels (MCP Apps) live in chat, not layout panes" },
        },
      },
    ],
  },
  {
    title: "Remote",
    rows: [
      {
        label: "Drive it from your phone",
        cells: {
          dormouse: { support: "yes", note: "Pocket (installable web app)" },
          cmux: { support: "partial", note: "iOS TestFlight beta, with cmux Pro" },
          herdr: { support: "yes", note: "iPhone, iPad, and Android, over SSH" },
          t3code: { support: "yes", note: "iOS and Android apps, over T3 Connect, LAN, or Tailscale" },
          rex: { support: "yes", note: "iPhone and iPad, over SSH or Tailscale" },
          "claude-desktop": { support: "yes", note: "Remote Control, in the Claude app" },
          "codex-app": { support: "yes", note: "ChatGPT app: cloud, or a connected Mac or PC" },
        },
      },
      {
        label: "Self-hostable relay",
        cells: {
          dormouse: { support: "yes", note: "Build from source; terminal-only" },
          cmux: { support: "no", note: "No relay; iOS connects over LAN or Tailscale" },
          herdr: { support: "no", note: "No relay; connects over SSH or Tailscale" },
          t3code: { support: "partial", note: "Build T3 Connect from source, with your own Clerk app" },
          rex: { support: "no", note: "No relay; connects over SSH or Tailscale" },
          "claude-desktop": "no",
          "codex-app": "no",
        },
      },
    ],
  },
  {
    title: "Price",
    rows: [
      {
        label: "Free to use",
        cells: {
          dormouse: { support: "yes", note: "Hosted Relay & Natural Voice are paid" },
          cmux: { support: "yes", note: "Cloud VMs and iOS app need a paid plan" },
          herdr: "yes",
          t3code: { support: "yes", note: "T3 Connect is free for up to 3 machines" },
          rex: "yes",
          "claude-desktop": { support: "partial", note: "Code tab needs a paid Claude plan or API" },
          "codex-app": { support: "partial", note: "Limited on Free; full access needs a plan or API" },
        },
      },
    ],
  },
];

/** A claim, optionally with the reasons under it. */
export type Point = ReactNode | { point: ReactNode; because: readonly ReactNode[] };

/** One lead-in sentence and the points it introduces. */
export type VersusSection = { lead: ReactNode; points: readonly Point[] };

/** One tab: Dormouse beside one alternative, or one family of them. */
export type Versus = {
  /** The tab's anchor, which the rail links and a shared URL carries. */
  id: string;
  label: string;
  sections: readonly VersusSection[];
};

function Ext({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} className={LINK_CLASS} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

function Code({ children }: { children: ReactNode }) {
  return <code className={CODE_CLASS}>{children}</code>;
}

/** Short framing rendered once above the tabs so each tab only states its delta. */
export const COMPARISON_THESIS: readonly ReactNode[] = [
  "Dormouse is built around two ideas. First, running many terminals and browsers together is an attention problem: Dormouse tracks which panes you have seen and only interrupts you when something actually needs you.",
  <>
    Second, if you use the same tools as everyone else, you stay inside the same workflows as everyone else. With the
    MIT-licensed <Ext href="https://github.com/diffplug/dor-tools">Dor Tools protocol</Ext>, any command that serves a
    web page becomes a themed, save-aware, navigable pane declared in your repo's <Code>dormouse.yml</Code>, and
    right-clicking a running Tool opens Improve this Tool so an agent can iterate on it while you use it (
    <Code>dor skill tools</Code>).
  </>,
];

/** Tabs, left to right, ahead of the table. The first opens by default. */
export const VERSUS: readonly Versus[] = [
  {
    id: "vs-t3code",
    label: "vs T3 Code",
    sections: [
      {
        lead: (
          <>
            T3 Code has the best agent-thread model on the market: one fast GUI over Claude Code, Codex, and many other
            agents, with the same threads on desktop, web, and phone. You don't have to choose between them: with the
            unofficial <Ext href="https://github.com/diffplug/dor-ttt">dor-ttt</Ext> (beta), the T3 Code sidebar and
            your fleet of T3 Connect agents become Dor Tools, with the thread list pinned as Dormouse's sidebar and each
            thread a pane beside the terminals and browsers that work in its project.
          </>
        ),
        points: [],
      },
      {
        lead: "Some reasons you might prefer T3 Code:",
        points: [
          "Each thread can work in its own Git worktree, change models midway or hand a task from Claude to Codex, and end in a reviewed diff, a commit, and a pull request with one button. Dormouse runs each agent's own CLI in a terminal and leaves the conversation to it.",
          "One server reaches any machine: its background service keeps agents running with the app closed, and T3 Connect, LAN, Tailscale, or SSH connect the rest. Dormouse has not built remote machines yet; it assumes most of your work happens on one or two.",
          "Native iOS and Android apps with push notifications, Live Activities, and widgets, plus a browser at app.t3.codes.",
          "Beside each thread: a browser its agents drive, with an element picker and screen recordings, and live iOS Simulators and Android Emulators.",
          "It is MIT-licensed, and T3 Connect is free for up to three machines.",
        ],
      },
      {
        lead: "Some reasons you might prefer Dormouse:",
        points: [
          "Agents run as their own unmodified CLIs in real terminals, so any agent with a TUI works, including the features T3 Code has not wrapped yet. T3 Code drives agents through their SDKs, app servers, or ACP.",
          <>
            Project-specific Tools in <Code>dormouse.yml</Code> become panes in your layout — dor-ttt is one. T3 Code's{" "}
            <Code>t3.json</Code> declares scripts and previews, and MCP Apps render inside the thread.
          </>,
          "A browser pane any CLI agent can drive with unmodified Playwright or agent-browser, alongside zero-lag native webview panes (macOS 14+ and Windows standalone) and local iframe panes. T3 Code's agents use its own preview tools.",
          "It runs natively inside VS Code (and forks).",
          "Attention-aware alerts track presence, focus, and interaction per pane, and speak aloud when you step away. T3 Code mutes its alerts only while its phone app is in front.",
        ],
      },
    ],
  },
  {
    id: "vs-cmux",
    label: "vs cmux",
    sections: [
      {
        lead: "We think you should be using either Dormouse or cmux, because:",
        points: [
          {
            point: "Running coding agents from a terminal beats running them from a GUI:",
            because: [
              "you have more power to coordinate multi-agent flows, and",
              "you are less exposed to vendor lock-in.",
            ],
          },
          "Browsers multiplexed next to your terminals are a huge unlock for watching agents and giving them feedback.",
        ],
      },
      {
        lead: "Some reasons you might prefer cmux:",
        points: [
          "Its macOS app is native Swift/AppKit on libghostty (Ghostty's Zig terminal engine), while Dormouse's terminal is xterm.js, the one inside VS Code.",
          <>
            Its built-in browser pane (WebKit in cmux, and a <Ext href="https://github.com/manaflow-ai/cmux-v2">custom Chromium build</Ext> in
            cmux-v2) gives you a zero-lag pane that agents can also drive. In Dormouse, you choose per pane between a
            zero-lag native webview (macOS 14+ and Windows standalone) or local iframe pane (no agent access) and an
            agent-driven Playwright or agent-browser pane (slight streaming lag).
          </>,
          "It makes orchestrating remote SSH machines (with mosh and automatic localhost routing) and optional cloud VMs straightforward. Dormouse has not built remote machines yet; it assumes most of your work happens on one or two.",
          <>
            It includes a built-in diff viewer alongside its Markdown viewer, and restores terminal scrollback across
            restarts. Dormouse has no built-in diff view yet and restores layout, Tools, and{" "}
            <a href={sitePath("/compatible-agents")} className={LINK_CLASS}>supported coding agents</a> rather than
            scrollback.
          </>,
        ],
      },
      {
        lead: "Some reasons you might prefer Dormouse:",
        points: [
          <>
            Project-specific UI tools in <Code>dormouse.yml</Code> via the Dor Tools protocol, with one-click agent
            iteration while you use them. cmux's <Code>.cmux/cmux.json</Code> defines terminal and fixed-URL browser
            layouts without a host-integrated tool protocol.
          </>,
          "It drives real, unmodified Playwright or agent-browser rather than a custom browser API. Agents can run many headless browsers at different resolutions while you stream whichever one you are supervising, alongside zero-lag native webview panes (macOS 14+ and Windows standalone) and local iframe panes for browsing yourself.",
          "Full desktop apps on macOS, Windows, and Linux, plus a native VS Code extension (and forks like Cursor and Windsurf) with the same agent-driven browser, local iframe, and Tool features (native webview panes are macOS 14+ and Windows standalone only). cmux's desktop app (with browser panes) is macOS-only; Windows and Linux get cmux TUI.",
          "Its alerts track presence, focus, and interaction per pane, so it only dings for what you have not seen. Step away and it speaks aloud (system voice is free); go for a walk and it pushes to Pocket on your phone (installable web app, Hosted or self-hostable, plus free one-time links). cmux's iOS app is in TestFlight beta and requires cmux Pro.",
          <>
            You can <a href={sitePath("/playground")} className={LINK_CLASS}>try Dormouse in your browser</a> without
            installing anything.
          </>,
        ],
      },
    ],
  },
  {
    id: "vs-desktop-apps",
    label: "vs Claude & Codex",
    sections: [
      {
        lead: "Claude Desktop and the Codex app (now part of the unified ChatGPT desktop app) wrap one vendor's agent in a polished GUI. Dormouse runs the same agents' CLIs — Claude Code, Codex, and any other — in real terminals alongside browsers and your own project tools:",
        points: [
          "A terminal coordinates multi-agent flows a single-vendor chat app cannot, and any CLI agent can join.",
          "Your workflow and custom tools are not tied to one vendor's app.",
        ],
      },
      {
        lead: "Some reasons you might prefer a desktop app:",
        points: [
          "Nothing to set up: sign in and start.",
          "Built-in diff review, Git worktrees, and cloud tasks, designed around that one agent.",
          "Side-by-side GUI panels (diff, file or artifacts viewer, embedded zero-lag browser) without touching a terminal.",
          "First-party mobile handoff and push notifications built into the Claude and ChatGPT mobile apps.",
        ],
      },
      {
        lead: "Some reasons you might prefer Dormouse:",
        points: [
          <>
            Claude Code, Codex, and any other CLI agent run side by side in one layout, with one CLI (<Code>dor</Code>)
            and one attention-aware alert model across all of them.
          </>,
          "Project-specific tools committed to your repo as real panes in your layout. Both desktop apps keep you inside their fixed GUI, with MCP Apps confined to chat or plugin panels.",
          "A browser pane any CLI agent can drive with unmodified Playwright or agent-browser, alongside zero-lag native webview panes (macOS 14+ and Windows standalone) and local iframe panes.",
          "It runs natively inside VS Code (and forks) and ships as a full desktop app on Linux, where Claude Desktop is in beta and Codex is in preview.",
          "Source available (FSL, MIT after two years) and free to use locally — no paid vendor plan required for the app itself.",
        ],
      },
    ],
  },
  {
    id: "vs-rex",
    label: "vs Rex",
    sections: [
      {
        lead: "Rex and Dormouse are both terminals for running several coding agents at once, and they start from different places. Rex makes a terminal on any machine feel local. Dormouse stays on the machine in front of you and focuses on attention, browsers, and project-specific tools.",
        points: [],
      },
      {
        lead: "Some reasons you might prefer Rex:",
        points: [
          "Its Mac app is native and built on libghostty, the core of Ghostty, while Dormouse's terminal is xterm.js, the one inside VS Code.",
          "Your sessions run on a Rex server, on your Mac or on a Linux, FreeBSD, or Windows machine, and one window shows them all. Dormouse has not built remote machines yet; it assumes most of your work happens on one or two.",
          <>
            The server keeps your live processes running when you quit the app, and after a reboot it restarts programs
            that support it, such as Claude Code, where they left off. Dormouse restores layout, Tools, and{" "}
            <a href={sitePath("/compatible-agents")} className={LINK_CLASS}>supported coding agents</a> on restart, but
            ends live local processes on quit.
          </>,
          "Its iPhone and iPad app is native, comes from the App Store, and connects over SSH or Tailscale, with no relay to set up.",
          "Clicking a localhost link in a remote terminal forwards the port and opens the page in your own browser.",
        ],
      },
      {
        lead: "Some reasons you might prefer Dormouse:",
        points: [
          <>
            Custom web tools committed to <Code>dormouse.yml</Code> beside the built-in Markdown, image, code, and
            folder panes. In Rex a pane is always a terminal, and <Code>init.lua</Code> is per-user scripting.
          </>,
          "Browser panes sit in the same layout as your terminals — zero-lag native webview (macOS 14+ and Windows standalone) and local iframe panes for browsing, plus unmodified Playwright or agent-browser panes your agents can drive. In Rex a desktop pane is always a terminal: a link opens in your system browser, or in an in-app browser on iPhone and iPad.",
          "It runs inside VS Code, and its desktop app runs on Windows and Linux. Rex's Windows app is in alpha and Linux has its server only.",
          "Attention-aware alerts, spoken alerts, and E2E-encrypted push notifications to Pocket even with Pocket closed, without needing SSH or Tailscale. That takes a relay: Dormouse Hosted (paid), or a self-hosted relay built from source (terminal-only); free one-time links work without an account or push.",
          "You can read the source. Dormouse is source-available under the FSL, and each release becomes MIT after two years (Dor Tools is MIT). Rex is closed source.",
          <>
            You can <a href={sitePath("/playground")} className={LINK_CLASS}>try Dormouse in your browser</a> without
            installing anything.
          </>,
        ],
      },
    ],
  },
  {
    id: "vs-herdr",
    label: "vs herdr",
    sections: [
      {
        lead: "herdr and Dormouse both put coding agents in real terminal panes, track which agents need you, and treat extensibility as first-class — with very different bets on browsers and custom tools. There is no tension between them either: herdr's TUI runs well inside a Dormouse pane, so you can use herdr's background server alongside Dormouse's browsers and Tools.",
        points: [],
      },
      {
        lead: "Some reasons you might prefer herdr:",
        points: [
          "Its TUI runs inside the terminal you already use — Ghostty, kitty, WezTerm, even tmux — and over SSH, alongside its native Rust desktop app.",
          <>
            Its background server keeps live agent processes and dev servers running when your client disconnects or
            quits. Dormouse restores layout, Tools, and{" "}
            <a href={sitePath("/compatible-agents")} className={LINK_CLASS}>supported coding agents</a> on restart, but
            ends live local processes on quit.
          </>,
          "Its phone apps for iPhone, iPad, and Android come from the app stores and connect directly over SSH or Tailscale, with no account and no relay to set up.",
          "A community marketplace of mods, layouts, and plugins that your agent can install and configure for you, under Apache-2.0.",
        ],
      },
      {
        lead: "Some reasons you might prefer Dormouse:",
        points: [
          "First-class browser panes next to your terminals — zero-lag native webview (macOS 14+ and Windows standalone) and local iframe panes for browsing, plus unmodified Playwright and agent-browser panes your agents can drive — built in rather than added through frame-streaming plugins.",
          <>
            Repo-committed, web-native Dor Tools in any language — declared once in <Code>dormouse.yml</Code> so every
            teammate, agent, VS Code window, and Pocket session gets them. herdr's mods live in your personal config (
            <Code>~/.config/herdr-app/</Code>) and target its own UI model.
          </>,
          "Mouse-first selection and copy: scrollback drags work even in mouse-aware TUIs, one click in the header overrides mouse capture, and the Copy Editor rejoins wrapped lines.",
          "It runs natively inside VS Code (and forks) with its agent-driven browser, local iframe, and Tool panes intact (native webview panes are macOS 14+ and Windows standalone only), not only inside the integrated terminal.",
          "Attention-aware alerts, built-in spoken alerts, and E2E-encrypted Web Push to Pocket even when closed. herdr's official phone app shows an in-app banner over SSH; background push takes third-party plugins.",
        ],
      },
    ],
  },
  {
    id: "vs-tmux",
    label: "vs tmux & zellij",
    sections: [
      {
        lead: "Dormouse borrows tmux's model — panes, splits, and its keybinds — and adds browsers, attention-aware alerts, and project-specific web tools.",
        points: [],
      },
      {
        lead: "Some reasons you might prefer tmux or zellij:",
        points: [
          "They run anywhere a shell does, including over SSH, and live processes survive disconnects and restarts.",
          "Years of plugins, configuration, and muscle memory — and no GUI at all.",
          "Zellij has built-in mouse support, a web client, and an Attention Inbox (OSC 7501) for tracking coding agents directly in the terminal.",
        ],
      },
      {
        lead: "Some reasons you might prefer Dormouse:",
        points: [
          "Browser panes in the same layout as your terminals — zero-lag native webview (macOS 14+ and Windows standalone) and local iframe panes for yourself, and unmodified Playwright or agent-browser panes your agents can drive.",
          <>
            Project-specific web tools in <Code>dormouse.yml</Code> alongside built-in Markdown, image, code, and folder
            panes — without fighting a character grid.
          </>,
          "Keep your tmux keybinds and get mouse-first selection and copy: scrollback drags work in mouse-aware TUIs, one click in the header overrides mouse capture, and the Copy Editor rejoins wrapped lines.",
          "Attention-aware alerts beyond the terminal: tracks presence and per-pane interaction, speaks aloud when you step away, and pushes to Pocket on your phone.",
          "It runs inside VS Code — and you can still run tmux inside a Dormouse pane whenever you want a persistent or remote PTY.",
        ],
      },
    ],
  },
];
