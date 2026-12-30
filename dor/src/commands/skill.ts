/** Print the bundled Dormouse agent skill, or install or remove its bootstrap stub. */

import { buildCommand } from '@stricli/core';
import type { Command, DorCommandContext } from './types.js';
import {
  agentSkillsStatus,
  hasStub,
  installAgentSkill,
  removeAgentSkill,
  stripStub,
  upsertStub,
  type AgentSkillStatus,
} from 'dor-lib-common/agent-skills';
import { callerWorkingDirectory, renderJson, stringParser, writeStdout } from './shared.js';

interface SkillFlags {
  readonly install?: boolean;
  readonly remove?: boolean;
  readonly global?: boolean;
  readonly json?: boolean;
}

// Instruction files an agent reads, in the order we adopt/prefer them.
const CANDIDATES = ['AGENTS.md', 'CLAUDE.md'] as const;

export const skillCommand: Command = {
  name: 'skill',
  command: buildCommand<SkillFlags, [string?], DorCommandContext>({
    docs: {
      brief: 'Print the Dormouse agent skill, or install or remove its bootstrap stub.',
      fullDescription: `Prints the Dormouse agent skill — instructions that teach a coding agent to drive Dormouse through the dor CLI: run background processes in visible panes, open browser surfaces, and launch and coordinate sub-agents. The text ships inside the CLI, so it always matches the Dormouse that staged it.

A topic prints a further guide instead. \`dor skill tools\` teaches an agent to write or change a Dor Tool: where its declaration and source live, the OSC 367 sequences it writes, and how to reload and inspect it.

--install instead writes a marker-delimited bootstrap stub into the project's agent instructions file. The stub is the detection rule — if DORMOUSE_SURFACE_ID is set, run \`dor skill\` and follow it — plus two loud, mandatory directives (use \`dor ensure\` for long-running processes, \`dor agent-browser\` for browsers) that must land before an agent would think to run \`dor skill\`. It stays otherwise fact-free, so a committed stub does not go stale.

If AGENTS.md or CLAUDE.md already contains the block, it is rewritten in place. Otherwise the stub goes to AGENTS.md when it exists, else to CLAUDE.md when it exists and does not already import AGENTS.md (via \`@AGENTS.md\`), else to a newly created AGENTS.md. Everything outside the markers is left untouched, so re-running is idempotent. --remove takes the block out again, deleting a file it alone made.

--global installs for you rather than one project, into each coding agent whose home exists: the same block in the instructions file the agent always loads (~/.claude/CLAUDE.md, ~/.codex/AGENTS.md, ~/.gemini/GEMINI.md), plus a \`dormouse\` skill pointing at \`dor skill\` (~/.claude/skills/dormouse, or ~/.agents/skills/dormouse, which other agents share). --remove --global takes both out. Settings → Agent skills shows the same state.

Text output:
  created AGENTS.md
  updated CLAUDE.md
  removed AGENTS.md
  Claude Code  installed  ~/.claude/skills/dormouse/SKILL.md, ~/.claude/CLAUDE.md

JSON output:
  {
    "status": "created",
    "file": "AGENTS.md"
  }

With --global, the JSON is \`{ "agents": [...] }\`, each agent's id, label, state (not-found, missing, outdated, installed), skillFile, and instructionsFile.`,
    },
    parameters: {
      flags: {
        install: { kind: 'boolean', brief: 'Install the bootstrap stub into the project\'s agent instructions file.', optional: true, withNegated: false },
        remove: { kind: 'boolean', brief: 'Remove the bootstrap stub --install wrote.', optional: true, withNegated: false },
        global: { kind: 'boolean', brief: 'With --install or --remove: every coding agent of yours, not this project.', optional: true, withNegated: false },
        json: { kind: 'boolean', brief: 'Print a JSON result or error object.', optional: true, withNegated: false },
      },
      positional: { kind: 'tuple', parameters: [{ parse: stringParser, brief: 'Guide to print instead: tools.', placeholder: 'topic', optional: true }] },
    },
    func: runSkillCommand,
  }),
};

