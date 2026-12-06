import type { TerminalWebglRenderer } from './terminal-webgl';
import type { SerializeAddon } from '@xterm/addon-serialize';
import type { AuxIdentity } from './terminal-context-types';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { ShellCommandKind } from 'dor/commands/shell-quote';

export interface TerminalEntry {
  aux?: AuxIdentity;
  auxBusy?: boolean;
  inputVersion?: number;
  /** The shell this Session launched, when one was named. */
  shell?: string;
  /** Parser family of the shell this Session launched. Unlike the app-global
   *  default, this remains stable when the user selects a different shell for
   *  future Sessions. */
  shellKind: ShellCommandKind;
  terminal: Terminal;
  fit: FitAddon;
  element: HTMLDivElement;
  cleanup: () => void;
  isReplaying: boolean;
  untouched: boolean;
  /** Renderer ownership follows mount/unmount rather than terminal lifetime. */
  webglRenderer?: TerminalWebglRenderer;
  /** Reads the buffer back as the escape stream that rebuilds it, for a
   *  transfer (`serializeTerminal`). Loaded at create: it costs nothing idle. */
  serialize: SerializeAddon;
  /**
   * The PTY process has exited (onPtyExit fired or resume restored it as
   * exited) but the pane lingers in the registry showing "[Process exited…]".
   * The directory reports this surface as `alive: false` so the phone's picker
   * stops offering it as attachable.
   */
  exited?: boolean;
  /** How many PTYs this Session has respawned: a write decided on before a
   *  respawn is not the new PTY's. */
  spawns?: number;
  /** The last keyed launch typed here: its id, and the bare command a report
   *  of its key's statement alone stands for (`withoutToolLaunch`). */
  launch?: { launch: string; command: string };
}

export interface TerminalOverlayDims {
  cols: number;
  rows: number;
  viewportY: number;
  baseY: number;
  /** The terminal element's box in viewport (fixed-position) coordinates;
   *  `gridLeft` / `gridTop` are relative to its corner. */
  elementLeft: number;
  elementTop: number;
  elementWidth: number;
  elementHeight: number;
  cellWidth: number;
  cellHeight: number;
  gridLeft: number;
  gridTop: number;
}

export interface PendingShellOpts {
  aux?: AuxIdentity;
  shell?: string;
  args?: string[];
  cwd?: string;
  title?: string;
  untouched?: boolean;
  /** Raw command string typed into the spawned interactive shell once it reaches a prompt; seeded as the pane's command run. */
  command?: string;
  /**
   * `dor ensure` surface: the command must only be typed once OSC 633 shell
   * integration is confirmed, and dropped (never typed) otherwise — so a shell
   * with no integration (e.g. cmd.exe) can't half-run an untrackable command.
   * `dor split` leaves this unset and types best-effort into any shell.
   */
  requireIntegration?: boolean;
}

export const registry = new Map<string, TerminalEntry>();

/** Whether an aux terminal Session may hold running work: anything short of the
 *  host's answer that it is idle, unless it has exited. */
export function auxMayBeBusy(entry: TerminalEntry): boolean {
  return !entry.exited && entry.auxBusy !== false;
}

/** Human input reached this Session: it is no longer `untouched`, which is
 *  what lets a close skip its confirmation (`docs/specs/layout.md` → "Kill
 *  confirmation"). Here, beside the registry, so a host adapter can call it
 *  without the terminal lifecycle. */
export function markSessionTouched(id: string): void {
  const entry = registry.get(id);
  if (!entry) return;
  entry.inputVersion = (entry.inputVersion ?? 0) + 1;
  const flipped = entry.untouched;
  entry.untouched = false;
  if (entry.aux) entry.auxBusy = undefined;
  if (flipped) for (const listener of touchedListeners) listener(id);
}

const touchedListeners = new Set<(id: string) => void>();

/** Hears a Session's one flip from `untouched`, which persistence saves at
 *  once: a restore inside the heartbeat would bring the Session back
 *  untouched, and closing it would then ask nothing. */
export function subscribeToSessionTouched(listener: (id: string) => void): () => void {
  touchedListeners.add(listener);
  return () => { touchedListeners.delete(listener); };
}
/** Aux terminal Sessions are private to their source: excluded from alerts, public `dor` targets, remote projections, and cross-pane derivations. */
export const isAuxSession = (id: string): boolean => !!registry.get(id)?.aux;
export const pendingShellOpts = new Map<string, PendingShellOpts>();

