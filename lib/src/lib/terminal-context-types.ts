/** Host-owned auxiliary identity survives live renderer reconnection. */
export interface AuxIdentity { parentId: string }
export type TerminalContextRequest =
  | { op: 'info'; id: string }
  | { op: 'promote'; id: string; restore?: AuxIdentity }
  | { op: 'openDirectory'; id: string; path: string }
  /** Shows a file in the host's file manager, never opening it. */
  | { op: 'revealFile'; id: string; path: string }
  /** Whether the PTY's shell process runs in `path`, compared by canonical path on the host. */
  | { op: 'runsIn'; id: string; path: string }
  /** The outermost process beneath the PTY's shell whose executable is one of
   *  `commands`. The host scans for it once per `run` (the running command's
   *  start) that finds none, and keeps one it found while that process lives. */
  | { op: 'agent'; id: string; commands: string[]; run: number }
  | { op: 'home' };
/** Each operation fills only the fields it answers. */
export interface TerminalContextInfo {
  error?: string;
  /** `home`: the host's home directory. */
  home?: string;
  /** `home`: the host machine's name, for telling a local OSC 7 from a remote one. */
  hostname?: string;
  /** `info`: null means inspection failed; never treat that as idle. */
  busy?: boolean | null;
  /** `runsIn`: null where the host cannot read the process directory (Windows). */
  runsIn?: boolean | null;
  /** `agent`: the process found, its `command` lowercased; null when none runs. */
  agent?: { pid: number; command: string } | null;
}
