/** Print the bundled Dormouse agent skill, or install its bootstrap stub. */

import { buildCommand } from '@stricli/core';
import type { Command, DorCommandContext } from './types.js';
import { callerWorkingDirectory, renderJson, stringParser, writeStdout } from './shared.js';

interface SkillFlags {
  readonly install?: boolean;
  readonly json?: boolean;
}

// Keep only the two pre-skill directives (`dor ensure`, `dor agent-browser`); rationale and
// distribution contract live in docs/specs/dor-cli.md → "Agent Skill".
const BOOTSTRAP_STUB = `<!-- dor-skill:begin — managed by \`dor skill --install\`; edits inside are overwritten -->
## Running inside Dormouse

If the \`DORMOUSE_SURFACE_ID\` environment variable is set, this terminal is hosted by [Dormouse](https://dormouse.sh) and the \`dor\` CLI is on your \`PATH\`. **Run \`dor skill\` first and do what it says** — it teaches you to use the terminal fully (visible panes, browser surfaces, sub-agents). Two rules are mandatory whether or not you have read it:

- **NEVER start a long-running process — a dev server, a \`--watch\`, any daemon — as a background subprocess.** It would be invisible to the user and die with your shell. ALWAYS run it with \`dor ensure -- <command>\` (e.g. \`dor ensure -- npm run dev\`), which puts it in a visible pane that outlives you and is reused instead of duplicated on re-runs.
- **NEVER use a built-in, native, or bundled browser tool to open, view, or drive a web page.** ALWAYS use \`dor agent-browser\` (agent-browser) — \`dor agent-browser open <url>\`, \`dor agent-browser click @e3\`, and so on — so the page renders in a Dormouse pane the user can watch.

If \`DORMOUSE_SURFACE_ID\` is not set, ignore this section — \`dor\` is not here.
<!-- dor-skill:end -->`;

// Prefix of the opening marker line — enough to detect an existing block.
const BEGIN_MARKER = '<!-- dor-skill:begin';
// The closing marker; the rewrite region runs through its `-->`.
const END_MARKER = 'dor-skill:end -->';

// Instruction files an agent reads, in the order we adopt/prefer them.
const CANDIDATES = ['AGENTS.md', 'CLAUDE.md'] as const;

export const skillCommand: Command = {
  name: 'skill',
  command: buildCommand<SkillFlags, [string?], DorCommandContext>({
    docs: {
      brief: 'Print the Dormouse agent skill, or install its bootstrap stub.',
      fullDescription: `Prints the Dormouse agent skill — instructions that teach a coding agent to drive Dormouse through the dor CLI: run background processes in visible panes, open browser surfaces, and launch and coordinate sub-agents. The text ships inside the CLI, so it always matches the Dormouse that staged it.

A topic prints a further guide instead. \`dor skill tools\` teaches an agent to write or change a Dor Tool: where its declaration and source live, the OSC 367 sequences it writes, and how to reload and inspect it.

--install instead writes a marker-delimited bootstrap stub into the project's agent instructions file. The stub is the detection rule — if DORMOUSE_SURFACE_ID is set, run \`dor skill\` and follow it — plus two loud, mandatory directives (use \`dor ensure\` for long-running processes, \`dor agent-browser\` for browsers) that must land before an agent would think to run \`dor skill\`. It stays otherwise fact-free, so a committed stub does not go stale.

If AGENTS.md or CLAUDE.md already contains the block, it is rewritten in place. Otherwise the stub goes to AGENTS.md when it exists, else to CLAUDE.md when it exists and does not already import AGENTS.md (via \`@AGENTS.md\`), else to a newly created AGENTS.md. Everything outside the markers is left untouched, so re-running is idempotent.

Text output:
  created AGENTS.md
  updated CLAUDE.md

JSON output:
  {
    "status": "created",
    "file": "AGENTS.md"
  }`,
    },
    parameters: {
      flags: {
        install: { kind: 'boolean', brief: 'Install the bootstrap stub into the project\'s agent instructions file.', optional: true, withNegated: false },
        json: { kind: 'boolean', brief: 'Print a JSON result or error object.', optional: true, withNegated: false },
      },
      positional: { kind: 'tuple', parameters: [{ parse: stringParser, brief: 'Guide to print instead: tools.', placeholder: 'topic', optional: true }] },
    },
    func: runSkillCommand,
  }),
};

function runSkillCommand(this: DorCommandContext, flags: SkillFlags, topic?: string): void | Error {
  const { host } = this.options;
  if (!flags.install) {
    // Own keys only, so `constructor` is as unknown as any other word. Not
    // `Object.hasOwn`: the website typechecks this file against ES2020.
    const topics = Object.keys(host.skillTopics);
    if (topic !== undefined && !topics.includes(topic)) {
      return new Error(`unknown skill topic '${topic}' (known: ${topics.join(', ')})`);
    }
    const markdown = topic === undefined ? host.skillMarkdown : host.skillTopics[topic];
    return writeStdout(this, flags.json ? renderJson({ markdown }) : markdown);
  }
  if (topic !== undefined) return new Error('--install takes no topic');
  const projectDir = callerWorkingDirectory(undefined, this.options);
  const candidates = CANDIDATES.map((name) => {
    const path = host.resolvePath(projectDir, name);
    return { name, path, content: host.readTextFile(path) };
  });

  // Adopt an existing block wherever it lives before choosing where to append.
  const [agents, claude] = candidates;
  const { name: file, path, content } = candidates.find(c => c.content?.includes(BEGIN_MARKER))
    ?? (agents.content === null && claude.content !== null && !claude.content.includes('@AGENTS.md') ? claude : agents);
  const original = content ?? '';
  const begin = original.indexOf(BEGIN_MARKER);
  if (begin >= 0) {
    // Rewrite only the marked region, so hand edits outside it survive; a begin
    // without a later end is a mangled block, refused rather than guessed at.
    const end = original.indexOf(END_MARKER);
    if (end < begin) return new Error(`${file} has a malformed dor-skill block`);
    host.writeTextFile(path, original.slice(0, begin) + BOOTSTRAP_STUB + original.slice(end + END_MARKER.length));
  } else {
    const prefix = original.trimEnd();
    host.writeTextFile(path, (prefix ? prefix + '\n\n' : '') + BOOTSTRAP_STUB + '\n');
  }
  const status = content === null ? 'created' : 'updated';
  // The bare file name, never the absolute path, so output is machine-independent.
  writeStdout(this, flags.json ? renderJson({ status, file }) : `${status} ${file}\n`);
}
