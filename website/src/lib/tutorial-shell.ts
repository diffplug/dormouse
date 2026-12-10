import {
  BOLD,
  CLEAR_LINE,
  OSC_COMMAND_START,
  OSC_PROMPT_END,
  OSC_PROMPT_START,
  PROMPT,
  RESET,
  fg,
  oscCommandFinish,
  oscCommandLine,
  oscCwd,
  promptFor,
} from 'dormouse-lib/lib/ansi';
import { shortPath } from 'dor/commands/picker-core';
import { POSIX_ESCAPABLE } from 'dormouse-lib/lib/posix-escape';
import { parseToolLaunchLine } from 'dormouse-lib/lib/tool-launch-line';
import { HOME, textOf, type DirEntry, type VirtualFs } from './playground-fs/vfs';
import { ALERT_PROGRAMS } from './alert-programs';
import { DEV_SERVER_PROGRAMS } from './dev-server-program';

export type SendOutput = (data: string) => void;

export interface InteractiveProgram {
  start(): void;
  handleInput(data: string): void;
  dispose(): void;
}

/**
 * Factory for the program identified by `name`. Return null if the command
 * is not recognized; the shell will print an "Unknown command" message.
 */
export type StartProgram = (
  name: string,
  args: string[],
  onExit: (exitCode?: number) => void,
  /** The run's Tool key, when the host launched it as a Tool (`toolLaunchLine`). */
  toolKey?: string,
) => InteractiveProgram | null;

/** `line` split into words as a POSIX shell would, honoring quotes and
 * backslashes; the playground has no expansions. */
export function shellWords(line: string): string[] {
  const words: string[] = [];
  let word = '';
  let inWord = false;
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < line.length; index++) {
    const ch = line[index];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && /["\\$`]/.test(line[index + 1] ?? '')) word += line[++index];
      else word += ch;
    } else if (/\s/.test(ch)) {
      if (inWord) words.push(word);
      word = '';
      inWord = false;
    } else {
      inWord = true;
      if (ch === "'" || ch === '"') quote = ch;
      else word += ch === '\\' && index + 1 < line.length ? line[++index] : ch;
    }
  }
  if (inWord) words.push(word);
  return words;
}

const ESCAPABLE = new RegExp(POSIX_ESCAPABLE.source, 'g');

/** The pages' programs (`splash` is `ascii-splash`'s alias), and with a
 * filesystem the builtins, `dor`, and the desktop's `npm` too, sorted as a
 * listing shows them. */
const PROGRAMS = ['ascii-splash', 'changelog', 'tutorial', ...ALERT_PROGRAMS].sort();
const BUILTINS = ['cat', 'cd', 'ls', 'pwd', 'rm'];
const FS_COMMANDS = [...PROGRAMS, ...DEV_SERVER_PROGRAMS, ...BUILTINS, 'dor'].sort();

/** The longest prefix every one of `names` shares. */
function commonPrefix(names: string[]): string {
  let prefix = names[0] ?? '';
  for (const name of names) while (!name.startsWith(prefix)) prefix = prefix.slice(0, -1);
  return prefix;
}

/** A shell's filesystem and working directory. */
interface Place { fs: VirtualFs; cwd: string }

/** Exit code a POSIX shell uses for an unrecognized command. */
const EXIT_COMMAND_NOT_FOUND = 127;

/**
 * Minimal browser shell for playground panes. Provides line editing,
 * command history, dispatch to interactive programs (`tutorial`, `ascii-splash`,
 * ...) supplied by the host, and shell-integration reporting for all of it.
 * Output goes through `sendOutput`; input bytes arrive via `handleInput`.
 */
export class TutorialShell {
  private lineBuffer = '';
  private history: string[] = [];
  private historyIndex: number | null = null;
  private historyDraft = '';
  private sendOutput: SendOutput;
  private startProgram: StartProgram;
  private activeProgram: InteractiveProgram | null = null;
  private promptShown = false;
  /** The last key was a Tab that completed nothing, so the next one lists. */
  private tabbed = false;
  /** The filesystem and working directory, when the shell has them. */
  private readonly place: Place | null;
  /** What a launch line's `dor __tool-key` redeems: the run's key, or null. */
  private readonly redeemToolLaunch: ((launch: string) => string | null) | undefined;

