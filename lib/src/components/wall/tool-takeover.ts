/**
 * The take-over gate: `dor tool` or `dor open` typed alone at a prompt runs the
 * tool in that pane instead of splitting (`docs/specs/dor-tool.md` -> Take-over).
 *
 * Pure predicates over facts the host has already read, so the placement rule is
 * testable without a Wall: the handler in `use-dor-control.ts` gathers the
 * facts, this decides, and the handshake that follows is the handler's.
 */
import type { SurfaceKind } from 'dor/commands/types';
import { canonicalDorVerb } from 'dor/protocol';
import { commandProgramName, primaryCommandTokens } from '../../lib/terminal-state';

/** Shell syntax that can make one line more than one command: separators,
 *  pipelines, backgrounding, redirection, substitution. Tested against the raw
 *  line, so quoting is not unpicked (rationale). */
const COMPOUND_SYNTAX = /[;&|<>()`\n\r]/;

/**
 * Whether the shell reported running exactly one command and that command is
 * the requested `dor` verb or its alias — the human-intent signal, not a security boundary
 * (`docs/specs/dor-tool.md` -> Take-over). Case folds on the launcher, which is
 * a filename; the requested verb must match exactly.
 */
export function isNakedToolInvocation(rawCommandLine: string | null | undefined, verb: 'tool' | 'open' = 'tool'): boolean {
  const line = rawCommandLine?.trim();
  if (!line || COMPOUND_SYNTAX.test(line)) return false;
  const [launcher, commandVerb] = primaryCommandTokens(line);
  return canonicalDorVerb(commandVerb ?? '') === verb && commandProgramName(launcher ?? '').toLowerCase() === 'dor';
}

/** What the placement rule reads. Every field is already known to the handler. */
export interface ToolTakeoverGate {
  /** The `dor` verb the request came from. */
  verb: 'tool' | 'open';
  /** Whether a terminal link, a Tool's OSC 367 `open`, or a page's document
   *  link asked for the open, rather than a `dor` typed in the caller: a
   *  shell's reported line is output's to claim, so only these say who asked. */
  linked: boolean;
  /** `--from`: an explicit placement, which take-over must not override. */
  explicitSurface: boolean;
  /** `--minimize`: a request for a background Surface, which the caller is not. */
  minimized: boolean;
  /** `--preview`: a request for the preview slot, which always gets its own pane. */
  preview: boolean;
  /** Whether the answering Workspace is the active one — a pane a human is
   *  typing in is on screen. */
  workspaceActive: boolean;
  /** Whether the caller is a laid-out pane of that Workspace, neither a Door
   *  nor on its way out. */
  visible: boolean;
  /** The caller's Surface kind; only a plain terminal may transform. */
  kind: SurfaceKind;
  /** Whether the host can see the caller's prompt (`hasLaunchPrompt`):
   *  integration, or cmd's learned prompt. The naked test and the
   *  prompt-return handshake both read it. */
  launchable: boolean;
  /** The command line the caller's shell reports running, or null. */
  rawCommandLine: string | null;
  /** Whether the tool's resolved cwd is the caller pane's own directory: the
   *  command is typed into that shell, so it runs where the shell already is. */
  cwdMatches: boolean;
  /** An existing aux terminal belongs to the plain terminal. Preserve it. */
  auxPresent: boolean;
}

/**
 * Whether the caller's own shell is one the host may type into: a pane whose
 * prompt it can see and whose reported line is this invocation and nothing
 * else. Take-over cannot proceed without it.
 */
function callerTypedTool(gate: ToolTakeoverGate): boolean {
  return !gate.linked && gate.launchable && isNakedToolInvocation(gate.rawCommandLine, gate.verb);
}

/**
 * Whether this Tool launch transforms its calling pane into the tool. Every
 * condition is conservative — failing one is a split, which is never wrong
 * (rationale).
 */
export function toolTakesOverCaller(gate: ToolTakeoverGate): boolean {
  return gate.workspaceActive
    && !gate.explicitSurface
    && !gate.minimized
    && !gate.preview
    && callerStillPlaceable(gate)
    && callerTypedTool(gate);
}

/**
 * The placement facts that can change while the caller's shell returns to its
 * prompt, re-read once it has: still a pane, still a plain terminal
 * with no aux terminal, still in the tool's directory. The command line is not among them —
 * by then it has finished. Workspace activation is only an initial gate.
 */
export function callerStillPlaceable(gate: ToolTakeoverGate): boolean {
  return gate.visible
    && gate.cwdMatches
    && gate.kind === 'terminal'
    && !gate.auxPresent;
}
