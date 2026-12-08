/**
 * Everything `/comparison` says: one write-up per alternative, then the table.
 *
 * The page links readers here to suggest corrections, so this file is the one
 * place a claim is stated — `website/src/pages/Comparison.tsx` only renders it.
 * Every table row must answer for every tool; the `Record` makes a missing one
 * a type error rather than a blank cell.
 */
import type { ReactNode } from "react";
import { LINK_CLASS } from "dormouse-lib/site/docs-tokens";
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

export type ToolId = "dormouse" | "cmux" | "herdr" | "rex" | "claude-desktop" | "codex-app";

export type ComparisonRow = { label: string; cells: Record<ToolId, Cell> };

export type ComparisonGroup = { title: string; rows: readonly ComparisonRow[] };

/** Repo-relative path of this file, for the page's "let us know" link. */
export const COMPARISON_SOURCE_PATH = "website/src/lib/comparison.tsx";

/** Columns, left to right. Dormouse first; the page highlights it. */
export const TOOLS: readonly Tool[] = [
  { id: "dormouse", name: "Dormouse", blurb: "Terminal for VS Code and desktop" },
  { id: "cmux", name: "cmux", href: "https://github.com/manaflow-ai/cmux", blurb: "Native macOS terminal" },
  { id: "herdr", name: "herdr", href: "https://herdr.dev", blurb: "Agent multiplexer, as a TUI or its own app" },
  { id: "rex", name: "Rex", href: "https://www.superlogical.com/rex", blurb: "Native terminal on a multiplexer server" },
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
    blurb: "OpenAI's desktop app",
  },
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
          rex: "yes",
          "claude-desktop": "yes",
          "codex-app": "yes",
        },
      },
      {
        label: "Windows",
        cells: {
          dormouse: "yes",
          cmux: "no",
          herdr: "yes",
          rex: { support: "partial", note: "App in alpha; server available" },
          "claude-desktop": "yes",
          "codex-app": "yes",
        },
      },
      {
        label: "Linux",
        cells: {
          dormouse: "yes",
          cmux: "no",
          herdr: "yes",
          rex: { support: "partial", note: "Server only" },
          "claude-desktop": { support: "partial", note: "Beta" },
          "codex-app": "no",
        },
      },
      {
        label: "Inside VS Code",
        cells: {
          dormouse: "yes",
          cmux: "no",
          herdr: { support: "partial", note: "In the integrated terminal" },
          rex: "no",
          "claude-desktop": { support: "no", note: "Separate extension" },
          "codex-app": { support: "no", note: "Separate extension" },
        },
      },
      {
        label: "Source available",
        cells: {
          dormouse: { support: "yes", note: "FSL, MIT after two years" },
          cmux: { support: "yes", note: "GPL-3.0; its server is BSL 1.1" },
          herdr: { support: "yes", note: "Apache-2.0" },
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
          rex: "yes",
          "claude-desktop": "no",
          "codex-app": "no",
        },
      },
      {
        label: "Mouse-first selection and copy",
        cells: {
          dormouse: "yes",
          cmux: "partial",
          herdr: "partial",
          rex: { support: "partial", note: "Shift-drag where a program takes the mouse" },
          "claude-desktop": "unknown",
          "codex-app": "unknown",
        },
      },
      {
        label: "Sessions survive a restart",
        cells: {
          dormouse: "yes",
          cmux: "yes",
          herdr: { support: "yes", note: "Background server" },
          rex: { support: "yes", note: "Its server keeps them; programs can resume" },
          "claude-desktop": "partial",
          "codex-app": "partial",
        },
      },
      {
        label: "A CLI the agent can script",
        cells: {
          dormouse: { support: "yes", note: "dor" },
          cmux: "yes",
          herdr: "yes",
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
          rex: { support: "yes", note: "For programs that report their status" },
          "claude-desktop": "yes",
          "codex-app": "yes",
        },
      },
      {
        label: "Spoken alerts",
        cells: {
          dormouse: { support: "yes", note: "Opt-in; system voice is free" },
          cmux: "unknown",
          herdr: "unknown",
          rex: { support: "no", note: "Sounds only" },
          "claude-desktop": "unknown",
          "codex-app": "unknown",
        },
      },
      {
        label: "Push notifications",
        cells: {
          dormouse: { support: "yes", note: "To your phone, through Pocket" },
          cmux: { support: "partial", note: "iOS beta, with cmux Pro" },
          herdr: { support: "partial", note: "A banner while its phone app is open" },
          rex: { support: "unknown", note: "None documented for its phone app" },
          "claude-desktop": { support: "yes", note: "To the Claude app, with Remote Control on" },
          "codex-app": "unknown",
        },
      },
      {
        label: "Tracks your attention to minimize interruptions",
        cells: {
          dormouse: { support: "yes", note: "Only alerts for what you haven't seen" },
          cmux: "unknown",
          herdr: "unknown",
          rex: { support: "partial", note: "Notifies while Rex is in the background" },
          "claude-desktop": "unknown",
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
          cmux: "yes",
          herdr: { support: "partial", note: "Third-party plugin" },
          rex: { support: "partial", note: "In-app browser on iPhone and iPad only" },
          "claude-desktop": { support: "yes", note: "Browser pane, local sessions" },
          "codex-app": { support: "partial", note: "In-app browser" },
        },
      },
      {
        label: "An agent can drive them",
        cells: {
          dormouse: "yes",
          cmux: "yes",
          herdr: { support: "partial", note: "Third-party plugin" },
          rex: { support: "no", note: "An agent can open a link, not operate the page" },
          "claude-desktop": { support: "yes", note: "In its Browser pane" },
          "codex-app": "yes",
        },
      },
      {
        label: "Unmodified browser automation",
        cells: {
          dormouse: { support: "yes", note: "Playwright, agent-browser" },
          cmux: { support: "no", note: "Private Chromium fork" },
          herdr: "no",
          rex: { support: "no", note: "No pane shows an automated browser" },
          "claude-desktop": { support: "unknown", note: "Its own browser tools" },
          "codex-app": "unknown",
        },
      },
      {
        label: "Feels native, no lag",
        cells: {
          dormouse: { support: "partial", note: "Slight lag; the system browser has none" },
          cmux: "yes",
          herdr: "no",
          rex: { support: "partial", note: "No desktop pane; an in-app browser on iPhone and iPad" },
          "claude-desktop": "unknown",
          "codex-app": "unknown",
        },
      },
    ],
  },
  {
    title: "Files and dev servers",
    rows: [
      {
        label: "Opens Markdown, images, and source in a pane",
        cells: {
          dormouse: { support: "yes", note: "Editors; no PDF or diff view" },
          cmux: { support: "partial", note: "Markdown viewer (cmux open)" },
          herdr: { support: "partial", note: "Third-party plugins only" },
          rex: { support: "partial", note: "Quick Look previews, not panes" },
          "claude-desktop": { support: "yes", note: "File, diff, and plan panes" },
          "codex-app": { support: "yes", note: "Artifacts viewer, diff pane" },
        },
      },
      {
        label: "Dev servers declared in a file you commit",
        cells: {
          dormouse: { support: "yes", note: "dormouse.yml; detects the port, doesn't assign one" },
          cmux: { support: "yes", note: ".cmux/\u200bcmux.json" },
          herdr: "no",
          rex: { support: "no", note: "Its config is per user (init.lua)" },
          "claude-desktop": { support: "yes", note: ".claude/\u200blaunch.json; can pick a free port" },
          "codex-app": { support: "yes", note: "Actions in .codex; no port handling found" },
        },
      },
      {
        label: "Add your own panes",
        cells: {
          dormouse: { support: "yes", note: "Any command that serves a page; no gallery" },
          cmux: { support: "partial", note: "Terminal and browser layouts, fixed URLs" },
          herdr: { support: "yes", note: "Plugins and mods, with a marketplace" },
          rex: { support: "no", note: "A pane is always a terminal; Lua adds actions" },
          "claude-desktop": { support: "no", note: "MCP Apps render in chat, not as panes" },
          "codex-app": { support: "unknown", note: "Plugins add panels to ChatGPT; unclear for Codex" },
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
          dormouse: { support: "yes", note: "Pocket" },
          cmux: { support: "partial", note: "iOS beta, with cmux Pro" },
          herdr: { support: "yes", note: "iPhone, iPad, and Android, over SSH" },
          rex: { support: "yes", note: "iPhone and iPad, over SSH or Tailscale" },
          "claude-desktop": { support: "yes", note: "Remote Control, in the Claude app" },
          "codex-app": { support: "yes", note: "ChatGPT app: cloud, or a connected Mac or PC" },
        },
      },
      {
        label: "Self-hostable relay",
        cells: {
          dormouse: "yes",
          cmux: "no",
          herdr: "no",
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
          dormouse: { support: "yes", note: "Hosted is paid" },
          cmux: { support: "yes", note: "Its phone app needs cmux Pro" },
          herdr: "yes",
          rex: "yes",
          "claude-desktop": { support: "partial", note: "Needs a Claude plan" },
          "codex-app": { support: "partial", note: "Needs a ChatGPT plan" },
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

/** Tabs, left to right, ahead of the table. The first opens by default. */
export const VERSUS: readonly Versus[] = [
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
          "Its terminal is native Zig (Ghostty's), while Dormouse's is xterm.js, the one inside VS Code.",
          <>
            Its browser is a <Ext href="https://github.com/manaflow-ai/cmux-v2">private fork</Ext> of Chromium (it used to
            be WebKit), which feels native and has an API agents can drive. Dormouse uses your unmodified system browser and
            unmodified Playwright or agent-browser, so you choose between a native feel with no agent access (the system
            browser) and agent access with a little streaming lag (Playwright or agent-browser streaming a headless
            browser).
          </>,
          "It makes orchestrating a fleet of remote SSH boxes easy. Dormouse has not built that yet; it assumes most of your work happens on one or two machines.",
        ],
      },
      {
        lead: "Some reasons you might prefer Dormouse:",
        points: [
          "It drives real, unmodified Playwright or agent-browser rather than a private browser fork. This allows the agents on your machine to run many headless browsers at many resolutions, and you can optionally stream them at a convenient down-sampled or up-sampled resolution when you are supervising on a given task.",
          "If you like VS Code (or one of its forks), Dormouse and all of its browser features run there.",
          "If you prefer lightweight standalone apps, the Dormouse download is about 60MB against about 320MB for cmux.",
          <>
            You can <a href={sitePath("/playground")} className={LINK_CLASS}>try Dormouse in your browser</a> without
            installing anything.
          </>,
          "Its alerts track your attention: which panes you have interacted with, so it only dings for something you have not seen. Walk across the room to stretch and it speaks aloud; go for a walk and it can push a notification to your phone.",
        ],
      },
    ],
  },
  {
    id: "vs-desktop-apps",
    label: "vs Claude & Codex Desktop",
    sections: [
      {
        lead: "Claude Desktop and the Codex app wrap one vendor's agent in a polished GUI. Dormouse runs the same agents' CLIs, Claude Code and Codex, in a terminal:",
        points: [
          "A terminal coordinates multi-agent flows a chat window cannot, and any CLI agent can join.",
          "Your workflow is not tied to one vendor's app.",
        ],
      },
      {
        lead: "Some reasons you might prefer a desktop app:",
        points: [
          "Nothing to set up: sign in and start.",
          "Built-in diff review, worktrees, and cloud tasks, designed around that one agent.",
          "You never have to touch a terminal.",
        ],
      },
      {
        lead: "Some reasons you might prefer Dormouse:",
        points: [
          "Claude Code, Codex, and any other CLI agent run side by side in one layout.",
          "One alert model across all of them, which knows what you have already seen.",
          "A browser pane any CLI agent can drive, not only the vendor's own.",
          "It runs inside VS Code.",
        ],
      },
    ],
  },
  {
    id: "vs-herdr",
    label: "vs herdr",
    sections: [
      {
        lead: "herdr and Dormouse agree that coding agents belong in real terminal panes, with a multiplexer that knows which agents need you.",
        points: [],
      },
      {
        lead: "Some reasons you might prefer herdr:",
        points: [
          "Its TUI runs inside the terminal you already use — Ghostty, kitty, WezTerm, even tmux — and over SSH.",
          "Its background server keeps agents running when your client disconnects.",
          "Its phone apps for iPhone, iPad, and Android come from the app stores and connect over SSH or Tailscale, with no account and no relay to set up.",
        ],
      },
      {
        lead: "Some reasons you might prefer Dormouse:",
        points: [
          "Mouse-friendly: split, drag, select, and copy as you would in any app.",
          "Browser panes next to your terminals, which your agents can drive.",
          "It runs inside VS Code.",
          "Alerts reach your phone as push notifications, even with Pocket closed. herdr's phone app shows a banner while it is open.",
        ],
      },
    ],
  },
  {
    id: "vs-rex",
    label: "vs Rex",
    sections: [
      {
        lead: "Rex and Dormouse are both terminals for running several coding agents at once, and they start from different places. Rex makes a terminal on any machine feel local. Dormouse stays on the machine in front of you and adds browsers, alerts, and your phone.",
        points: [],
      },
      {
        lead: "Some reasons you might prefer Rex:",
        points: [
          "Its Mac app is native and built on libghostty, the core of Ghostty, while Dormouse's terminal is xterm.js, the one inside VS Code.",
          "Your sessions run on a Rex server, on your Mac or on a Linux, FreeBSD, or Windows machine, and one window shows them all. Dormouse has not built remote machines yet; it assumes most of your work happens on one or two.",
          "The server keeps your sessions when you quit the app, and after a reboot it restarts programs that support it, such as Claude Code, where they left off.",
          "Its iPhone and iPad app is native, comes from the App Store, and connects over SSH or Tailscale, with no relay to set up.",
          "Clicking a localhost link in a remote terminal forwards the port and opens the page in your own browser.",
        ],
      },
      {
        lead: "Some reasons you might prefer Dormouse:",
        points: [
          "Browser panes sit in the same layout as your terminals, and your agents can drive them with unmodified Playwright or agent-browser. In Rex a pane is always a terminal: a link opens in your system browser, or in an in-app browser on iPhone and iPad.",
          "It runs inside VS Code, and its desktop app runs on Windows and Linux. Rex's Windows app is in alpha and Linux has its server only.",
          "You can add your own panes: any command that serves a page, next to the built-in Markdown, image, and code editors.",
          "Alerts reach your phone as push notifications, even with Pocket closed, and the phone needs neither SSH nor Tailscale. That takes a relay: one you host yourself, or Dormouse Hosted, which is paid.",
          "You can read the source. Dormouse is source-available under the FSL, and each release becomes MIT after two years. Rex is closed source.",
          <>
            You can <a href={sitePath("/playground")} className={LINK_CLASS}>try Dormouse in your browser</a> without
            installing anything.
          </>,
        ],
      },
    ],
  },
  {
    id: "vs-tmux",
    label: "vs tmux & zellij",
    sections: [
      {
        lead: "Dormouse borrows tmux's model — panes, splits, and its keybinds — and adds the mouse, browsers, and agent alerts.",
        points: [],
      },
      {
        lead: "Some reasons you might prefer tmux or zellij:",
        points: [
          "They run anywhere a shell does, including over SSH, and sessions survive a disconnect.",
          "Years of plugins, configuration, and muscle memory.",
          "No GUI at all.",
        ],
      },
      {
        lead: "Some reasons you might prefer Dormouse:",
        points: [
          "Keep your tmux keybinds and use the mouse as well.",
          "Alerts when an agent in any pane needs you.",
          "Browser panes in the same layout as your terminals.",
          "You can still run tmux inside a Dormouse pane.",
        ],
      },
    ],
  },
];
