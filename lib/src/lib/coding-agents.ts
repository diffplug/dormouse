/** Built-in CLI integrations. See docs/compatible-agents.md for adding one.
 * Keep this module platform-independent, import-free, and erasable TypeScript:
 * the documentation tests also read it directly with Node's type stripping. */
export interface CodingAgent {
  name: string;
  commands: readonly string[];
  /** A positional subcommand (codex) or long option; the ID is always required. */
  resume: string;
  /** IDs are UUIDs unless the agent opts out: any other token after the resume
   *  invocation names no conversation (Codex 0.160 also prints `codex resume and
   *  select <thread>`). `opaque` accepts any id-shaped token instead. */
  id?: 'opaque';
}

export const CODING_AGENTS: readonly CodingAgent[] = [
  { name: 'Claude Code', commands: ['claude'], resume: '--resume' },
  { name: 'Codex', commands: ['codex'], resume: 'resume' },
  { name: 'Pi', commands: ['pi'], resume: '--session' },
  { name: 'GitHub Copilot', commands: ['copilot'], resume: '--resume' },
  { name: 'Antigravity', commands: ['agy'], resume: '--conversation' },
  { name: 'Warp', commands: ['warp'], resume: '--resume' },
  { name: 'Cursor', commands: ['agent', 'cursor-agent'], resume: '--resume' },
  { name: 'Muse', commands: ['muse'], resume: 'resume' },
];

