/**
 * The project the /tools demo works in: acorn, the habit tracker the homepage's
 * demos also open, with a Tool of its own, `folderview`, whose source sits at
 * its root. Every file here is served by the product's own viewers.
 */

import { BOLD, CLEAR_SCREEN, CURSOR_HOME, ESC, RESET, fg, promptFor } from "dormouse-lib/lib/ansi";

export const CWD = "/Users/you/acorn";

/** The port `node folderview.js` gets when it asks for the first one free,
 *  as its own log says. */
export const FOLDERVIEW_PORT = 52_417;

/** The Tool's name in the project's `dormouse.yml`. */
export const FOLDERVIEW_TOOL = "folderview";
export const FOLDERVIEW_RUN = "node folderview.js";

/** The demo's shell prompt, at the project. */
export const PROMPT = promptFor("~/acorn");

/** Clears a terminal's screen and scrollback, for a screen written whole. */
export const CLEAR = `${CLEAR_SCREEN}${ESC}3J${CURSOR_HOME}`;

/** What `node folderview.js` prints once it listens. */
export const LISTENING = `${fg(32)}➜${RESET}  folderview on ${fg(36)}http://localhost:${BOLD}${FOLDERVIEW_PORT}${RESET}${fg(36)}/${RESET}\r\n`;

export const DORMOUSE_YML = `# Tools for this repo. \`dor tool --list\` shows them.
tools:
  # This folder in a browser: click a file to preview it beside it.
  folderview:
    run: node folderview.js
    port: announced
`;

export const FOLDERVIEW_JS = `#!/usr/bin/env node
// folderview.js: this folder in a browser. Click a file to preview it.
//
//   node folderview.js         serve it, then open the port yourself
//   dor tool folderview        the same, folded into one Dormouse pane
import { createServer } from "node:http";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { openSequence, serveSequence } from "@dor-tools/api/osc";
// Writes to this terminal, and only when \`dor tool\` runs this.
import { tellHost } from "@dor-tools/scaffold/server";

const root = process.cwd();

const page = (entries) => \`<!doctype html>
<ul id="tree">\${entries.map(row).join("")}</ul>
<script type="module" src="/tree.js"></script>\`;

const row = ({ name, kind }) =>
  \`<li data-kind="\${kind}" data-path="\${name}">\${icon(kind)} \${name}</li>\`;

const icon = (kind) => (kind === "dir" ? "▸" : " ");

const routes = {
  "GET /": async () => page(await list("")),
  "GET /list": async (url) => list(url.searchParams.get("dir") ?? ""),
  // A click in the page: Dormouse opens the file in its preview pane.
  "POST /select": async (url, body) => {
    tellHost((key) => openSequence({ path: join(root, body.path), place: "preview", trusted: true }, key));
  },
};

async function list(dir) {
  const entries = await readdir(join(root, dir), { withFileTypes: true });
  return entries
    .filter((e) => !e.name.startsWith("."))
    .map((e) => ({ name: e.name, kind: e.isDirectory() ? "dir" : "file" }))
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const route = routes[\`\${req.method} \${url.pathname}\`];
  console.log(req.method, url.pathname + url.search, route ? 200 : 404);
  if (!route) return res.writeHead(404).end();
  const body = req.method === "POST" ? JSON.parse(await text(req)) : null;
  const out = await route(url, body);
  res.end(typeof out === "string" ? out : JSON.stringify(out ?? null));
});

// Port 0: the first one free. Then ask Dormouse to cover this terminal with it.
server.listen(0, () => {
  const { port } = server.address();
  console.log(\`folderview on http://localhost:\${port}\`);
  tellHost((key) => serveSequence({ port }, key));
});

const text = async (req) => {
  let data = "";
  for await (const chunk of req) data += chunk;
  return data;
};
`;

export const README_MD = `# acorn

A tiny habit tracker: one tap a day, a streak for every habit, and a weekly chart that tells the truth.

> Built in [Dormouse](https://dormouse.sh), mostly by agents, steered by a human who kept wishing the tools were different.

## Run it

\`\`\`sh
pnpm install
pnpm dev          # the web app on :3000
dor tool folderview   # browse the repo beside it
\`\`\`

## How a streak works

| Habit          | Days | Streak |
| -------------- | ---- | ------ |
| Stretch        | 31   | 🔥 12  |
| Read 10 pages  | 28   | 🔥 9   |
| No phone in bed| 19   | 3      |

A streak survives a missed day once a week. Across a DST change a day is still a calendar day, never 24 hours.

## This week

- [x] Dark mode toggle in settings
- [x] Weekly chart
- [ ] Streaks across a DST change
- [ ] Share a habit with a friend
`;