  /** With `fs` and `cwd`, the shell has a working directory and the `cat`,
   * `cd`, `ls`, `pwd`, and `rm` builtins (docs/specs/tutorial.md -> Playground
   * filesystem). */
  constructor(
    sendOutput: SendOutput,
    startProgram: StartProgram,
    options: { promptShown?: boolean; fs?: VirtualFs; cwd?: string; redeemToolLaunch?: (launch: string) => string | null } = {},
  ) {
    this.sendOutput = sendOutput;
    this.startProgram = startProgram;
    this.promptShown = options.promptShown ?? false;
    this.place = options.fs ? { fs: options.fs, cwd: options.cwd ?? '/' } : null;
    this.redeemToolLaunch = options.redeemToolLaunch;
  }

  /** The working directory, reported with each prompt; only with `fs`. */
  get cwd(): string | null {
    return this.place?.cwd ?? null;
  }

  /** Shows the first prompt, unless a program or an earlier prompt already holds the screen. */
  showInitialPrompt(): void {
    if (!this.activeProgram && !this.promptShown) this.showPrompt();
  }

  dispose(): void {
    this.activeProgram?.dispose();
    this.activeProgram = null;
  }

  /** Programmatically run a command. Used to auto-launch `tutorial` on mount. */
  runCommand(name: string, args: string[] = []): void {
    if (this.activeProgram) return;
    if (!this.launch(name, args, [name, ...args].join(' '))) {
      this.sendOutput(`${fg(90)}Unknown command: ${name}${RESET}\r\n`);
      this.finishCommand(EXIT_COMMAND_NOT_FOUND);
    }
  }

  /**
   * Announce and start `name`. Returns false when the command is unknown, in
   * which case the caller prints its own message and closes the run out.
   */
  private launch(name: string, args: string[], commandLine: string, toolLaunch?: string): boolean {
    this.sendOutput(oscCommandLine(commandLine) + OSC_COMMAND_START);
    // After the start, as the launch line's `dor __tool-key` redeems it.
    const toolKey = toolLaunch === undefined ? undefined : this.redeemToolLaunch?.(toolLaunch) ?? undefined;
    const program = this.startProgram(name, args, (exitCode = 0) => {
      this.activeProgram = null;
      this.finishCommand(exitCode);
    }, toolKey);
    if (!program) return false;
    this.activeProgram = program;
    this.activeProgram.start();
    return true;
  }

  private finishCommand(exitCode: number): void {
    this.sendOutput(oscCommandFinish(exitCode));
    this.showPrompt();
  }

