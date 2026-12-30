/**
 * Dormouse's agent bootstrap: the marker-delimited block `dor skill --install`
 * writes into a project's instructions file, and the user-level install that
 * puts the same block plus a `dormouse` skill into each coding agent's home
 * (`docs/specs/dor-cli.md` -> "Agent Skill"). Pure: the caller supplies the
 * files, so `dor`, both hosts, and the website playground share it.
 */

/** The opening marker line's prefix: enough to find an existing block. */
const BEGIN_MARKER = '<!-- dor-skill:begin';
/**
 * Bump on any change to {@link BOOTSTRAP_STUB} or {@link SKILL_MD}; both carry
 * it, so a build older than the one that installed them leaves them alone.
 */
export const SKILL_REVISION = 1;
/** A file's revision: `dor-skill:begin r<n>` in the block, `dor-skill r<n>` in the skill. */
const REVISION = /dor-skill(?::begin)? r(\d+)/;
/** The closing marker; a block runs through its `-->`. */
const END_MARKER = 'dor-skill:end -->';

// Only the two pre-skill directives (`dor ensure`, `dor agent-browser`) may join
// the detection rule (docs/specs/dor-cli.md -> "Agent Skill").
export const BOOTSTRAP_STUB = `<!-- dor-skill:begin r${SKILL_REVISION} — managed by \`dor skill --install\`; edits inside are overwritten -->
## Running inside Dormouse

If the \`DORMOUSE_SURFACE_ID\` environment variable is set, this terminal is hosted by [Dormouse](https://dormouse.sh) and the \`dor\` CLI is on your \`PATH\`. **Run \`dor skill\` first and do what it says** — it teaches you to use the terminal fully (visible panes, browser surfaces, sub-agents). Two rules are mandatory whether or not you have read it:

- **NEVER start a long-running process — a dev server, a \`--watch\`, any daemon — as a background subprocess.** It would be invisible to the user and die with your shell. ALWAYS run it with \`dor ensure -- <command>\` (e.g. \`dor ensure -- npm run dev\`), which puts it in a visible pane that outlives you and is reused instead of duplicated on re-runs.
- **NEVER use a built-in, native, or bundled browser tool to open, view, or drive a web page.** ALWAYS use \`dor agent-browser\` (agent-browser) — \`dor agent-browser open <url>\`, \`dor agent-browser click @e3\`, and so on — so the page renders in a Dormouse pane the user can watch.

If \`DORMOUSE_SURFACE_ID\` is not set, ignore this section — \`dor\` is not here.
<!-- dor-skill:end -->`;

/** The user-level skill: a pointer at `dor skill`, which carries the content. */
export const SKILL_MD = `---
name: dormouse
description: Drive Dormouse, the terminal this session runs in, through its dor CLI — visible panes for dev servers and watchers, browser panes the user can watch, sub-agents. Use whenever the DORMOUSE_SURFACE_ID environment variable is set; ignore it otherwise.
---
<!-- Installed by Dormouse (dor-skill r${SKILL_REVISION}). Remove it in Dormouse's Settings → Agent skills, or with \`dor skill --remove --global\`. -->

If the \`DORMOUSE_SURFACE_ID\` environment variable is set, run \`dor skill\` and follow the guide it prints. The guide ships with the \`dor\` on your \`PATH\`, so it describes the Dormouse you are running in.

If \`DORMOUSE_SURFACE_ID\` is not set, this terminal is not in Dormouse: ignore this skill.
`;

/** `content` with the block written in place, or appended when it has none. */
export function upsertStub(content: string, name: string): string | Error {
  const span = stubSpan(content, name);
  if (span instanceof Error) return span;
  if (span) return content.slice(0, span.begin) + BOOTSTRAP_STUB + content.slice(span.end);
  if (content.trim() === '') return `${BOOTSTRAP_STUB}\n`;
  return `${content.trimEnd()}\n\n${BOOTSTRAP_STUB}\n`;
}

/** `content` without the block and the blank lines that set it apart, or null when it had none. */
export function stripStub(content: string, name: string): string | null | Error {
  const span = stubSpan(content, name);
  if (span instanceof Error || span === null) return span;
  const before = content.slice(0, span.begin).trimEnd();
  const after = content.slice(span.end).trim();
  return [before, after].filter(Boolean).join('\n\n') + (before || after ? '\n' : '');
}

export function hasStub(content: string | null): boolean {
  return content?.includes(BEGIN_MARKER) ?? false;
}

// A begin without a well-ordered end means someone mangled the block, so refuse
// rather than guess.
function stubSpan(content: string, name: string): { begin: number; end: number } | null | Error {
  const begin = content.indexOf(BEGIN_MARKER);
  if (begin === -1) return null;
  const end = content.indexOf(END_MARKER, begin);
  if (end === -1) return new Error(`${name} has a malformed dor-skill block`);
  return { begin, end: end + END_MARKER.length };
}

/** What the user-level install reads and writes. */
export interface SkillFiles {
  /** A text file's contents, or null when it does not exist. */
  read(path: string): string | null;
  /** Writes the file, creating its parent directories. */
  write(path: string, text: string): void;
  /** Removes a file, or a directory once empty; absent is fine. */
  remove(path: string): void;
  isDirectory(path: string): boolean;
  /** This platform's `path.resolve` of the `/`-separated `path` against `base`. */
  resolve(base: string, path: string): string;
}

