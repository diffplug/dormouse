import type { GitDirInfo } from './platform/git-types';
import { cwdDisplay, cwdIdentity, type CwdState } from './terminal-state';

/** One member terminal's say in its Workspace's name, in member order. */
export interface AutoNameVote {
  cwd: CwdState;
  /** The repository holding `cwd`, or null outside one (and for every remote cwd). */
  git: GitDirInfo | null;
}

/**
 * The name a Workspace's terminals give it (`docs/specs/layout.md` → "Workspace
 * names"), or null when no terminal has reported a directory, which keeps the
 * current name.
 *
 * Any vote inside a repository makes it `repo @ branch`, outvoting every
 * directory outside one; otherwise it is the most common directory, counted by
 * identity so two unrelated `src/` folders never pool. A tie keeps `incumbent`
 * when it is among the tied names, else goes to the earliest member's.
 */
export function deriveWorkspaceAutoName(votes: readonly AutoNameVote[], incumbent: string, homePath?: string): string | null {
  const byRepo = votes.some(vote => vote.git !== null);
  // Insertion order breaks ties between challengers.
  const tallies = new Map<string, { label: string; count: number }>();
  let best = 0;
  for (const { git, cwd } of votes) {
    if (byRepo && !git) continue;
    const key = git ? `${git.repo} @ ${git.branch}` : cwdIdentity(cwd);
    let tally = tallies.get(key);
    if (!tally) {
      const home = !git && !cwd.isRemote && cwdDisplay(cwd, { style: 'full', homePath }) === '~';
      tally = { label: git ? key : home ? '~' : cwdDisplay(cwd, { style: 'basename' }), count: 0 };
      tallies.set(key, tally);
    }
    best = Math.max(best, ++tally.count);
  }
  let first: string | null = null;
  for (const { label, count } of tallies.values()) {
    if (count !== best) continue;
    if (label === incumbent) return label;
    first ??= label;
  }
  return first;
}
