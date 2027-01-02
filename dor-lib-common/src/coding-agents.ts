/** Built-in CLI integrations, shared by the lib's resume detection and `dor chat`.
 * See docs/compatible-agents.md for adding one. Keep this module platform-independent,
 * import-free, and erasable TypeScript: the documentation tests also read it directly
 * with Node's type stripping. */
export interface CodingAgent {
  name: string;
  commands: readonly string[];
  /** A positional subcommand (codex) or long option; the ID is always required. */
  resume: string;
  /** IDs are UUIDs unless the agent opts out: any other token after the resume
   *  invocation names no conversation (Codex 0.160 also prints `codex resume and
   *  select <thread>`). `opaque` accepts any id-shaped token instead. */
  id?: 'opaque';
  /** The chat owner `dor` reads this agent's conversations with
   *  (docs/specs/chat.md -> "Owners"); absent, the agent has no chats. */
  chat?: 'claude' | 'codex';
  /** What goes between the command and the ID to resume a chat on a new branch,
   *  leaving the original as it was; required with `chat`. */
  fork?: readonly string[];
}

/** The argv that resumes conversation `id`, or (`fork`) branches it. */
export function agentCommand(agent: CodingAgent, id: string, fork = false): string[] {
  return [agent.commands[0], ...(fork ? agent.fork ?? [] : [agent.resume]), id];
}

/** Whether `dor` itself tells what started a `claude` or `codex` session, from the mark it records
 *  (Claude's `entrypoint`, Codex's `originator`; null when it records none): a Tool may claim only
 *  the sessions whose mark is not one of these (docs/specs/chat.md -> "Tool owners"). */
export function ownSessionMark(owner: 'claude' | 'codex', mark: string | null): boolean {
  if (mark === null) return true;
  return owner === 'claude' ? mark === 'cli' || mark.startsWith('sdk-') : CODEX_ORIGINATORS.includes(mark);
}

/** The Codex CLI's, its `exec`'s, its VS Code extension's, and the Codex plugin for Claude Code's. */
const CODEX_ORIGINATORS = ['codex-tui', 'codex_cli_rs', 'codex_exec', 'codex_vscode', 'Claude Code'];

export const CODING_AGENTS: readonly CodingAgent[] = [
  { name: 'Claude Code', commands: ['claude'], resume: '--resume', chat: 'claude', fork: ['--fork-session', '--resume'] },
  { name: 'Codex', commands: ['codex'], resume: 'resume', chat: 'codex', fork: ['fork'] },
  { name: 'Pi', commands: ['pi'], resume: '--session' },
  { name: 'GitHub Copilot', commands: ['copilot'], resume: '--resume' },
  { name: 'Antigravity', commands: ['agy'], resume: '--conversation' },
  { name: 'Warp', commands: ['warp'], resume: '--resume' },
  { name: 'Cursor', commands: ['agent', 'cursor-agent'], resume: '--resume' },
  { name: 'Muse', commands: ['muse'], resume: 'resume' },
];

