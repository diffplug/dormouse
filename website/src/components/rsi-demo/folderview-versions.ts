import type { VirtualFs } from "../../lib/playground-fs/vfs";
import { textOf } from "../../lib/playground-fs/vfs";
import { CWD, FOLDERVIEW_JS } from "./project";

/**
 * The folderview a reader improves in the /rsi demo, one version per wish.
 * Each version is the product's own folder viewer page plus what the agent
 * added to it; version 1 is the page as it ships.
 */
export type FolderviewVersion = 1 | 2;

type Change = { status: "M" | "A"; add: number; del: number };

/** What the reader had changed since `main` before asking for anything. */
const WORK: Record<string, Change> = {
  "src/streaks.ts": { status: "M", add: 6, del: 2 },
  "src/theme.ts": { status: "A", add: 5, del: 0 },
  "TODO.md": { status: "M", add: 1, del: 1 },
};

/** folderview.js after the agent's edit: a `/stats` route the page reads. */
export const FOLDERVIEW_JS_V2 = FOLDERVIEW_JS
  .replace(`import { join } from "node:path";`, `import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";`)
  .replace(`  "GET /list": async (url) => list(url.searchParams.get("dir") ?? ""),`, `  "GET /list": async (url) => list(url.searchParams.get("dir") ?? ""),
  // Each file's line count, and what changed since main, for the row's badge.
  "GET /stats": async () => stats(),`)
  .replace(`async function list(dir) {`, `async function stats() {
  const git = (...args) => promisify(execFile)("git", args, { cwd: root }).then((r) => r.stdout);
  const out = {};
  for (const line of (await git("diff", "--numstat", "main")).split("\\n").filter(Boolean)) {
    const [add, del, path] = line.split("\\t");
    out[path] = { add: +add, del: +del, status: "M" };
  }
  for (const path of (await git("ls-files", "--others", "--exclude-standard")).split("\\n").filter(Boolean)) {
    out[path] = { ...out[path], status: "A" };
  }
  for (const path of (await git("ls-files")).split("\\n").filter(Boolean)) {
    const lines = (await readFile(join(root, path), "utf8")).split("\\n").length;
    out[path] = { status: "", ...out[path], lines };
  }
  return out;
}

async function list(dir) {`)
  .replace(`import { readdir } from "node:fs/promises";`, `import { readdir, readFile } from "node:fs/promises";`);

/** Lines added and removed going from `before` to `after`, counted as a
 *  multiset of lines: enough for an edit that inserts and replaces lines. */
function lineChange(before: string, after: string): { add: number; del: number } {
  const count = new Map<string, number>();
  for (const line of before.split("\n")) count.set(line, (count.get(line) ?? 0) + 1);
  let add = 0;
  for (const line of after.split("\n")) {
    const left = count.get(line) ?? 0;
    if (left > 0) count.set(line, left - 1);
    else add++;
  }
  return { add, del: [...count.values()].reduce((sum, n) => sum + n, 0) };
}

/** The agent's edit to folderview.js. */
export const AGENT_EDIT = lineChange(FOLDERVIEW_JS, FOLDERVIEW_JS_V2);

/** What changed since `main` once the agent is done, as `git diff --numstat`
 *  would say: the Tool shows its own change too. */
const CHANGED: Record<string, Change> = { "folderview.js": { status: "M", ...AGENT_EDIT }, ...WORK };

/** `git diff --stat main`'s summary line before the agent's edit: untracked
 *  files are not in it. */
export function workSummary(): string {
  const tracked = Object.values(WORK).filter((change) => change.status === "M");
  const add = tracked.reduce((sum, change) => sum + change.add, 0);
  const del = tracked.reduce((sum, change) => sum + change.del, 0);
  return `${tracked.length} files changed, ${add} insertions(+), ${del} deletions(-)`;
}

type Stat = { lines?: number; status?: string; add?: number; del?: number };

function stats(fs: VirtualFs): Record<string, Stat> {
  const out: Record<string, Stat> = {};
  for (const path of fs.files(CWD)) {
    // The agent's folderview.js, even on a page served before the edit.
    const data = path === "folderview.js" ? FOLDERVIEW_JS_V2 : fs.data(`${CWD}/${path}`);
    const text = data === null ? null : textOf(data);
    out[path] = { lines: text === null ? undefined : text.split("\n").length, ...CHANGED[path] };
  }
  // A folder sums what changed inside it.
  for (const [path, change] of Object.entries(CHANGED)) {
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
      const dir = (out[path.slice(0, at)] ??= { add: 0, del: 0, status: "M" });
      dir.add = (dir.add ?? 0) + change.add;
      dir.del = (dir.del ?? 0) + change.del;
    }
  }
  return out;
}

const V2_STYLE = `
.rsi-stat{margin-left:auto;display:flex;gap:8px;padding-left:12px;font:11px/1 ui-monospace,SFMono-Regular,Menlo,monospace;opacity:.85;animation:rsi-in .5s cubic-bezier(.22,1,.36,1) both}
.rsi-add{color:#3fb950}.rsi-del{color:#f85149}.rsi-lines{opacity:.55;min-width:4ch;text-align:right}
.rsi-M>.name{color:#e2c08d}.rsi-A>.name{color:#73c991}
.rsi-badge{font-weight:700;width:1ch}
@keyframes rsi-in{from{opacity:0;transform:translateX(8px)}}
@media (prefers-reduced-motion:reduce){.rsi-stat{animation:none}}
`;

// Plain script: decorates each row the page draws with its stats.
const V2_SCRIPT = `(function () {
  var stats = window.__rsiStats;
  function pathOf(li) {
    var parts = [];
    for (var n = li; n; n = n.parentElement && n.parentElement.closest('li[role=treeitem]')) {
      parts.unshift(n.querySelector(':scope > .row > .name').textContent);
    }
    return parts.join('/');
  }
  function span(cls, text) { var s = document.createElement('span'); s.className = cls; s.textContent = text; return s; }
  function decorate() {
    document.querySelectorAll('li[role=treeitem] > .row').forEach(function (row) {
      if (row.querySelector('.rsi-stat')) return;
      var s = stats[pathOf(row.parentElement)];
      if (!s) return;
      var box = span('rsi-stat', '');
      if (s.add) box.appendChild(span('rsi-add', '+' + s.add));
      if (s.del) box.appendChild(span('rsi-del', '-' + s.del));
      if (s.lines) box.appendChild(span('rsi-lines', s.lines + 'L'));
      if (s.status) { row.classList.add('rsi-' + s.status); box.appendChild(span('rsi-badge rsi-' + s.status, s.status)); }
      row.appendChild(box);
    });
  }
  new MutationObserver(decorate).observe(document.getElementById('tree'), { childList: true, subtree: true });
  decorate();
})();`;

/** The page `version` serves: the shipped folder viewer's `html`, plus the
 *  agent's additions. */
export function folderviewUpgrade(version: FolderviewVersion, html: string, fs: VirtualFs): string {
  if (version === 1) return html;
  const json = JSON.stringify(stats(fs)).replace(/</g, "\\u003c");
  const added = `<style>${V2_STYLE}</style><script>window.__rsiStats=${json};${V2_SCRIPT}</script>`;
  return html.includes("</body>") ? html.replace("</body>", `${added}</body>`) : html + added;
}
