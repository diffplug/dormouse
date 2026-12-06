/**
 * Pure, dependency-free shell quoting. The webview (the only layer that knows
 * the target pane's shell) turns a raw argv array into a single command string
 * for that shell. Keep this module free of Node imports so it can be bundled
 * into the browser-side webview as well as the CLI.
 */

export type ShellCommandKind = 'cmd' | 'posix' | 'powershell';

/** C0, DEL, and C1, as a character class body. */
export const CONTROL_CHARACTERS = '\\x00-\\x1f\\x7f-\\x9f';
/** What reorders or hides the text around it, or draws as a space a shell does
 *  not read as one: every Unicode format and default-ignorable code point (bidi
 *  controls, zero-width characters, the soft hyphen, Hangul fillers, variation
 *  selectors, tag characters) and every separator but U+0020. A class body for a
 *  `u` RegExp, so a printer can escape the same set. */
export const FORMAT_CHARACTERS = '\\p{Cf}\\p{Default_Ignorable_Code_Point}\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const SHELL_INPUT_CONTROLS = new RegExp(`[${CONTROL_CHARACTERS}]`);
const CONTROL_OR_FORMAT = new RegExp(`[${CONTROL_CHARACTERS}${FORMAT_CHARACTERS}]`, 'u');

/** Shell quotes cannot protect bytes that an interactive terminal interprets
 * as editing keys, escape sequences, or line submission before shell parsing.
 * C1 is included: the line editor echoes it, and the echo drives the terminal. */
export function hasShellInputControls(value: string): boolean {
  return SHELL_INPUT_CONTROLS.test(value);
}

/** Text a repo writes into a Tool definition: besides the controls above, any
 *  character that makes the text shown differ from the text run
 *  (`docs/specs/security-local.md` -> Dor Tool configuration). */
export function hasControlOrFormatCharacters(value: string): boolean {
  return CONTROL_OR_FORMAT.test(value);
}

/** How a refusal names what `hasControlOrFormatCharacters` finds. */
export const CONTROL_OR_FORMAT_TEXT = 'terminal control characters or invisible formatting characters';

// No leading `=`: zsh's default EQUALS option expands a word starting with one
// to a command's path (`=python3` → `/usr/bin/python3`). `~` is outside the set
// for the same reason in every shell. No leading `%`: fish expands the word
// `%self` to its pid.
const POSIX_SAFE_ARG = /^[A-Za-z0-9_@+:,./-][A-Za-z0-9_@%+=:,./-]*$/;
// No `,` or `@`, unlike the posix set: PowerShell's argument mode reads a comma
// as the array operator (`cat a,b.txt` passes two arguments), while an initial
// `@` starts splatting / array / hashtable syntax. cmd.exe also treats `,` as an
// argument separator, so the shared set conservatively quotes both characters.
const WINDOWS_SAFE_ARG = /^[A-Za-z0-9_+=:./\\-]+$/;
// PowerShell's argument mode scans a bare token that starts with `-` and a
// letter as a parameter whose name ends at the first `.`, splitting
// `-Dserver.port=8081` in two; a `:` first ends it as one token. Quoted, it is
// one argument.
const POWERSHELL_SPLIT_PARAMETER = /^-[A-Za-z_?][^:]*\./;
const powerShellBare = (arg: string) => WINDOWS_SAFE_ARG.test(arg) && !POWERSHELL_SPLIT_PARAMETER.test(arg);

export function shellCommandKind(shell: string | undefined, platformString: string): ShellCommandKind {
  const normalizedShell = (shell ?? '').replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
  if (!normalizedShell && /^win/i.test(platformString)) return 'cmd';
  if (normalizedShell === 'cmd.exe' || normalizedShell === 'cmd') return 'cmd';
  if (normalizedShell === 'powershell.exe' || normalizedShell === 'powershell' || normalizedShell === 'pwsh.exe' || normalizedShell === 'pwsh') {
    return 'powershell';
  }
  return 'posix';
}

export function buildShellCommandForKind(kind: ShellCommandKind, args: readonly string[]): string {
  switch (kind) {
    case 'cmd':
      return args.map((arg, i) => (i === 0 ? quoteCmdProgram(arg) : quoteCmdArg(arg))).join(' ');
    case 'powershell':
      return quotePowerShellCommand(args);
    case 'posix':
      return args.map(quotePosixArg).join(' ');
  }
}