function runSkillCommand(this: DorCommandContext, flags: SkillFlags, topic?: string): void | Error {
  const { host } = this.options;
  if (flags.install && flags.remove) return new Error('choose --install or --remove');
  if (flags.install || flags.remove) {
    if (topic !== undefined) return new Error(`--${flags.install ? 'install' : 'remove'} takes no topic`);
    if (flags.global) return changeGlobal(this, flags.install ? 'install' : 'remove', flags.json === true);
    return changeStub(this, flags.install ? 'install' : 'remove', flags.json === true);
  }
  if (flags.global) return new Error('--global goes with --install or --remove');
  // Own keys only, so `constructor` is as unknown as any other word. Not
  // `Object.hasOwn`: the website typechecks this file against ES2020.
  const topics = Object.keys(host.skillTopics);
  if (topic !== undefined && !topics.includes(topic)) {
    return new Error(`unknown skill topic '${topic}' (known: ${topics.join(', ')})`);
  }
  const markdown = topic === undefined ? host.skillMarkdown : host.skillTopics[topic];
  return writeStdout(this, flags.json ? renderJson({ markdown }) : markdown);
}

/** The project install: AGENTS.md or CLAUDE.md, wherever the block already lives. */
function changeStub(context: DorCommandContext, op: 'install' | 'remove', json: boolean): void | Error {
  const { host } = context.options;
  const projectDir = callerWorkingDirectory(undefined, context.options);
  const candidates = CANDIDATES.map((name) => {
    const path = host.resolvePath(projectDir, name);
    return { name, path, content: host.files.read(path) };
  });
  const [agents, claude] = candidates;
  const existing = candidates.find((candidate) => hasStub(candidate.content));
  let status: 'created' | 'updated' | 'removed';
  let target;
  if (op === 'install') {
    // Otherwise append to AGENTS.md when it exists, else CLAUDE.md unless it
    // already imports AGENTS.md, else create AGENTS.md.
    target = existing ?? (agents.content === null && claude.content !== null && !claude.content.includes('@AGENTS.md') ? claude : agents);
    const next = upsertStub(target.content ?? '', target.name);
    if (next instanceof Error) return next;
    host.files.write(target.path, next);
    status = target.content === null ? 'created' : 'updated';
  } else {
    if (!existing) return new Error('no dor-skill block in AGENTS.md or CLAUDE.md');
    target = existing;
    const next = stripStub(target.content!, target.name);
    if (next instanceof Error) return next;
    if (next === '') host.files.remove(target.path);
    else host.files.write(target.path, next!);
    status = next === '' ? 'removed' : 'updated';
  }
  // The bare file name, never the absolute path, so output is machine-independent.
  return writeStdout(context, json ? renderJson({ status, file: target.name }) : `${status} ${target.name}\n`);
}

/** The user-level install, for every agent found; removal, for every agent. */
function changeGlobal(context: DorCommandContext, op: 'install' | 'remove', json: boolean): void | Error {
  const { host } = context.options;
  // Never $HOME: Git Bash spells it as a POSIX path, and every agent reads the OS home.
  const home = host.homedir();
  const agents = agentSkillsStatus(host.files, home);
  const targets = op === 'remove' ? agents : agents.filter((agent) => agent.state !== 'not-found');
  if (targets.length === 0) {
    return new Error(`no coding agent found: looked for ${agents.map((agent) => agent.label).join(', ')} in ${home}`);
  }
  for (const agent of targets) {
    const failed = op === 'install' ? installAgentSkill(host.files, home, agent.id) : removeAgentSkill(host.files, home, agent.id);
    if (failed) return failed;
  }
  return renderAgents(context, agentSkillsStatus(host.files, home), json);
}

function renderAgents(context: DorCommandContext, agents: AgentSkillStatus[], json: boolean): void {
  if (json) return writeStdout(context, renderJson({ agents }));
  const width = Math.max(...agents.map((agent) => agent.label.length));
  writeStdout(context, agents.map((agent) => {
    const where = agent.state === 'not-found' || agent.state === 'missing' ? '' : `  ${agent.skillFile}, ${agent.instructionsFile}`;
    return `${agent.label.padEnd(width)}  ${agent.state}${where}\n`;
  }).join(''));
}