  handleInput(data: string): void {
    if (this.activeProgram) {
      this.activeProgram.handleInput(data);
      return;
    }
    if (!this.promptShown) {
      this.showPrompt();
    }

    for (let index = 0; index < data.length; index++) {
      const ch = data[index];
      if (ch === '\t') {
        this.complete();
        continue;
      }
      this.tabbed = false;
      if (ch === '\x1b') {
        const remaining = data.slice(index);
        const csi = remaining.match(/^\x1b\[([0-?]*)([ -/]*)([@-~])/);
        if (csi) {
          this.handleControlSequence(csi[3]);
          index += csi[0].length - 1;
          continue;
        }
        const ss3 = remaining.match(/^\x1bO(.)/);
        if (ss3) {
          this.handleControlSequence(ss3[1]);
          index += ss3[0].length - 1;
          continue;
        }
        continue;
      }

      if (ch === '\r' || ch === '\n') {
        this.sendOutput('\r\n');
        const command = this.lineBuffer.trim();
        this.pushHistory(command);
        const launchedProgram = this.processCommand(command);
        this.lineBuffer = '';
        this.historyIndex = null;
        this.historyDraft = '';
        // `processCommand` may have launched an interactive program. Any bytes
        // left in this chunk (e.g. a paste of `cmd\rinput`) belong to that
        // program, not the shell line editor — forward them and stop parsing.
        if (launchedProgram) {
          const rest = data.slice(index + 1);
          if (rest) launchedProgram.handleInput(rest);
          return;
        }
      } else if (ch === '\x03') {
        // Ctrl+C abandons the line, as a shell's interrupt does: nothing runs.
        this.sendOutput('\r\n');
        this.lineBuffer = '';
        this.historyIndex = null;
        this.historyDraft = '';
        this.showPrompt();
      } else if (ch === '\x7f' || ch === '\b') {
        if (this.lineBuffer.length > 0) {
          this.lineBuffer = this.lineBuffer.slice(0, -1);
          this.historyIndex = null;
          this.sendOutput('\b \b');
        }
      } else if (ch >= ' ') {
        this.type(ch);
      }
    }
  }

  private handleControlSequence(finalByte: string): void {
    if (finalByte === 'A') {
      this.recallHistory(-1);
    } else if (finalByte === 'B') {
      this.recallHistory(1);
    }
  }

  private pushHistory(command: string): void {
    if (!command) return;
    if (this.history[this.history.length - 1] === command) return;
    this.history.push(command);
  }

  private recallHistory(direction: -1 | 1): void {
    if (this.history.length === 0) return;
    if (this.historyIndex === null) {
      if (direction === 1) return;
      this.historyDraft = this.lineBuffer;
      this.historyIndex = this.history.length - 1;
    } else {
      this.historyIndex += direction;
      if (this.historyIndex < 0) {
        this.historyIndex = 0;
      } else if (this.historyIndex >= this.history.length) {
        this.historyIndex = null;
        this.lineBuffer = this.historyDraft;
        this.redrawPromptLine();
        return;
      }
    }
    this.lineBuffer = this.history[this.historyIndex];
    this.redrawPromptLine();
  }

  /** Completes the word at the end of the line as bash does: a command name,
   * and with a filesystem `dor`'s verb or a path. A unique match is finished;
   * several extend to their common prefix, and a second Tab that extends
   * nothing lists them. */
  private complete(): void {
    const place = this.place;
    const raw = /(?:\\.|[^\s\\])*$/.exec(this.lineBuffer)![0];
    const before = shellWords(this.lineBuffer.slice(0, this.lineBuffer.length - raw.length));
    const word = shellWords(raw)[0] ?? '';
    const slash = word.lastIndexOf('/');
    let stem = word.slice(slash + 1);
    let entries: DirEntry[];
    if (before.length === 0) {
      stem = word;
      entries = this.commands().map((name) => ({ name, kind: 'file' }));
    } else if (!place) {
      return;
    } else if (before.length === 1 && before[0] === 'dor') {
      entries = [{ name: 'open', kind: 'file' }];
    } else {
      const dir = place.fs.resolve(place.cwd, word.slice(0, slash + 1) || '.');
      entries = (dir === null ? null : place.fs.list(dir)) ?? [];
    }
    const matches = entries.filter(({ name, kind }) => name.startsWith(stem)
      && (stem.startsWith('.') || !name.startsWith('.')) && (before[0] !== 'cd' || kind === 'dir'));
    if (matches.length === 0) return;
    const rest = commonPrefix(matches.map(({ name }) => name)).slice(stem.length);
    // Quoted words keep their text; bare ones escape what the shell would split on.
    let insert = /['"]/.test(raw) ? rest : rest.replace(ESCAPABLE, '\\$&');
    if (matches.length === 1) insert += matches[0].kind === 'dir' ? '/' : ' ';
    if (insert) {
      this.type(insert);
    } else if (this.tabbed) {
      const list = matches.map(({ name, kind }) => (kind === 'dir' ? `${name}/` : name)).join('  ');
      this.sendOutput(`\r\n${list}\r\n${this.prompt()}${this.lineBuffer}`);
    }
    this.tabbed = !insert;
  }

  /** Appends `text` to the line and echoes it. */
  private type(text: string): void {
    this.lineBuffer += text;
    this.historyIndex = null;
    this.sendOutput(text);
  }

  private redrawPromptLine(): void {
    this.sendOutput(`\r${CLEAR_LINE}${this.prompt()}${this.lineBuffer}`);
  }

  private processCommand(line: string): InteractiveProgram | null {
    if (line === '') {
      this.showPrompt();
      return null;
    }
    // A Tool the host launched: the key's statement, then the bare command.
    const toolLaunch = parseToolLaunchLine(line);
    const cmd = toolLaunch?.command ?? line;
    const [name = '', ...args] = shellWords(cmd);
    const place = this.place;
    if (place && BUILTINS.includes(name)) {
      this.sendOutput(oscCommandLine(cmd) + OSC_COMMAND_START);
      this.finishCommand(this.builtin(place, name, args));
      return null;
    }
    if (!this.launch(name, args, cmd, toolLaunch?.launch)) {
      const list = this.commands().map((known) => `${fg(36)}${known}${fg(90)}`);
      this.sendOutput(`${fg(90)}Unknown command. Try ${list.slice(0, -1).join(', ')}, or ${list[list.length - 1]}.${RESET}\r\n`);
      this.finishCommand(EXIT_COMMAND_NOT_FOUND);
    }
    return this.activeProgram;
  }

  /** What this shell runs, as completion offers it and the unknown-command hint names it. */
  private commands(): readonly string[] {
    return this.place ? FS_COMMANDS : PROGRAMS;
  }

  private prompt(): string {
    return this.place ? promptFor(shortPath(this.place.cwd, HOME)) : PROMPT;
  }

  private showPrompt(): void {
    // Real command boundaries: the alert layer keys on the running command
    // (docs/specs/tutorial.md → "Fake shell behavior").
    this.sendOutput(OSC_PROMPT_START + (this.place ? oscCwd(this.place.cwd) : '') + this.prompt() + OSC_PROMPT_END);
    this.promptShown = true;
  }

  /** Writes one line of builtin output; answers exit code 0. */
  private print(line: string): number {
    this.sendOutput(`${line}\r\n`);
    return 0;
  }

  /** `path` resolved against the cwd, or null after reporting why not. */
  private resolve({ fs, cwd }: Place, command: string, path: string): string | null {
    const resolved = fs.resolve(cwd, path);
    if (resolved !== null && fs.kind(resolved)) return resolved;
    this.print(`${command}: no such file or directory: ${path}`);
    return null;
  }

  private builtin(place: Place, name: string, args: string[]): number {
    switch (name) {
      case 'cat': return this.cat(place, args);
      case 'cd': return this.cd(place, args);
      case 'ls': return this.ls(place, args);
      case 'rm': return this.rm(place, args);
      default: return this.print(place.cwd); // pwd
    }
  }

  private cd(place: Place, args: string[]): number {
    const target = this.resolve(place, 'cd', args[0] ?? '~');
    if (target === null) return 1;
    if (place.fs.kind(target) !== 'dir') {
      this.print(`cd: not a directory: ${args[0]}`);
      return 1;
    }
    place.cwd = target;
    return 0;
  }

  private ls(place: Place, args: string[]): number {
    const paths = args.filter((arg) => !arg.startsWith('-'));
    if (paths.length === 0) paths.push('.');
    let exitCode = 0;
    paths.forEach((path, index) => {
      const target = this.resolve(place, 'ls', path);
      if (target === null) { exitCode = 1; return; }
      const entries = place.fs.list(target);
      if (paths.length > 1) this.print(`${index ? '\r\n' : ''}${path}:`);
      this.print(entries
        ? entries.map(({ name, kind }) => (kind === 'dir' ? `${BOLD}${fg(34)}${name}/${RESET}` : name)).join('  ')
        : path);
    });
    return exitCode;
  }

  /** Prints each file's text; a binary file, such as an image, is named, never dumped. */
  private cat(place: Place, args: string[]): number {
    let exitCode = 0;
    for (const path of args.filter((arg) => !arg.startsWith('-'))) {
      const target = this.resolve(place, 'cat', path);
      if (target === null) { exitCode = 1; continue; }
      const data = place.fs.data(target);
      if (data === null) {
        this.print(`cat: ${path}: Is a directory`);
        exitCode = 1;
        continue;
      }
      const text = textOf(data);
      if (text === null) {
        this.print(`${fg(90)}cat: ${path}: binary file not shown; try \`dor open ${path}\`${RESET}`);
        continue;
      }
      if (text !== '') this.sendOutput(`${text.replace(/\r?\n/g, '\r\n')}${text.endsWith('\n') ? '' : '\r\n'}`);
    }
    return exitCode;
  }

  /** Removes files; `-f` ignores missing ones, and directories are refused. */
  private rm(place: Place, args: string[]): number {
    const force = args.some((arg) => /^-[a-z]*f/.test(arg));
    const paths = args.filter((arg) => !arg.startsWith('-'));
    if (paths.length === 0) {
      if (force) return 0;
      this.print('usage: rm [-f] file ...');
      return 1;
    }
    let exitCode = 0;
    for (const path of paths) {
      const target = place.fs.resolve(place.cwd, path);
      const kind = target === null ? null : place.fs.kind(target);
      if (kind === null) {
        if (!force) { this.print(`rm: ${path}: No such file or directory`); exitCode = 1; }
        continue;
      }
      if (kind === 'dir') { this.print(`rm: ${path}: is a directory`); exitCode = 1; continue; }
      place.fs.remove(target!);
    }
    return exitCode;
  }
}