/** Single-quoted, with each `'` and `\` stepped outside the quotes: fish reads
 *  `\'` and `\\` as escapes even inside single quotes, so `'a\'` would not close.
 *  Also what the webview's paste path uses for a path backslash-escaping cannot
 *  carry (`shellEscapePosix`). */
export function quotePosixArg(arg: string): string {
  if (arg === '') return "''";
  if (POSIX_SAFE_ARG.test(arg)) return arg;
  return `'${arg.replace(/['\\]/g, (c) => `'\\${c}'`)}'`;
}

/** What PowerShell's legacy native binder hands a program wrongly: it passes
 *  each value raw, wrapped in `"` only when it has whitespace outside its own
 *  quotes, so an inner `"` stays unescaped, a wrapped trailing `\` escapes the
 *  closing quote, an empty value vanishes, and a `.cmd` target reads unspaced
 *  operators as syntax. Windows PowerShell 5.1 and pwsh before 7.3 always bind
 *  that way, later pwsh for batch targets; `\s` over-approximates .NET's
 *  `IsWhiteSpace`, which the binder tests. */
function legacyBinderLoses(arg: string): boolean {
  return arg === '' || /["&|<>^]/.test(arg) || (/[\s\u0085]/.test(arg) && arg.endsWith('\\'));
}

/** A PowerShell command line runs in the native binding the webview cannot
 *  know: pwsh 7.3+ escapes values for the program's argv split itself, so a
 *  pre-escaped value is escaped twice there. When an argument would be lost,
 *  the command therefore pins legacy binding for its own scope and hands that
 *  argument over already in its MSVCRT form, which the binder passes as is. A
 *  PowerShell command, not a program, would then receive that form. */
function quotePowerShellCommand(args: readonly string[]): string {
  const [command, ...rest] = args;
  if (command === undefined) return '';
  const quotedCommand = quotePowerShellArg(command);
  const commandPrefix = quotedCommand.startsWith("'") ? '& ' : '';
  const legacy = rest.some(legacyBinderLoses);
  const quotedRest = rest.map((arg) => quotePowerShellArg(legacy && legacyBinderLoses(arg) ? quoteMsvcrtArg(arg) : arg));
  const line = `${commandPrefix}${[quotedCommand, ...quotedRest].join(' ')}`;
  return legacy ? withPowerShellLegacy(line) : line;
}

const LEGACY_OPEN = "& { $PSNativeCommandArgumentPassing = 'Legacy'; ";
const LEGACY_CLOSE = ' }';

/** `line` in the scope that pins PowerShell's legacy native binding. */
export function withPowerShellLegacy(line: string): string {
  return `${LEGACY_OPEN}${line}${LEGACY_CLOSE}`;
}

/** The line inside `withPowerShellLegacy`'s scope, or null for any other line. */
export function withoutPowerShellLegacy(line: string): string | null {
  return line.startsWith(LEGACY_OPEN) && line.endsWith(LEGACY_CLOSE) ? line.slice(LEGACY_OPEN.length, -LEGACY_CLOSE.length) : null;
}

/** `arg` in quotes for the MSVCRT / `CommandLineToArgvW` argv split: `"` as
 *  `\"`, and backslashes doubled only before a quote, the closing one included. */
function quoteMsvcrtArg(arg: string): string {
  return `"${arg.replace(/(\\*)("|$)/g, (_, slashes: string, quote: string) => slashes + slashes + (quote ? '\\"' : ''))}"`;
}

/** Every character PowerShell reads as a single quote: `'` and U+2018–U+201B.
 *  `standalone/sidecar/clipboard-ops.js` and `standalone/scripts/clean-dev-sidecar.mjs`
 *  keep copies; neither can import this module. */
const POWERSHELL_SINGLE_QUOTES = /['\u2018-\u201b]/g;

/** PowerShell single-quoted strings are literal — no `$(...)` subexpression and
 *  no `$name` interpolation. Each quote character is doubled, as
 *  `EscapeSingleQuotedStringContent` does. */
export function quotePowerShellArg(arg: string): string {
  if (arg === '') return "''";
  if (powerShellBare(arg)) return arg;
  return `'${arg.replace(POWERSHELL_SINGLE_QUOTES, (c) => c + c)}'`;
}

/** What cmd or PowerShell still reads inside a double-quoted argument: every
 *  PowerShell double quote (`"` and U+201C–U+201E) and its backtick escape, a
 *  `$` that can start a PowerShell variable or subexpression (one before `\`,
 *  as in `\\host\c$\`, cannot), and cmd's `%NAME%` and delayed `!NAME!`. */
const WINDOWS_PORTABLE_UNSAFE = /["“-„`%!]|\$(?!\\)/;

/** `arg` as the same literal argument to cmd, Windows PowerShell, and pwsh, for
 *  text typed into a Session whose running shell may be another of them than
 *  the one it launched: bare when every character is inert in each, otherwise
 *  double-quoted, where cmd's operators and PowerShell's single quotes are
 *  literal. Null when no such form exists. */
export function quoteWindowsPortableArg(arg: string): string | null {
  if (arg === '') return null;
  if (powerShellBare(arg)) return arg;
  if (WINDOWS_PORTABLE_UNSAFE.test(arg) || hasShellInputControls(arg)) return null;
  // PowerShell's legacy native binder removes our quotes unless there is an
  // ASCII space. A .cmd target then parses these characters as syntax. Empty
  // arguments disappear in that binder; a quoted trailing backslash instead
  // escapes the closing quote in the native Windows argv parser.
  if ((!arg.includes(' ') && /[&|<>^]/.test(arg)) || arg.endsWith('\\')) return null;
  return `"${arg}"`;
}

/** argv as one command line cmd, Windows PowerShell, and pwsh all run alike, or
 *  null. The program must be bare: PowerShell runs a quoted one only behind
 *  `&`, which cmd reads as a command separator. */
export function buildWindowsPortableCommand(args: readonly string[]): string | null {
  const [command, ...rest] = args;
  if (command === undefined || !WINDOWS_SAFE_ARG.test(command)) return null;
  const quoted = rest.map(quoteWindowsPortableArg);
  return quoted.every((arg) => arg !== null) ? [command, ...quoted].join(' ') : null;
}

/** A typed cmd line passes two parsers: cmd's own (`%NAME%` expansion, then
 *  `^` escapes and operators outside quotes, where every `"` toggles quoting
 *  and nothing inside is escaped), then the program's MSVCRT /
 *  `CommandLineToArgvW` split of the text cmd hands it, where `\"` is a
 *  literal quote. The program is only quoted: Windows names cannot hold `"`, and
 *  cmd finds a command by real quotes, not escaped ones; a `%NAME%` in it naming
 *  a set variable still expands. */
function quoteCmdProgram(program: string): string {
  if (program === '') return '""';
  return WINDOWS_SAFE_ARG.test(program) ? program : `"${program}"`;
}

/** An argument holding neither `"` nor `%` sits in real quotes, where cmd reads
 *  every other character literally. Otherwise each quote of its MSVCRT form is
 *  escaped too, so cmd never enters quoting and `^` escapes every operator: a
 *  quote inside cmd's quotes would end them and run the rest as commands. A
 *  batch target re-parses its `%*`, so an argument with `"` stays unsafe there. */
function quoteCmdArg(arg: string): string {
  if (arg === '') return '""';
  if (WINDOWS_SAFE_ARG.test(arg)) return arg;
  const quoted = quoteMsvcrtArg(arg);
  return /["%]/.test(arg) ? caretEscapeCmd(quoted) : quoted;
}

/** `text` with every cmd operator, quote, and caret escaped by `^`, for a line
 *  cmd reads entirely outside quotes. The character after each `%` takes a
 *  caret as well, so each `%…%` pair cmd tries to expand names a variable that
 *  starts with `^`, which nothing sets; at a prompt an unset one stays literal. */
function caretEscapeCmd(text: string): string {
  let out = '';
  let afterPercent = false;
  for (const c of text) {
    out += afterPercent || /[\^&|<>()!"]/.test(c) ? `^${c}` : c;
    afterPercent = c === '%';
  }
  return out;
}
