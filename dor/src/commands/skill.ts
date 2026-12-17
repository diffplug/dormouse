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

--global installs for you rather than one project, into each coding agent whose home exists: the same block in the instructions file the agent always loads (~/.claude/CLAUDE.md, ~/.codex/AGENTS.md), plus a \`dormouse\` skill pointing at \`dor skill\` (~/.claude/skills/dormouse, ~/.agents/skills/dormouse). --remove --global takes both out. Settings → Agent skills shows the same state.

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
  const json = flags.json === true;
  if (flags.install === true && flags.remove === true) return new Error('choose --install or --remove');
  if (flags.install === true || flags.remove === true) {
    if (topic !== undefined) return new Error(`--${flags.install === true ? 'install' : 'remove'} takes no topic`);
    if (flags.global === true) return changeGlobal(this, flags.install === true ? 'install' : 'remove', json);
    return flags.install === true ? installStub(this, json) : removeStub(this, json);
  }
  if (flags.global === true) return new Error('--global goes with --install or --remove');
  const { skillMarkdown, skillTopics } = this.options.host;
  // Own keys only, so `constructor` is as unknown as any other word.
  const topics = Object.keys(skillTopics);
  if (topic !== undefined && !topics.includes(topic)) {
    return new Error(`unknown skill topic '${topic}' (known: ${topics.join(', ')})`);
  }
  const markdown = topic === undefined ? skillMarkdown : skillTopics[topic];
  writeStdout(this, json ? renderJson({ markdown }) : markdown);
  return undefined;
}

function projectFiles(context: DorCommandContext) {
  const { host } = context.options;
  const projectDir = callerWorkingDirectory(undefined, context.options);
  return CANDIDATES.map((name) => {
    const path = host.resolvePath(projectDir, name);
    return { name, path, content: host.files.read(path) };
  });
}

function installStub(context: DorCommandContext, json: boolean): void | Error {
  const { files } = context.options.host;
  const candidates = projectFiles(context);
  // Rewrite an existing block wherever it already lives; otherwise append to
  // AGENTS.md when it exists, else CLAUDE.md unless it already imports
  // AGENTS.md, else create AGENTS.md.
  const [agents, claude] = candidates;
  const target = candidates.find((candidate) => hasStub(candidate.content))
    ?? (agents.content === null && claude.content !== null && !claude.content.includes('@AGENTS.md') ? claude : agents);
  const next = upsertStub(target.content ?? '', target.name);
  if (next instanceof Error) return next;
  files.write(target.path, next);
  return renderChange(context, target.content === null ? 'created' : 'updated', target.name, json);
}

function removeStub(context: DorCommandContext, json: boolean): void | Error {
  const { files } = context.options.host;
  const target = projectFiles(context).find((candidate) => hasStub(candidate.content));
  if (!target) return new Error('no dor-skill block in AGENTS.md or CLAUDE.md');
  const next = stripStub(target.content!, target.name);
  if (next instanceof Error) return next;
  if (next === '') files.remove(target.path);
  else files.write(target.path, next!);
  return renderChange(context, next === '' ? 'removed' : 'updated', target.name, json);
}

/** The user-level install, for every agent found; removal, for every agent. */
function changeGlobal(context: DorCommandContext, op: 'install' | 'remove', json: boolean): void | Error {
  const { host } = context.options;
  // Never \$HOME: Git Bash spells it as a POSIX path, and every agent reads the OS home.
  const home = host.homedir();
  const agents = agentSkillsStatus(host.files, home);
  const targets = op === 'remove' ? agents : agents.filter((agent) => agent.state !== 'not-found');
  if (targets.length === 0) {
    return new Error(`no coding agent found: looked for ${agents.map((agent) => agent.label).join(' and ')} in ${home}`);
  }
  for (const agent of targets) {
    const failed = op === 'install' ? installAgentSkill(host.files, home, agent.id) : removeAgentSkill(host.files, home, agent.id);
    if (failed) return failed;
  }
  renderAgents(context, agentSkillsStatus(host.files, home), json);
  return undefined;
}

// Report the bare file name only — never the absolute path — so output stays
// machine-independent.
function renderChange(context: DorCommandContext, status: 'created' | 'updated' | 'removed', file: string, json: boolean): void {
  writeStdout(context, json ? renderJson({ status, file }) : `${status} ${file}\n`);
}

function renderAgents(context: DorCommandContext, agents: AgentSkillStatus[], json: boolean): void {
  if (json) return writeStdout(context, renderJson({ agents }));
  const width = Math.max(...agents.map((agent) => agent.label.length));
  writeStdout(context, agents.map((agent) => {
    const where = agent.state === 'not-found' || agent.state === 'missing' ? '' : `  ${agent.skillFile}, ${agent.instructionsFile}`;
    return `${agent.label.padEnd(width)}  ${agent.state}${where}\n`;
  }).join(''));
}