export const TODO_MD = `# TODO

- [ ] Streaks across a DST change
- [ ] Empty state before the first habit
- [ ] Cache the weekly chart between renders
- [ ] Reminders on the phone
`;

export const PACKAGE_JSON = `{
  "name": "acorn",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "test": "vitest run",
    "folderview": "node folderview.js"
  },
  "dependencies": {
    "@dor-tools/api": "^1.0.0",
    "@dor-tools/scaffold": "^1.0.0",
    "react": "^19.3.0",
    "react-dom": "^19.3.0"
  }
}
`;

const STREAKS_TS = `import type { Habit } from "./habits";

/** Consecutive calendar days ending today, forgiving one missed day a week. */
export function streak(habit: Habit, today: Date): number {
  let days = 0;
  let forgiven = false;
  for (let day = startOfDay(today); ; day = previousDay(day)) {
    if (habit.done.has(key(day))) days++;
    else if (!forgiven && days > 0) forgiven = true;
    else return days;
  }
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
// A calendar day back, never 24 hours: DST days are 23 or 25 hours long.
const previousDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);
const key = (d: Date) => d.toISOString().slice(0, 10);
`;

const HABITS_TS = `export interface Habit {
  id: string;
  name: string;
  /** ISO dates (YYYY-MM-DD) it was done on. */
  done: Set<string>;
}

export function toggle(habit: Habit, day: string): Habit {
  const done = new Set(habit.done);
  if (done.has(day)) done.delete(day);
  else done.add(day);
  return { ...habit, done };
}
`;

const APP_TSX = `import { useState } from "react";
import { HabitCard } from "./components/HabitCard";
import { streak } from "./streaks";
import type { Habit } from "./habits";

export function App({ initial }: { initial: Habit[] }) {
  const [habits, setHabits] = useState(initial);
  const today = new Date();
  return (
    <main>
      {habits.map((habit) => (
        <HabitCard key={habit.id} habit={habit} streak={streak(habit, today)} onChange={(next) =>
          setHabits((all) => all.map((h) => (h.id === next.id ? next : h)))} />
      ))}
    </main>
  );
}
`;

const HABIT_CARD_TSX = `import type { Habit } from "../habits";

export function HabitCard({ habit, streak }: { habit: Habit; streak: number; onChange(next: Habit): void }) {
  return (
    <article className="habit">
      <h2>{habit.name}</h2>
      <p>{streak > 0 ? \`🔥 \${streak}\` : "Start today"}</p>
    </article>
  );
}
`;

const THEME_TS = `export type Theme = "light" | "dark" | "system";

export function resolveTheme(choice: Theme, prefersDark: boolean): "light" | "dark" {
  return choice === "system" ? (prefersDark ? "dark" : "light") : choice;
}
`;

const ARCHITECTURE_MD = `# Architecture

The app is a single React tree over a list of habits; every derived number (streaks, the weekly chart) is computed on render from \`done\` dates.

Tools live beside the code: \`folderview.js\` is this repo's own folder browser, declared in \`dormouse.yml\`.
`;

/** Every file, by absolute path. */
export const PROJECT_FILES: Record<string, string> = Object.fromEntries(
  Object.entries({
    "README.md": README_MD,
    "TODO.md": TODO_MD,
    "dormouse.yml": DORMOUSE_YML,
    "folderview.js": FOLDERVIEW_JS,
    "package.json": PACKAGE_JSON,
    "docs/architecture.md": ARCHITECTURE_MD,
    "src/App.tsx": APP_TSX,
    "src/habits.ts": HABITS_TS,
    "src/streaks.ts": STREAKS_TS,
    "src/theme.ts": THEME_TS,
    "src/components/HabitCard.tsx": HABIT_CARD_TSX,
  }).map(([path, text]) => [`${CWD}/${path}`, text]),
);