export type AgentId = 'claude' | 'codex' | 'gemini';

/** Home-relative and `/`-separated: each agent's home, the skill, the file it always loads. */
const AGENTS: ReadonlyArray<{ id: AgentId; label: string; home: string; skillDir: string; instructions: string }> = [
  { id: 'claude', label: 'Claude Code', home: '.claude', skillDir: '.claude/skills/dormouse', instructions: '.claude/CLAUDE.md' },
  // ~/.agents/skills is the cross-agent folder: Codex, Gemini CLI (before its
  // own ~/.gemini/skills), and the Antigravity app, which never reads that one.
  { id: 'codex', label: 'Codex', home: '.codex', skillDir: '.agents/skills/dormouse', instructions: '.codex/AGENTS.md' },
  // Gemini CLI reads only GEMINI.md unless configured otherwise; Antigravity reads it and AGENTS.md.
  { id: 'gemini', label: 'Gemini and Antigravity', home: '.gemini', skillDir: '.agents/skills/dormouse', instructions: '.gemini/GEMINI.md' },
];

/**
 * - `not-found`: the agent's home is absent, so it is not installed here.
 * - `missing`: neither the skill nor the block is there.
 * - `outdated`: one is there, but the pair differs from this build's.
 * - `installed`: each is this build's text exactly, or a later build's revision.
 */
export type AgentSkillState = 'not-found' | 'missing' | 'outdated' | 'installed';

export interface AgentSkillStatus {
  id: AgentId;
  label: string;
  state: AgentSkillState;
  /** `~/`-relative, for display. */
  skillFile: string;
  instructionsFile: string;
}

export type AgentSkillsRequest = { op: 'status' } | { op: 'install' | 'remove'; agent: AgentId };

export function isAgentSkillsRequest(value: unknown): value is AgentSkillsRequest {
  const request = value as AgentSkillsRequest | null;
  if (request?.op === 'status') return true;
  return (request?.op === 'install' || request?.op === 'remove') && AGENTS.some((agent) => agent.id === request.agent);
}

function agentFiles(files: SkillFiles, home: string, agent: typeof AGENTS[number]) {
  return {
    home: files.resolve(home, agent.home),
    skillDir: files.resolve(home, agent.skillDir),
    skillFile: files.resolve(home, `${agent.skillDir}/SKILL.md`),
    instructions: files.resolve(home, agent.instructions),
  };
}

/** Whether another agent sharing `agent`'s skill folder has its block, so the skill there is that agent's too. */
function sharedSkillInUse(files: SkillFiles, home: string, agent: typeof AGENTS[number]): boolean {
  return AGENTS.some((other) => other !== agent && other.skillDir === agent.skillDir
    && hasStub(files.read(agentFiles(files, home, other).instructions)));
}

export function agentSkillsStatus(files: SkillFiles, home: string): AgentSkillStatus[] {
  return AGENTS.map((agent) => {
    const paths = agentFiles(files, home, agent);
    const skill = files.read(paths.skillFile);
    const instructions = files.read(paths.instructions);
    // A shared skill another agent uses is no sign of an install for this one.
    const ownSkill = skill !== null && (hasStub(instructions) || !sharedSkillInUse(files, home, agent));
    const span = instructions === null ? null : stubSpan(instructions, paths.instructions);
    const block = span && !(span instanceof Error) ? instructions!.slice(span.begin, span.end) : null;
    const current = isCurrent(skill, SKILL_MD) && isCurrent(block, BOOTSTRAP_STUB);
    const any = ownSkill || hasStub(instructions);
    const state: AgentSkillState = current ? 'installed'
      : any ? 'outdated'
        : files.isDirectory(paths.home) ? 'missing' : 'not-found';
    return {
      id: agent.id,
      label: agent.label,
      state,
      skillFile: `~/${agent.skillDir}/SKILL.md`,
      instructionsFile: `~/${agent.instructions}`,
    };
  });
}

/** Whether `text` is this build's `ours`, or a later build's revision of it. */
function isCurrent(text: string | null, ours: string): boolean {
  return text !== null && (text === ours || Number(REVISION.exec(text)?.[1] ?? 0) > SKILL_REVISION);
}

/** Writes this build's skill and block for `id`, wherever the agent's home is. */
export function installAgentSkill(files: SkillFiles, home: string, id: AgentId): void | Error {
  const paths = agentFiles(files, home, AGENTS.find((agent) => agent.id === id)!);
  const next = upsertStub(files.read(paths.instructions) ?? '', paths.instructions);
  if (next instanceof Error) return next;
  files.write(paths.skillFile, SKILL_MD);
  files.write(paths.instructions, next);
}

/**
 * Removes the block, an instructions file the block alone made, and the skill
 * unless another agent sharing its folder still has its block.
 */
export function removeAgentSkill(files: SkillFiles, home: string, id: AgentId): void | Error {
  const agent = AGENTS.find((each) => each.id === id)!;
  const paths = agentFiles(files, home, agent);
  const instructions = files.read(paths.instructions);
  const next = instructions === null ? null : stripStub(instructions, paths.instructions);
  if (next instanceof Error) return next;
  if (!sharedSkillInUse(files, home, agent)) {
    files.remove(paths.skillFile);
    files.remove(paths.skillDir);
  }
  if (next === '') files.remove(paths.instructions);
  else if (next !== null) files.write(paths.instructions, next);
}
