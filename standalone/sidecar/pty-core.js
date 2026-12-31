const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { ReplayBuffer } = require('./replay-buffer');
const { createPortScanner } = require('./port-scanner');
const { powerShellLiteral, resolveDefaultShell, windowsPowerShellPath, windowsSystemPath } = require('./windows-system');

function safeResolve(resolver) {
  try {
    const value = resolver();
    return value || undefined;
  } catch {
    return undefined;
  }
}

/**
 * The shell a spawn runs. On Windows a requested shell that is not an absolute
 * path would be looked up in the host's working directory first, so a bare
 * name goes by the file `resolveBinary` finds on `PATH`, and a relative or
 * drive-relative path by nothing: this throws.
 */
function resolveShell(explicitShell, platform, env, resolveBinary = () => undefined) {
  if (!explicitShell) return resolveDefaultShell(platform, env);
  if (platform !== 'win32' || path.win32.isAbsolute(explicitShell)) return explicitShell;
  const resolved = /[\\/:]/.test(explicitShell) ? undefined : resolveBinary(explicitShell, env);
  // A relative PATH entry (`.`) would hand back a path the host's working
  // directory resolves.
  if (!resolved || !path.win32.isAbsolute(resolved)) throw new Error(`shell not found on PATH: ${explicitShell}`);
  return resolved;
}

// C shells must spawn without `-l`, or a csh/tcsh login shell opens no usable
// terminal; pinned by pty-core.test.js.
const LOGIN_ARG_UNSUPPORTED_SHELLS = new Set(['csh', 'tcsh']);
// Mirrors ITERM2_COMPAT_VERSION in lib/src/lib/terminal-protocol.ts — pinned by
// lib/src/lib/mirrored-constants.test.ts (transport.md: one
// compatibility version across env and device responses).
const ITERM2_COMPAT_VERSION = '3.6.6';

// bash flags that merely select an interactive and/or login shell. When the args
// are only these, OSC 633 injection can safely replace them: it spawns an
// interactive shell and the `--init-file` script sources the login profile
// itself, so it subsumes them — including the `--login -i` that Git Bash on
// Windows is launched with. Anything else (e.g. `-c <cmd>` or a script file)
// means the caller wants a specific invocation we must not clobber.
const BASH_INJECTABLE_ARGS = new Set(['-i', '-l', '--login']);

/** fish's prompt handler that unsets a Tool's launch key (`applyShellIntegration`). */
const FISH_KEY_HANDLER = 'function __dormouse_tool_key --on-event fish_prompt; set -eg DOR_TOOL_KEY; end';

// Build the PowerShell argument list that loads our integration script, or
// return null to leave the launch untouched. Profiles still load (no
// -NoProfile).
//
// We key on interactivity rather than "are there args": a launch that already
// runs a startup command (e.g. the VS "Developer PowerShell", which is
// `-NoExit -Command "& { Import-Module ... }"`) gets our dot-source appended to
// that command, so its environment is set up first and our prompt wrapper
// installs after it. A non-interactive one-off (a -Command/-File/-EncodedCommand
// without -NoExit) is returned as null so we don't alter it.
//
// A leading `-l` / `-Login` (pwsh as the login shell on macOS and Linux, which
// `resolveSpawnConfig` adds) stays first, the only position pwsh honors it in, and
// the rest is judged as if it were absent.
function powerShellIntegratedArgs(shellArgs, script) {
  // The `-Command` text that loads our integration script into the global scope.
  // It dot-sources the file's text, never the file: execution policy gates only
  // files, and Windows client defaults to `Restricted`. `try` opens no scope; a
  // session that refuses even this (Constrained Language Mode) keeps the
  // keystroke fallback. `ReadAllText` decodes UTF-8, where Windows PowerShell's
  // `Get-Content` would read the ANSI code page. The path sits under the user's
  // profile, whose name may hold a quote.
  const load = `try { . ([scriptblock]::Create([IO.File]::ReadAllText(${powerShellLiteral(script)}))) } catch {}`;
  const args = [...(shellArgs || [])];
  const is = (arg, ...names) => names.includes(arg.toLowerCase());
  const login = args.length > 0 && is(args[0], '-l', '-login') ? [args.shift()] : [];

  // No args at all → a plain interactive REPL; add our own dot-source.
  if (args.length === 0) return [...login, '-NoExit', '-Command', load];

  // Only augment interactive sessions; without -NoExit a command/file runs and
  // exits, so there's no prompt to wrap.
  if (!args.some((a) => is(a, '-noexit', '-noe'))) return null;
  // Command forms we can't safely concatenate onto — leave them alone.
  if (args.some((a) => is(a, '-encodedcommand', '-ec', '-e', '-file', '-f'))) return null;

  const cmdIdx = args.findIndex((a) => is(a, '-command', '-c'));
  if (cmdIdx !== -1 && cmdIdx + 1 < args.length) {
    args[cmdIdx + 1] = `${args[cmdIdx + 1]}; ${load}`;
    return [...login, ...args];
  }
  // Interactive but no inline command (e.g. just `-NoExit`); add ours.
  return [...login, ...args, '-Command', load];
}

function resolveDefaultCwd(platform = process.platform, env = process.env, osModule = os) {
  const homedir = safeResolve(() => osModule.homedir());
  const tmpdir = safeResolve(() => osModule.tmpdir());

  if (platform === 'win32') {
    const homeFromDrive = env.HOMEDRIVE && env.HOMEPATH ? `${env.HOMEDRIVE}${env.HOMEPATH}` : undefined;
    return env.USERPROFILE || homeFromDrive || env.HOME || homedir || tmpdir || 'C:\\';
  }

  return env.HOME || homedir || tmpdir || '/tmp';
}

function directoryExists(cwd, fsModule = fs) {
  try {
    return fsModule.statSync(cwd).isDirectory();
  } catch {
    return false;
  }
}

// Win32 only. The cwd we're handed can be in a non-native spelling: Git Bash
// inherits a POSIX path (`/c/Users/...`) that `statSync` can't resolve — so the
// directory check below fails and the shell silently falls back to the home dir —
// and VS Code's `workspaceFolder.fsPath` often carries a lowercase drive
// (`c:\...`). Whatever spelling we pass propagates verbatim into `process.cwd()`
// of the shell and of anything launched in it (e.g. Claude Code, which keys
// per-directory state case-sensitively, so `c:\` vs `C:\` fragments its history).
// Fold to one canonical Windows form: MSYS drive (a drive root is a bare `/c`) -> `X:\`, slashes unified,
// drive letter upper-cased. Non-drive paths (UNC, already-relative) pass through.
function canonicalizeWindowsCwd(cwd) {
  if (!cwd) return cwd;
  const withDrive = cwd.replace(/^\/([A-Za-z])(?:\/|$)/, (_match, drive) => `${drive}:/`);
  if (!/^[A-Za-z]:[\\/]/.test(withDrive)) return cwd;
  const unified = withDrive.replace(/\//g, '\\');
  return unified.charAt(0).toUpperCase() + unified.slice(1);
}

function pathEnvKey(env) {
  return Object.prototype.hasOwnProperty.call(env, 'Path') ? 'Path' : 'PATH';
}

function withPrependedPath(env, dir, platform = process.platform) {
  if (!dir) return env;
  const key = platform === 'win32' ? pathEnvKey(env) : 'PATH';
  const delimiter = platform === 'win32' ? ';' : ':';
  const existing = env[key] || '';
  return {
    ...env,
    [key]: existing ? `${dir}${delimiter}${existing}` : dir,
  };
}

// Another terminal's identity, inherited when the host was launched from it.
// Dormouse is the pane's terminal now, and tools read these to decide what to
// emit (docs/specs/transport.md -> "iTerm2 identity"). Names match
// case-insensitively on win32, like its environment.
const FOREIGN_TERMINAL_ENV = new RegExp(`^(?:${[
  'VTE_VERSION', 'WT_SESSION', 'WT_PROFILE_ID', 'TERM_FEATURES', 'TERM_SESSION_ID',
  'ITERM_SESSION_ID', 'ITERM_PROFILE', 'ConEmu.*', 'KONSOLE_VERSION', 'KONSOLE_DBUS_SERVICE',
  'KONSOLE_DBUS_SESSION', 'KONSOLE_DBUS_WINDOW', 'PTYXIS_VERSION', 'KITTY_WINDOW_ID', 'KITTY_PID',
  'KITTY_PUBLIC_KEY', 'KITTY_INSTALLATION_DIR', 'GHOSTTY_RESOURCES_DIR', 'GHOSTTY_BIN_DIR',
  'GHOSTTY_SHELL_FEATURES', 'WEZTERM_.*', 'ALACRITTY_WINDOW_ID', 'ALACRITTY_SOCKET', 'ALACRITTY_LOG',
  'TERMINAL_EMULATOR', 'TERMINATOR_UUID', 'TILIX_ID', 'TMUX', 'TMUX_PANE', 'STY', 'COLORFGBG',
  'CURSOR_TRACE_ID',
  // A launching Claude Code session's markers: a claude in the pane would take
  // itself for that session's child, whose transcript saving is off, and every
  // pane program would hold its messaging token. Settings such as
  // CLAUDE_CODE_USE_BEDROCK are not markers and pass through.
  'CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN',
  // A launching terminal's Program Resume token: its reports would sign for
  // that terminal, never this pane. The host issues each spawn its own.
  'OSC7577_TOKEN',
  // A launching Tool run's key: a Tool in the pane would sign for that run
  // (dor-tools PROTOCOL.md -> The run's key). Its own launch line sets one.
  'DOR_TOOL_KEY',
].join('|')})$`);
const FOREIGN_TERMINAL_ENV_WIN32 = new RegExp(FOREIGN_TERMINAL_ENV.source, 'i');

// What the Linux AppImage's launcher adds to the app's environment (measured on
// v1.3.0): the bundle's Python, GTK, and libraries, which break system programs
// (`python3` fails to start; `curl` loads the bundle's older libnghttp2).
const APPIMAGE_SET = ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD', 'PYTHONHOME', 'GDK_PIXBUF_MODULE_FILE',
  'GIO_MODULE_DIR', 'GI_TYPELIB_PATH', 'GTK_DATA_PREFIX', 'GTK_EXE_PREFIX', 'GTK_IM_MODULE_FILE', 'GTK_PATH'];
const APPIMAGE_PATH_LISTS = ['PATH', 'LD_LIBRARY_PATH', 'PYTHONPATH', 'PERLLIB', 'QT_PLUGIN_PATH', 'XDG_DATA_DIRS',
  'GSETTINGS_SCHEMA_DIR', 'GST_PLUGIN_SYSTEM_PATH', 'GST_PLUGIN_SYSTEM_PATH_1_0'];

/** `env` without the AppImage launcher's additions, when it ran (`APPDIR` set):
 *  its variables go, and its entries under `$APPDIR` leave the path lists. The
 *  launcher overwrote any value the user had for the variables it sets, so
 *  those are gone before the app starts; the two it sets to fixed values are
 *  kept when they hold something else. A no-op anywhere else (VS Code). */
function withoutAppImageEnv(env) {
  if (!env.APPDIR) return env;
  const norm = (entry) => entry.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1');
  const appDir = norm(env.APPDIR);
  const next = { ...env };
  for (const key of APPIMAGE_SET) delete next[key];
  if (next.PYTHONDONTWRITEBYTECODE === '1') delete next.PYTHONDONTWRITEBYTECODE;
  if (next.GTK_THEME === 'Adwaita:light' || next.GTK_THEME === 'Adwaita:dark') delete next.GTK_THEME;
  for (const key of APPIMAGE_PATH_LISTS) {
    if (next[key] === undefined) continue;
    // An empty entry, such as the trailing `:` the launcher leaves, means the
    // current directory in LD_LIBRARY_PATH: never keep one.
    const kept = next[key].split(':').filter((entry) => {
      const path = norm(entry);
      return path !== '' && path !== appDir && !path.startsWith(`${appDir}/`);
    });
    if (kept.length) next[key] = kept.join(':');
    else delete next[key];
  }
  return next;
}

function paneEnvironment(env, platform) {
  const foreign = platform === 'win32' ? FOREIGN_TERMINAL_ENV_WIN32 : FOREIGN_TERMINAL_ENV;
  const pathEnv = withPrependedPath(withoutGuiNodeDir(env, platform), env.DORMOUSE_CLI_BIN, platform);
  const next = Object.fromEntries(Object.entries(pathEnv).filter(([key]) => !foreign.test(key)));
  // Git Bash rebuilds PATH from an inherited ORIGINAL_PATH, which predates the
  // dor-cli/bin prepend; unset, it captures the PATH handed to node-pty.
  if (platform === 'win32') delete next.ORIGINAL_PATH;
  delete next.DORMOUSE_CLI_BIN;
  delete next.DORMOUSE_GUI_NODE_DIR;
  delete next.DORMOUSE_SHELL_INTEGRATION_DIR;
  // The sidecar's own storage roots: a dev server run in a pane (the dev Relay
  // reads DORMOUSE_STATE_DIR) must never write into the running app's state.
  delete next.DORMOUSE_STATE_DIR;
  delete next.DORMOUSE_RECOVERY_DIR;
  // The VS Code pty-host is Electron run as Node, which these flags make it.
  // A pane inheriting them would start every Electron program (`electron .`,
  // Cypress, an editor launched by name) as plain Node instead. Both `dor`
  // launchers set ELECTRON_RUN_AS_NODE themselves.
  delete next.ELECTRON_RUN_AS_NODE;
  delete next.ELECTRON_NO_ATTACH_CONSOLE;
  // A launching terminal's nonce signs for that terminal; each spawn gets its host's own.
  delete next.DORMOUSE_SHELL_NONCE;
  return next;
}

// Every Program Resume token a host may issue: `RESUME_TOKEN_RE` in
// lib/src/host/program-resume.ts, mirrored because this file loads no lib code.
const RESUME_TOKEN_RE = /^[A-Za-z0-9_-]{22,64}$/;
// Every shell nonce a host may issue. The scripts write it into a prompt
// string, where only these characters are inert.
const SHELL_NONCE_RE = RESUME_TOKEN_RE;

// Win32 only. The bundled node.exe is patched to the GUI subsystem
// (docs/specs/standalone.md -> "Windows node subsystem"), and a GUI-subsystem
// binary does not attach to an inherited console: run it inside a pane's
// ConPTY and stdin is already at EOF, there is no `setRawMode`, and output is
// dropped. `cargo run` leaves that node.exe's directory on the dev app's PATH
// for DLL resolution and panes inherit the app's env, so a bare `node` in a
// pane would find it. Never derive the directory from `process.execPath` —
// this module is also the VS Code pty host, and the agent-browser harness runs
// the sidecar under the developer's node (rationale).
function withoutGuiNodeDir(env, platform) {
  const key = pathEnvKey(env);
  if (platform !== 'win32' || !env.DORMOUSE_GUI_NODE_DIR || !env[key]) return env;
  // Entries compare case-insensitively, `/` as `\`, trailing separators ignored.
  const norm = (entry) => String(entry).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  const target = norm(env.DORMOUSE_GUI_NODE_DIR);
  const kept = env[key].split(';').filter((entry) => norm(entry) !== target);
  return { ...env, [key]: kept.join(';') };
}

// WSLENV entries carrying the dor CLI context into WSL and back unchanged: the
// POSIX launcher execs our Windows Node to reach the named pipe, so every value
// stays a Windows path for the CLI that reads it.
const WSL_CLI_ENV = [
  'DORMOUSE_NODE', 'DORMOUSE_CLI_JS', 'DORMOUSE_SURFACE_ID',
  'DORMOUSE_HOST', 'DORMOUSE_HOST_WORKSPACE',
  'DORMOUSE_CONTROL_SOCKET', 'DORMOUSE_CONTROL_TOKEN',
  'DORMOUSE_AGENT_BROWSER_BIN', 'DORMOUSE_PLAYWRIGHT_BIN',
];
// The terminal identity every pane gets (docs/specs/transport.md -> "iTerm2
// identity"), which programs in the distro read as much as Windows ones do.
const WSL_IDENTITY_ENV = ['TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'LC_TERMINAL', 'LC_TERMINAL_VERSION', 'COLORTERM'];
// dor/bin/dor adds its own return-only entries for these, so other Windows
// programs started from WSL never see them.
const WSL_LAUNCHER_ENV = ['ELECTRON_RUN_AS_NODE', 'PWD', 'WSL_DISTRO_NAME'];
// A Tool's launch line sets its run's key in the distro, after the spawn, for
// the Windows `dor` a built-in Tool runs on; empty, it carries no key.
const WSL_RUN_ENV = ['DOR_TOOL_KEY'];
const WSL_MANAGED_NAMES = new Set([...WSL_CLI_ENV, ...WSL_IDENTITY_ENV, ...WSL_LAUNCHER_ENV, ...WSL_RUN_ENV]);

// Replace conflicting flags inherited from a parent host, preserve user vars.
// Windows env names ignore case, so an inherited `WslEnv` is the same variable.
// Only names this pane has are listed: WSL sets every name WSLENV lists in the
// distro, one the pane lacks as an empty variable.
function withWslCliEnv(env) {
  const names = new Set(Object.keys(env).map((name) => name.toUpperCase()));
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'WSLENV');
  const inherited = key ? env[key].split(':').filter((entry) =>
    entry && !WSL_MANAGED_NAMES.has(entry.split('/')[0].toUpperCase())) : [];
  if (key) delete env[key];
  env.WSLENV = [...inherited, ...[...WSL_CLI_ENV, ...WSL_IDENTITY_ENV].filter((name) => names.has(name)), ...WSL_RUN_ENV].join(':');
}

// Basename of a shell path, lowercased and with any `.exe` dropped, handling
// both `/` and `\` separators so Windows paths (e.g. the absolute pwsh.exe path)
// resolve correctly — `path.posix.basename` would return a Windows path whole.
function shellStem(shell) {
  const base = String(shell || '').split(/[\\/]/).pop() || '';
  return base.toLowerCase().replace(/\.exe$/, '');
}

// Translate a Windows path to its WSL mount path (`C:\a\b` -> `/mnt/c/a/b`) so a
// script on the Windows filesystem can be referenced from inside a distro. Strips
// the `\\?\` verbatim prefix. Assumes the default automount root (`/mnt`); a
// distro that remaps it via /etc/wsl.conf won't resolve, and injection is skipped.
function winPathToWslMount(winPath) {
  const stripped = String(winPath).replace(/^\\\\\?\\/, '');
  const match = /^([A-Za-z]):[\\/]([\s\S]*)$/.exec(stripped);
  if (!match) return null;
  return `/mnt/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}`;
}

// A directory a Windows pane's shell reported, as a path Windows opens: a WSL
// shell's `/mnt/c/x` is `C:\x`, Git Bash's MSYS `/c/x` is `C:\x`. A WSL
// shell's other paths are the distro's, which only its `\\wsl.localhost`
// share reaches, and the resolver refuses every share: `DISTRO_ONLY`. Every
// other path passes through.
const DISTRO_ONLY = Symbol('distro-only');
function hostDirectory(dir, { platform, shell }) {
  if (platform !== 'win32' || typeof dir !== 'string' || !/^\/(?!\/)/.test(dir)) return dir;
  const stem = shellStem(shell);
  if (stem === 'bash') return canonicalizeWindowsCwd(dir);
  if (stem !== 'wsl') return dir;
  const drive = /^\/mnt\/([a-z])(?:\/(.*))?$/i.exec(dir);
  return drive ? `${drive[1].toUpperCase()}:\\${(drive[2] || '').replace(/\//g, '\\')}` : DISTRO_ONLY;
}

// Enable OSC 633 shell integration for shells that support reliable injection,
// returning possibly-modified { env, shellArgs }. The keystroke-based command
// heuristic remains the fallback for shells we can't inject (cmd.exe, others)
// or when the scripts aren't present on disk. See docs/specs/terminal-state.md ->
// "Shell-integration injection".
//
// zsh        — injected purely via env (`ZDOTDIR`), as reliable as a PATH prepend.
//        We point ZDOTDIR at our scripts and pass the user's real ZDOTDIR through
//        `USER_ZDOTDIR`; our dotfiles chain to the user's then install the hooks.
// bash       — injected via `--init-file`, which has no env equivalent. Because that
//        flag and login mode are mutually exclusive, we drop the login flag and
//        the script replicates login-profile sourcing itself. Injected whenever
//        the args are only interactive/login flags (so Git Bash, launched with
//        `--login -i`, is covered too); skipped for specific invocations like
//        `-c <cmd>`, since we'd be replacing them.
// PowerShell — injected by dot-sourcing our script via `-Command` (pwsh and
//        Windows PowerShell). We omit `-NoProfile` so the user's profile loads
//        first; the dot-sourced script then wraps their `prompt`. Augments an
//        interactive launch that already runs a startup command (so the VS
//        "Developer PowerShell" is covered); skips non-interactive one-offs.
// WSL  — `wsl.exe -d <distro>` launches the distro's login shell, where the
//        Windows-side injection can't reach. We append a `sh -c` detector that
//        execs bash with our `--init-file` (the bash script on the Windows FS,
//        referenced via its `/mnt/...` path) when the user's login shell is bash,
//        and otherwise execs their login shell — so non-bash users keep their
//        shell, fish with its key handler. bash is the only WSL shell we integrate.
function applyShellIntegration(shell, env, shellArgs, integrationDir, runtime = {}, shellNonce) {
  const fsModule = runtime.fsModule || fs;
  const platformPath = (runtime.platform || process.platform) === 'win32' ? path.win32 : path.posix;
  const stem = shellStem(shell);
  // The host's token for this spawn, which only an integrated shell reads:
  // its scripts sign every command boundary with it
  // (docs/specs/terminal-state.md -> "Shell-integration injection").
  const nonce = typeof shellNonce === 'string' && SHELL_NONCE_RE.test(shellNonce) ? shellNonce : null;
  const signing = nonce ? { ...env, DORMOUSE_SHELL_NONCE: nonce } : env;

  if (stem === 'zsh') {
    const zshDir = platformPath.join(integrationDir, 'zsh');
    if (fileExists(platformPath.join(zshDir, '.zshrc'), fsModule)) {
      return {
        env: { ...signing, ZDOTDIR: zshDir, USER_ZDOTDIR: env.ZDOTDIR || env.HOME || '' },
        shellArgs,
      };
    }
  }

  if (stem === 'bash' && shellArgs.every(arg => BASH_INJECTABLE_ARGS.has(arg))) {
    const script = platformPath.join(integrationDir, 'bash', 'shellIntegration.bash');
    if (fileExists(script, fsModule)) {
      return { env: signing, shellArgs: ['--init-file', script] };
    }
  }

  // fish brings its own OSC 133 integration; ours only unsets a Tool's key at
  // each prompt, as the other integrations do, after the user's config. Ahead
  // of any script argument, which would take what follows as its own.
  if (stem === 'fish') return { env, shellArgs: ['--init-command', FISH_KEY_HANDLER, ...shellArgs] };

  if (stem === 'pwsh' || stem === 'powershell') {
    const script = platformPath.join(integrationDir, 'pwsh', 'shellIntegration.ps1');
    if (fileExists(script, fsModule)) {
      const integratedArgs = powerShellIntegratedArgs(shellArgs, script);
      if (integratedArgs) return { env: signing, shellArgs: integratedArgs };
    }
  }

  // WSL: only the standard `-d <distro>` launch (the shape the picker emits).
  if (stem === 'wsl' && shellArgs.length === 2 && shellArgs[0] === '-d') {
    const script = platformPath.join(integrationDir, 'bash', 'shellIntegration.bash');
    const mount = winPathToWslMount(script);
    if (mount && fileExists(script, fsModule)) {
      // A `sh -c` detector, passed as one argv element so node-pty hands it to
      // wsl.exe → sh verbatim (no shell-quoting games). `-e`, not `--`: after
      // `--` wsl.exe runs the command through the distro's default shell, which
      // expands `$u` and `$login` before sh sees them. It reads the login shell
      // from /etc/passwd (NSS-independent, unlike getent which flaked on cold
      // starts) and: steps aside for an explicit zsh/fish login shell, whether or
      // not the distro has bash, giving fish its key handler; otherwise execs bash
      // with our init-file when bash exists (covering bash and an empty detection
      // — the safe default, since bash is near-universal on WSL); and falls back
      // to the login shell only when bash is absent (e.g. Alpine). The
      // init-file path is single-quoted for sh so spaces ("Program Files") survive,
      // with each `'` (a user name may hold one) written as `'\''`. The
      // environment stops at wsl.exe, so the nonce rides the detector, to bash
      // alone; it is base64url, which needs no quoting.
      // One sh statement per line for readability; joined into a single -c string.
      const quotedMount = `'${mount.replace(/'/g, "'\\''")}'`;
      const signBash = nonce ? `export DORMOUSE_SHELL_NONCE=${nonce}; ` : '';
      const detector = [
        'u=$(whoami 2>/dev/null);',
        'login=$(grep "^$u:" /etc/passwd 2>/dev/null | cut -d: -f7);',
        `case "$login" in *zsh) exec "$login" -l;; *fish) exec "$login" -l --init-command '${FISH_KEY_HANDLER}';; esac;`,
        `if command -v bash >/dev/null 2>&1; then ${signBash}exec bash --init-file ${quotedMount} -i; fi;`,
        'exec "${login:-/bin/sh}" -l',
      ].join(' ');
      return { env, shellArgs: [...shellArgs, '-e', 'sh', '-c', detector] };
    }
  }

  return { env, shellArgs };
}

/** The macOS system locale as a `LANG` value: `AppleLocale` (`en_US`,
 *  `zh-Hans_CN`, `en_US@rg=gbzzzz`) as `xx_YY.UTF-8` when the system has that
 *  locale, else `en_US.UTF-8`. `en_DE` names a region without a locale. */
function macLang(appleLocale, fsModule = fs) {
  const m = /^([a-z]{2,3})(?:-[A-Za-z]+)?_([A-Z]{2})(?![A-Za-z0-9])/.exec(appleLocale || '');
  const name = m && `${m[1]}_${m[2]}.UTF-8`;
  return name && directoryExists(`/usr/share/locale/${name}`, fsModule) ? name : 'en_US.UTF-8';
}

/** `defaults read -g AppleLocale`, or null. */
function readAppleLocale() {
  return new Promise((resolve) => {
    execFile('defaults', ['read', '-g', 'AppleLocale'], { timeout: 5000 }, (err, stdout) => {
      resolve(err ? null : String(stdout).trim() || null);
    });
  });
}

function resolveSpawnConfig(options, runtime = {}) {
  const { cols = 80, rows = 30, cwd: requestedCwd, shell: explicitShell, args: explicitArgs, surfaceId } = options || {};
  const platform = runtime.platform || process.platform;
  const env = {
    // Before `DORMOUSE_CLI_BIN` goes on PATH, which may lie under `$APPDIR`.
    ...withoutAppImageEnv(runtime.env || process.env),
    ...(options?.env || {}),
  };
  const osModule = runtime.osModule || os;
  const fsModule = runtime.fsModule || fs;
  const shell = resolveShell(explicitShell, platform, env, runtime.resolveBinary);
  // A WSL shell reports Linux directories, which only the distro resolves: it
  // starts there itself (`--cd`), from the default Windows directory.
  const wslCwd = platform === 'win32' && shellStem(shell) === 'wsl' && /^\/(?!\/)/.test(requestedCwd || '') ? requestedCwd : undefined;
  // Normalize the requested cwd into a native spelling before it reaches the OS,
  // so the directory check resolves and the casing the shell (and its children)
  // perceives is stable. See canonicalizeWindowsCwd.
  const cwd = wslCwd ? undefined : platform === 'win32' ? canonicalizeWindowsCwd(requestedCwd) : requestedCwd;
  const defaultCwd = resolveDefaultCwd(platform, env, osModule);
  const missingExplicitCwd = Boolean(cwd) && !directoryExists(cwd, fsModule);
  // An empty array means "no override," not "no args" — fall through to the
  // login-flag default so `~/.zprofile` runs and PATH includes Homebrew/asdf.
  const shellArgs = explicitArgs?.length ? explicitArgs
    : platform === 'win32' || LOGIN_ARG_UNSUPPORTED_SHELLS.has(shellStem(shell)) ? [] : ['-l'];

  // The per-shell scripts ship beside this file (standalone's `../sidecar/**/*`
  // resources glob); DORMOUSE_SHELL_INTEGRATION_DIR overrides that for a host
  // staging the sidecar elsewhere (VS Code's bundle) and for tests. Read from
  // the original env, before `paneEnvironment` strips it.
  const platformPath = platform === 'win32' ? path.win32 : path.posix;
  const integrationDir = env.DORMOUSE_SHELL_INTEGRATION_DIR || platformPath.join(runtime.dirname || __dirname, 'shell-integration');
  const childEnv = {
    ...paneEnvironment(env, platform),
    TERM_PROGRAM: 'iTerm.app',
    TERM_PROGRAM_VERSION: ITERM2_COMPAT_VERSION,
    LC_TERMINAL: 'iTerm2',
    LC_TERMINAL_VERSION: ITERM2_COMPAT_VERSION,
    // Advertise 24-bit color. xterm.js renders full truecolor, but the PTY is
    // spawned as `xterm-256color` with no other depth signal, so tools that gate
    // truecolor on env (e.g. supports-color) otherwise assume 256/ANSI-16 and
    // quantize RGB output. Windows Terminal is recognized as truecolor via
    // WT_SESSION; we aren't, so we advertise it explicitly. This is a color
    // *depth* signal only — light/dark *background* detection is separate (see
    // the OSC 10/11/12 color-query handling in terminal-protocol.ts).
    COLORTERM: 'truecolor',
    DORMOUSE_SURFACE_ID: surfaceId || options?.id || '',
  };
  // A Finder or Dock launch inherits launchd's environment, which sets no
  // locale: bash would then drop typed non-ASCII and `ls` print `?`.
  if (platform === 'darwin' && !childEnv.LANG && !childEnv.LC_ALL && !childEnv.LC_CTYPE) {
    childEnv.LANG = macLang(runtime.appleLocale, fsModule);
  }
  // The host's token for this spawn alone; the filter above drops any other.
  if (typeof options?.resumeToken === 'string' && RESUME_TOKEN_RE.test(options.resumeToken)) childEnv.OSC7577_TOKEN = options.resumeToken;
  // Every Windows pane, including PowerShell/cmd that later run wsl.
  if (platform === 'win32') {
    withWslCliEnv(childEnv);
    // cmd.exe, and CreateProcess for a name without a path, otherwise look in
    // the working directory before PATH: a command Dormouse types, such as an
    // agent's resume, must not run a program planted there.
    childEnv.NoDefaultCurrentDirectoryInExePath = '1';
  }
  const integrated = applyShellIntegration(shell, childEnv, shellArgs, integrationDir, runtime, options?.shellNonce);

  return {
    cols,
    rows,
    cwd: missingExplicitCwd ? defaultCwd : (cwd || defaultCwd),
    cwdWarning: missingExplicitCwd ? `unable to restore because directory ${cwd} was removed` : null,
    env: integrated.env,
    shell,
    // After integration, which recognizes only the exact `-d <distro>` launch.
    shellArgs: wslCwd ? ['--cd', wslCwd, ...integrated.shellArgs] : integrated.shellArgs,
  };
}

module.exports.resolveSpawnConfig = resolveSpawnConfig;
module.exports.RESUME_TOKEN_RE = RESUME_TOKEN_RE;
module.exports.WSL_CLI_ENV = WSL_CLI_ENV;
module.exports.withPrependedPath = withPrependedPath;
module.exports.withoutAppImageEnv = withoutAppImageEnv;
module.exports.canonicalizeWindowsCwd = canonicalizeWindowsCwd;

// ── Subprocesses ───────────────────────────────────────────────────────────

/** stdout of one subprocess, rejecting on spawn failure, non-zero exit, or
 *  timeout with the partial stdout on `err.stdout`. Never block on a child
 *  here: this event loop also carries every PTY's input and output
 *  (docs/specs/transport.md -> "Universal invariants"). `runtime.execFile`
 *  substitutes the same contract in tests. */
function runText(runtime, command, args, options = {}) {
  if (runtime.execFile) return Promise.resolve().then(() => runtime.execFile(command, args, options));
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { encoding: 'utf-8', windowsHide: true, ...options }, (err, stdout) => {
      if (err) { err.stdout = stdout; reject(err); } else resolve(stdout);
    });
    child.stdin?.end();
  });
}

/** `runText`'s stdout, or the partial stdout a failed run still printed. */
async function runTextLenient(runtime, command, args, options) {
  try { return await runText(runtime, command, args, options); }
  catch (err) { return typeof err?.stdout === 'string' ? err.stdout : ''; }
}

// ── Shell detection ────────────────────────────────────────────────────────

function fileExists(filePath, fsModule = fs) {
  try {
    return fsModule.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

async function detectWindowsShells(runtime = {}) {
  const env = runtime.env || process.env;
  const fsModule = runtime.fsModule || fs;
  const shells = [];

  // Windows PowerShell (built-in)
  const winPowerShell = windowsPowerShellPath(env);
  if (fileExists(winPowerShell, fsModule)) {
    shells.push({ name: 'Windows PowerShell', path: winPowerShell, args: [] });
  }

  // Command Prompt
  const cmdPath = resolveDefaultShell('win32', env);
  if (fileExists(cmdPath, fsModule)) {
    shells.push({ name: 'Command Prompt', path: cmdPath, args: [] });
  }

  // PowerShell Core (pwsh) — scan Program Files
  const pwshDirs = [
    path.win32.join(env.ProgramFiles || 'C:\\Program Files', 'PowerShell'),
    path.win32.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'PowerShell'),
  ];
  for (const dir of pwshDirs) {
    try {
      // A stable install before a preview beside it (`7` before `7-preview`),
      // then the highest version by number (`10` before `7`).
      const preview = (ver) => Number(/-preview$/i.test(ver));
      const versions = fsModule.readdirSync(dir)
        .sort((a, b) => preview(a) - preview(b) || b.localeCompare(a, 'en', { numeric: true }));
      for (const ver of versions) {
        const pwshPath = path.win32.join(dir, ver, 'pwsh.exe');
        if (fileExists(pwshPath, fsModule)) {
          shells.push({ name: 'PowerShell', path: pwshPath, args: [] });
          break; // only add the newest version
        }
      }
      if (shells.some((s) => s.name === 'PowerShell')) break;
    } catch { /* dir doesn't exist */ }
  }

  // WSL distributions. Read from the registry rather than `wsl.exe -l -q`: that
  // call hangs on its piped stdio when the sidecar has no console (the normal
  // packaged/GUI launch), so it would hit its timeout and drop every distro. The
  // registry (`HKCU\...\Lxss\<guid>\DistributionName`) is the same source wsl.exe
  // reads, mirroring how Windows Terminal enumerates WSL.
  //
  // windowsHide (CREATE_NO_WINDOW, set by runText) is essential, not cosmetic:
  // the sidecar is itself spawned CREATE_NO_WINDOW, and a console child without
  // that flag stalls on Windows console allocation — the actual reason the old
  // wsl.exe call timed out.
  const wslExe = windowsSystemPath(env, 'System32', 'wsl.exe');
  if (fileExists(wslExe, fsModule)) {
    try {
      const regExe = windowsSystemPath(env, 'System32', 'reg.exe');
      const raw = await runText(
        runtime,
        regExe,
        ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss', '/s', '/v', 'DistributionName'],
        { timeout: 5000 },
      );
      for (const line of raw.split(/\r?\n/)) {
        const match = line.match(/^\s*DistributionName\s+REG_SZ\s+(.+?)\s*$/);
        if (match) {
          shells.push({ name: match[1], path: wslExe, args: ['-d', match[1]] });
        }
      }
    } catch { /* no Lxss key (no distros installed) or reg.exe unavailable */ }
  }

  // Git Bash
  const gitBashPaths = [
    path.win32.join(env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
    path.win32.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
  ];
  for (const gbPath of gitBashPaths) {
    if (fileExists(gbPath, fsModule)) {
      shells.push({ name: 'Git Bash', path: gbPath, args: ['--login', '-i'] });
      break;
    }
  }

  // Visual Studio Developer shells
  const vsBasePaths = [
    env.ProgramFiles || 'C:\\Program Files',
    env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
  ];
  for (const base of vsBasePaths) {
    const vsRoot = path.win32.join(base, 'Microsoft Visual Studio');
    let years;
    try { years = fsModule.readdirSync(vsRoot); } catch { continue; }
    for (const year of years.sort().reverse()) {
      let editions;
      try { editions = fsModule.readdirSync(path.win32.join(vsRoot, year)); } catch { continue; }
      for (const edition of editions) {
        const toolsDir = path.win32.join(vsRoot, year, edition, 'Common7', 'Tools');

        // Developer Command Prompt
        const vsDevCmd = path.win32.join(toolsDir, 'VsDevCmd.bat');
        if (fileExists(vsDevCmd, fsModule) && fileExists(cmdPath, fsModule)) {
          shells.push({
            name: `Developer Command Prompt for VS ${year}`,
            path: cmdPath,
            args: ['/k', vsDevCmd],
          });
        }

        // Developer PowerShell
        const launchScript = path.win32.join(toolsDir, 'Launch-VsDevShell.ps1');
        if (fileExists(launchScript, fsModule) && fileExists(winPowerShell, fsModule)) {
          shells.push({
            name: `Developer PowerShell for VS ${year}`,
            path: winPowerShell,
            args: ['-NoExit', '-Command', `& { Import-Module "${launchScript}" }`],
          });
        }
      }
    }
  }

  return shells;
}

// Well-known interactive shells we offer in the picker on macOS/Linux when they
// exist on disk, in addition to the user's $SHELL. Listed by preference; the
// first entry of each basename wins (so $SHELL, added first, keeps its slot).
const COMMON_UNIX_SHELLS = [
  '/bin/zsh',
  '/bin/bash',
  '/opt/homebrew/bin/bash', '/usr/local/bin/bash',
  '/opt/homebrew/bin/fish', '/usr/local/bin/fish', '/usr/bin/fish',
  '/opt/homebrew/bin/zsh', '/usr/local/bin/zsh',
  '/bin/sh',
];

function detectUnixShells(runtime = {}) {
  const env = runtime.env || process.env;
  const fsModule = runtime.fsModule || fs;
  const seenByName = new Set();
  const shells = [];
  const add = (shellPath, trusted) => {
    if (!shellPath) return;
    const name = path.posix.basename(shellPath);
    // De-dupe by name so the picker shows one entry per shell, $SHELL winning.
    if (seenByName.has(name)) return;
    if (!trusted && !fileExists(shellPath, fsModule)) return;
    seenByName.add(name);
    shells.push({ name, path: shellPath, args: [] });
  };

  add(env.SHELL || '/bin/sh', true); // user's default, always first
  for (const candidate of COMMON_UNIX_SHELLS) add(candidate, false);
  return shells;
}

async function detectAvailableShells(runtime = {}) {
  const platform = runtime.platform || process.platform;
  if (platform === 'win32') {
    return detectWindowsShells(runtime);
  }
  return detectUnixShells(runtime);
}

module.exports.detectAvailableShells = detectAvailableShells;

/** Every `pid -> cwd` in `lsof -Fn` field output. Records are `p<pid>` blocks;
 *  within one, the `n` line after `fcwd` is that process's cwd. */
function parseCwdsFromLsof(output) {
  const cwds = new Map();
  let pid = null;
  let sawCwdFd = false;

  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith('p')) {
      const parsed = Number(line.slice(1));
      pid = Number.isInteger(parsed) ? parsed : null;
      sawCwdFd = false;
      continue;
    }

    if (pid === null) continue;

    if (line === 'fcwd') {
      sawCwdFd = true;
      continue;
    }

    if (sawCwdFd && line.startsWith('n')) {
      if (!cwds.has(pid)) cwds.set(pid, line.slice(1) || null);
      sawCwdFd = false;
    }
  }

  return cwds;
}

module.exports.parseCwdsFromLsof = parseCwdsFromLsof;

/**
 * `pid -> cwd` for every pid that could be resolved, in ONE pass.
 *
 * Batched at this layer because a save probes every terminal pane at once:
 * one `lsof` for N pids instead of N spawns is the whole point
 * (docs/specs/transport.md -> "Persisted session types"). Linux is a readlink per pid
 * with no subprocess to batch, and Windows resolves nothing.
 */
async function getCwdsForPids(pids, runtime = {}) {
  const fsModule = runtime.fsModule || fs;
  const found = new Map();
  const unresolved = [];
  if ((runtime.platform || process.platform) === 'win32') return found;

  // Linux: /proc/<pid>/cwd symlink.
  for (const pid of pids) {
    try {
      found.set(pid, fsModule.readlinkSync(`/proc/${pid}/cwd`));
    } catch { unresolved.push(pid); /* not Linux or proc unavailable */ }
  }
  if (unresolved.length === 0) return found;

  // macOS: lsof. `-a` is required so `-p` and `-d cwd` are combined instead
  // of OR'ed, which otherwise returns unrelated processes and often `/`.
  // `lsof` exits non-zero when ANY requested pid is gone, and still prints the
  // ones it did resolve. Throwing that stdout away is what turned one dead pid
  // into every pane losing its cwd for that save — and a quit teardown, which
  // kills and then flushes, is exactly when a pid goes missing mid-batch.
  // Borrows the port probes' per-subprocess cap; it only bounds a stuck `lsof`.
  const out = await runTextLenient(runtime, 'lsof', ['-a', '-d', 'cwd', '-p', unresolved.join(','), '-Fn'], {
    timeout: OPEN_PORT_TIMEOUT_MS,
  });
  for (const [pid, cwd] of parseCwdsFromLsof(out)) {
    if (cwd) found.set(pid, cwd);
  }

  return found;
}

module.exports.getCwdsForPids = getCwdsForPids;

// ── Open-port discovery ──────────────────────────────────────────────────────
//
// `getOpenPortsForPids(roots)` answers, per root pid, "which TCP ports are
// listening, opened by this shell or any of its descendant processes?" It works
// in two steps that are each platform-specific but share the same shape:
//
//   1. readProcessTable + buildDescendantSet — walk the process tree to the
//      full set of PIDs rooted at the shell (itself plus every transitive child).
//   2. getListeningPortsForPids(pids) — enumerate TCP sockets in the LISTEN
//      state owned by any PID in that set.
//
// No third-party dependencies: Linux reads /proc directly, macOS shells out to
// `ps` + `lsof` (already used for cwd), and Windows uses PowerShell cmdlets with
// a `netstat -ano` fallback. Only listening TCP sockets are reported — this is
// the "what server is this terminal running" signal, without the churn of
// ephemeral outbound connections.

// Mirrors `OPEN_PORT_TIMEOUT_MS` in `lib/src/lib/platform/types.ts` and
// `standalone/src-tauri/src/lib.rs` — pinned by
// `lib/src/lib/mirrored-constants.test.ts`. Used as the per-subprocess timeout
// cap inside the open-port pipeline.
const OPEN_PORT_TIMEOUT_MS = 3000;
module.exports.OPEN_PORT_TIMEOUT_MS = OPEN_PORT_TIMEOUT_MS;

// Mirrors `OPEN_PORT_TIMEOUT_PER_ID_MS` in `lib/src/lib/platform/types.ts` and
// `standalone/src-tauri/src/lib.rs` — pinned by
// `lib/src/lib/mirrored-constants.test.ts`. A batched scan's socket
// enumeration is capped at `openPortScanTimeoutMs(terminals)`, not the
// per-terminal cap, because a batch can return more owned sockets.
const OPEN_PORT_TIMEOUT_PER_ID_MS = 100;
module.exports.OPEN_PORT_TIMEOUT_PER_ID_MS = OPEN_PORT_TIMEOUT_PER_ID_MS;

/** Socket-scan budget for one scan covering `count` terminals. The single-
 *  terminal path (`count` = 1) keeps `OPEN_PORT_TIMEOUT_MS` plus one allowance. */
function openPortScanTimeoutMs(count) {
  return OPEN_PORT_TIMEOUT_MS + OPEN_PORT_TIMEOUT_PER_ID_MS * count;
}
module.exports.openPortScanTimeoutMs = openPortScanTimeoutMs;

/**
 * Build the set of descendant PIDs (including rootPid) from a flat list of
 * [pid, ppid] pairs via breadth-first walk. Shared by every platform.
 */
function buildDescendantSet(pairs, rootPid) {
  return descendantsIn(childrenIndex(pairs), rootPid);
}

/** `ppid -> [pid]` from `[pid, ppid]` pairs, for walking one table from many roots. */
function childrenIndex(pairs) {
  const children = new Map();
  for (const [pid, ppid] of pairs) {
    if (!children.has(ppid)) children.set(ppid, []);
    children.get(ppid).push(pid);
  }
  return children;
}

function descendantsIn(children, rootPid) {
  const result = new Set([rootPid]);
  const queue = [rootPid];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const child of children.get(current) || []) {
      if (!result.has(child)) {
        result.add(child);
        queue.push(child);
      }
    }
  }
  return result;
}

module.exports.buildDescendantSet = buildDescendantSet;

/**
 * Extract the parent PID from the contents of a Linux /proc/<pid>/stat file.
 * The comm field (2nd) is wrapped in parens and may itself contain spaces and
 * parens, so we anchor on the last ')': state follows it, then ppid.
 */
function parseProcStatPpid(content) {
  const rparen = content.lastIndexOf(')');
  if (rparen < 0) return null;
  const rest = content.slice(rparen + 1).trim().split(/\s+/);
  // rest[0] = state, rest[1] = ppid
  const ppid = Number(rest[1]);
  return Number.isInteger(ppid) ? ppid : null;
}

module.exports.parseProcStatPpid = parseProcStatPpid;

/** Parse `ps -axo pid=,ppid=[,comm=]` output into [pid, ppid] pairs, with the
 *  name as a third entry when listed (it may hold spaces). */
function parsePsPairs(output) {
  const pairs = [];
  for (const line of output.split(/\r?\n/)) {
    const match = line.trim().match(/^(\d+)\s+(\d+)(?:\s+(.+))?$/);
    if (match) pairs.push(match[3] === undefined ? [Number(match[1]), Number(match[2])] : [Number(match[1]), Number(match[2]), match[3]]);
  }
  return pairs;
}

module.exports.parsePsPairs = parsePsPairs;

// Windows processes a shell keeps for its whole life, which are no work of the
// user's: Git Bash's launcher runs MSYS bash beneath it, and wsl.exe a relay
// and its host with a console. Keyed by the shell's own name.
const WINDOWS_SHELL_PLUMBING = new Map([
  ['bash', new Set(['bash.exe'])],
  ['wsl', new Set(['wsl.exe', 'wslhost.exe', 'conhost.exe'])],
]);

/**
 * Whether the shell at `rootPid` runs anything: a descendant beyond its own
 * Windows plumbing (`WINDOWS_SHELL_PLUMBING`). Throws when the scan fails or
 * misses the shell, since unknown work is never idle
 * (docs/specs/terminal-context.md).
 */
async function shellHasWork(rootPid, shell, runtime = {}) {
  const table = await readProcessTable(runtime);
  if (!table || !table.some(([pid]) => pid === rootPid)) throw new Error('Unable to inspect terminal processes');
  const plumbing = (runtime.platform || process.platform) === 'win32' && WINDOWS_SHELL_PLUMBING.get(shellStem(shell));
  // Plumbing counts as the shell only beneath the shell itself, so work it
  // starts under plumbing is still found.
  const shellPids = buildDescendantSet(plumbing ? table.filter(([, , name]) => plumbing.has((name || '').toLowerCase())) : [], rootPid);
  return [...buildDescendantSet(table, rootPid)].some((pid) => !shellPids.has(pid));
}

module.exports.shellHasWork = shellHasWork;

/**
 * The outermost process beneath `rootPid` in `table` (`readProcessTable`'s),
 * breadth first and the root itself excluded, whose executable is one of
 * `commands`: `{ pid, command }`, or null. Names compare by `shellStem`.
 * `msysRows` (`readMsysRows`'s) reach past MSYS execs, their finds last.
 */
function findAgentProcess(table, rootPid, commands, msysRows = []) {
  const wanted = new Set(commands.map((command) => command.toLowerCase()));
  const names = new Map(table.map(([pid, , name]) => [pid, name]));
  const children = childrenIndex(table);
  const pids = descendantsIn(children, rootPid);
  adoptMsysDescendants([pids], children, msysRows);
  for (const pid of pids) {
    const command = pid === rootPid ? '' : shellStem(names.get(pid));
    if (wanted.has(command)) return { pid, command };
  }
  return null;
}

module.exports.findAgentProcess = findAgentProcess;

/** Every process on this platform as `[pid, ppid, name]`, names read in the
 *  same pass as the pairs (one query instead of two: ~0.3 s per scan on
 *  Windows, 2026-10-02), or null when the scan fails or the platform is
 *  unknown. */
async function readProcessTable(runtime) {
  const platform = runtime.platform || process.platform;
  const fsModule = runtime.fsModule || fs;

  try {
    if (platform === 'linux') {
      const pairs = [];
      for (const entry of fsModule.readdirSync('/proc')) {
        if (!/^\d+$/.test(entry)) continue;
        try {
          const stat = fsModule.readFileSync(`/proc/${entry}/stat`, 'utf-8');
          const ppid = parseProcStatPpid(stat);
          if (ppid != null) pairs.push([Number(entry), ppid, stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'))]);
        } catch { /* process vanished mid-scan */ }
      }
      return pairs;
    }

    // macOS: ps gives the whole table.
    if (platform === 'darwin') {
      const out = await runText(runtime, 'ps', ['-axo', 'pid=,ppid=,comm='], { timeout: OPEN_PORT_TIMEOUT_MS });
      return parsePsPairs(out);
    }

    if (platform === 'win32') return windowsProcessRows(JSON.parse(await runPowerShell(WINDOWS_PROCESS_QUERY, runtime)));
  } catch {
    return null;
  }
  return null;
}

module.exports.readProcessTable = readProcessTable;

const WINDOWS_PROCESS_QUERY = 'Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress';
const WINDOWS_LISTENER_QUERY = 'Get-NetTCPConnection -State Listen -ErrorAction Stop | Select-Object LocalAddress,LocalPort,OwningProcess | ConvertTo-Json -Compress';
// A port scan's two queries in ONE Windows PowerShell 5.1 start, since the
// start costs more than either query (about 595 ms for both in one start
// against 810 ms as two, Windows 11, 2026-11-10). Each answer prints on its
// own line behind its tag; a query that fails prints nothing, leaving the
// other's answer intact. `Get-NetTCPConnection` fails when nothing listens,
// as it does alone, which sends the scan to `netstat`.
const WINDOWS_PORT_SCAN_SCRIPT = `try { 'P' + (${WINDOWS_PROCESS_QUERY}) } catch {}; try { 'S' + (${WINDOWS_LISTENER_QUERY}) } catch {}`;
module.exports.WINDOWS_PORT_SCAN_SCRIPT = WINDOWS_PORT_SCAN_SCRIPT;

/** `[pid, ppid, name]` rows of `WINDOWS_PROCESS_QUERY`'s parsed JSON. */
function windowsProcessRows(parsed) {
  return normalizeJsonArray(parsed)
    .map((r) => [Number(r.ProcessId), Number(r.ParentProcessId), r.Name == null ? undefined : String(r.Name)])
    .filter(([pid, ppid]) => Number.isInteger(pid) && Number.isInteger(ppid));
}

/** `{ pairs, sockets }` from `WINDOWS_PORT_SCAN_SCRIPT` output: the process
 *  table as `readProcessTable` gives it, and `parseNetTcpConnections` rows;
 *  each null when its query answered nothing usable. */
function parseWindowsPortScan(output) {
  let pairs = null;
  let sockets = null;
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    try {
      if (line.startsWith('P')) pairs = windowsProcessRows(JSON.parse(line.slice(1)));
      else if (line.startsWith('S')) sockets = parseNetTcpConnections(line.slice(1));
    } catch { /* this query's answer is unusable; the other's stands */ }
  }
  return { pairs, sockets };
}
module.exports.parseWindowsPortScan = parseWindowsPortScan;

/** Format a Linux /proc/net hex IPv4 address (little-endian per byte). */
function parseHexIpv4(hex) {
  const octets = [];
  for (let i = 0; i < 8; i += 2) {
    octets.push(parseInt(hex.slice(i, i + 2), 16));
  }
  return octets.reverse().join('.');
}

module.exports.parseHexIpv4 = parseHexIpv4;

/**
 * Format a Linux /proc/net hex IPv6 address. The kernel stores it as four
 * 32-bit words in host byte order, so each 4-byte word is byte-reversed before
 * the 16 bytes are grouped and zero-compressed into canonical form.
 */
function parseHexIpv6(hex) {
  const bytes = [];
  for (let w = 0; w < 4; w++) {
    const word = hex.slice(w * 8, w * 8 + 8);
    for (let b = 3; b >= 0; b--) bytes.push(word.slice(b * 2, b * 2 + 2));
  }
  const groups = [];
  for (let i = 0; i < 16; i += 2) {
    groups.push(parseInt(bytes[i], 16) * 256 + parseInt(bytes[i + 1], 16));
  }
  return compressIpv6(groups);
}

module.exports.parseHexIpv6 = parseHexIpv6;

/** Collapse the longest run of zero groups in an 8-group IPv6 address to "::". */
function compressIpv6(groups) {
  let bestStart = -1;
  let bestLen = 0;
  let runStart = -1;
  let runLen = 0;
  for (let i = 0; i < groups.length; i++) {
    if (groups[i] === 0) {
      if (runStart < 0) runStart = i;
      runLen++;
      if (runLen > bestLen) { bestLen = runLen; bestStart = runStart; }
    } else {
      runStart = -1;
      runLen = 0;
    }
  }
  const hex = groups.map((g) => g.toString(16));
  if (bestLen < 2) return hex.join(':');
  const head = hex.slice(0, bestStart).join(':');
  const tail = hex.slice(bestStart + bestLen).join(':');
  return `${head}::${tail}`;
}

/**
 * Parse a /proc/net/tcp or /proc/net/tcp6 table into listening-socket records;
 * a row whose inode is not in `inodeToPid` keeps `pid` undefined.
 * State `0A` is TCP_LISTEN.
 */
function parseProcNetTcp(content, family, inodeToPid) {
  const ports = [];
  const lines = content.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const tokens = lines[i].trim().split(/\s+/);
    if (tokens.length < 10) continue;
    if (tokens[3] !== '0A') continue; // TCP_LISTEN
    const inode = tokens[9];
    const pid = inodeToPid.get(inode);
    const [hexIp, hexPort] = tokens[1].split(':');
    if (!hexPort) continue;
    ports.push({
      protocol: 'tcp',
      family,
      address: family === 'IPv6' ? parseHexIpv6(hexIp) : parseHexIpv4(hexIp),
      port: parseInt(hexPort, 16),
      pid,
    });
  }
  return ports;
}

module.exports.parseProcNetTcp = parseProcNetTcp;

function linuxListeningPorts(pids, runtime = {}) {
  const fsModule = runtime.fsModule || fs;
  const pidSet = new Set(pids);

  // Map socket inode -> owning pid by reading each pid's open fds.
  const inodeToPid = new Map();
  for (const pid of pidSet) {
    let fds;
    try { fds = fsModule.readdirSync(`/proc/${pid}/fd`); } catch { continue; }
    for (const fd of fds) {
      try {
        const link = fsModule.readlinkSync(`/proc/${pid}/fd/${fd}`);
        const match = /^socket:\[(\d+)\]$/.exec(link);
        if (match) inodeToPid.set(match[1], pid);
      } catch { /* fd closed mid-scan */ }
    }
  }

  const ports = [];
  for (const [file, family] of [['/proc/net/tcp', 'IPv4'], ['/proc/net/tcp6', 'IPv6']]) {
    try {
      ports.push(...parseProcNetTcp(fsModule.readFileSync(file, 'utf-8'), family, inodeToPid));
    } catch { /* file absent (e.g. IPv6 disabled) */ }
  }

  // Attach process names from /proc/<pid>/comm, reading each pid at most once.
  const nameByPid = new Map();
  for (const entry of ports) {
    if (entry.pid === undefined) continue;
    if (!nameByPid.has(entry.pid)) {
      let name;
      try { name = fsModule.readFileSync(`/proc/${entry.pid}/comm`, 'utf-8').trim(); } catch { /* gone */ }
      nameByPid.set(entry.pid, name);
    }
    entry.processName = nameByPid.get(entry.pid);
  }
  return ports;
}

/**
 * Parse `lsof -nP -iTCP -sTCP:LISTEN ... -Fpcnt` field output (macOS). Records
 * are keyed by single-char field types: p=pid, c=command, t=type (IPv4/IPv6),
 * n=name (addr:port). A listening name looks like `*:3000`, `127.0.0.1:3000`,
 * or `[::1]:8080`.
 */
function parseLsofListening(output) {
  const ports = [];
  let pid;
  let command;
  let family = 'IPv4';
  for (const line of output.split(/\r?\n/)) {
    if (!line) continue;
    const tag = line[0];
    const value = line.slice(1);
    if (tag === 'p') { pid = Number(value); continue; }
    if (tag === 'c') { command = value; continue; }
    if (tag === 't') { if (value === 'IPv4' || value === 'IPv6') family = value; continue; }
    if (tag === 'n') {
      const parsed = parseHostPort(value, family);
      if (parsed) {
        ports.push({ protocol: 'tcp', family, address: parsed.address, port: parsed.port, pid, processName: command });
      }
    }
  }
  return ports;
}

module.exports.parseLsofListening = parseLsofListening;

/** Split an "address:port" token, handling `*`, IPv4, and bracketed IPv6. */
function parseHostPort(token, wildcardFamily = 'IPv4') {
  let address;
  let portStr;
  if (token.startsWith('[')) {
    const end = token.indexOf(']');
    if (end < 0) return null;
    address = token.slice(1, end);
    portStr = token.slice(end + 2); // skip "]:"
  } else {
    const colon = token.lastIndexOf(':');
    if (colon < 0) return null;
    address = token.slice(0, colon);
    portStr = token.slice(colon + 1);
  }
  if (address === '*') address = wildcardFamily === 'IPv6' ? '::' : '0.0.0.0';
  const port = Number(portStr);
  if (!Number.isInteger(port) || port <= 0) return null;
  return { address, port };
}

async function macListeningPorts(runtime = {}) {
  // Every visible listener, not just `-p` owned ones: an unrelated process may
  // shadow a wildcard socket. Keep partial stdout on nonzero exit.
  const out = await runTextLenient(
    runtime,
    'lsof',
    ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcnt'],
    { timeout: runtime.scanTimeoutMs ?? OPEN_PORT_TIMEOUT_MS },
  );
  return parseLsofListening(out);
}

/** ConvertTo-Json emits a bare object (not an array) for a single row. */
function normalizeJsonArray(parsed) {
  return Array.isArray(parsed) ? parsed : parsed == null ? [] : [parsed];
}

/**
 * Parse `Get-NetTCPConnection -State Listen | Select LocalAddress,LocalPort,
 * OwningProcess` JSON.
 */
function parseNetTcpConnections(json) {
  const rows = normalizeJsonArray(JSON.parse(json));
  const ports = [];
  for (const row of rows) {
    const pid = Number(row.OwningProcess);
    const port = Number(row.LocalPort);
    if (!Number.isInteger(port)) continue;
    const address = String(row.LocalAddress);
    ports.push({
      protocol: 'tcp',
      family: address.includes(':') ? 'IPv6' : 'IPv4',
      address,
      port,
      pid,
    });
  }
  return ports;
}

module.exports.parseNetTcpConnections = parseNetTcpConnections;

/** Parse `netstat -ano` LISTENING TCP rows (Windows fallback for older hosts). */
function parseNetstatListening(output) {
  const ports = [];
  for (const line of output.split(/\r?\n/)) {
    const tokens = line.trim().split(/\s+/);
    if (tokens.length < 5) continue;
    if (!/^TCP$/i.test(tokens[0])) continue;
    if (!/^LISTENING$/i.test(tokens[3])) continue;
    const pid = Number(tokens[4]);
    const parsed = parseHostPort(tokens[1]);
    if (!parsed) continue;
    ports.push({
      protocol: 'tcp',
      family: parsed.address.includes(':') ? 'IPv6' : 'IPv4',
      address: parsed.address,
      port: parsed.port,
      pid,
    });
  }
  return ports;
}

module.exports.parseNetstatListening = parseNetstatListening;

function runPowerShell(script, runtime, timeout = OPEN_PORT_TIMEOUT_MS) {
  return runText(runtime, windowsPowerShellPath(runtime.env || process.env), ['-NoProfile', '-NonInteractive', '-Command', script], { timeout });
}

/** Milliseconds left of `budgetMs` from now, for each step of a scan in turn;
 *  throws once none remain. */
function scanDeadline(runtime, budgetMs) {
  const now = runtime.now || (() => performance.now());
  const deadline = now() + budgetMs;
  return () => {
    const ms = Math.ceil(deadline - now());
    if (ms <= 0) throw new Error('port scan deadline exhausted');
    return ms;
  };
}

/** `runtime.netTcpConnections` holds the rows a port scan already read beside
 *  its process table (`WINDOWS_PORT_SCAN_SCRIPT`), or null when that query
 *  failed there; absent, the cmdlet runs here. `runtime.scanRemaining` is the
 *  port scan's deadline, when one already runs. */
async function windowsListeningPorts(runtime = {}, names) {
  const remaining = runtime.scanRemaining || scanDeadline(runtime, runtime.scanTimeoutMs ?? OPEN_PORT_TIMEOUT_MS);
  let ports;
  try {
    if (runtime.netTcpConnections === null) throw new Error('Get-NetTCPConnection failed');
    ports = runtime.netTcpConnections || parseNetTcpConnections(await runPowerShell(WINDOWS_LISTENER_QUERY, runtime, remaining()));
  } catch {
    try {
      const netstat = windowsSystemPath(runtime.env || process.env, 'System32', 'netstat.exe');
      ports = parseNetstatListening(await runText(runtime, netstat, ['-ano', '-p', 'TCP'], { timeout: remaining() }));
    } catch { return []; }
  }
  // Names come from the process-table read; a failed read leaves ports unnamed.
  return ports.map((port) => ({ ...port, processName: names?.get(port.pid) }));
}

/** Each platform scan returns every listener it can see, so wildcard
 *  destinations are chosen before filtering to `pids`. `names` (pid -> process
 *  name) labels the Windows ports, whose socket table carries none; other
 *  platforms read names alongside their sockets. */
async function getListeningPortsForPids(pids, runtime = {}, names) {
  if (pids.length === 0) return [];
  const platform = runtime.platform || process.platform;
  let visible;
  if (platform === 'linux') visible = linuxListeningPorts(pids, runtime);
  else if (platform === 'darwin') visible = await macListeningPorts(runtime);
  else if (platform === 'win32') visible = await windowsListeningPorts(runtime, names);
  else return [];
  const owned = new Set(pids);
  return withConnectAddresses(visible).filter((entry) => owned.has(entry.pid));
}

module.exports.getListeningPortsForPids = getListeningPortsForPids;

/** Each wildcard's loopback candidates in order, with the bind addresses that
 *  claim a candidate first (whoever owns them, the wildcard's own process
 *  included). IPv4 is spelled mapped too: lsof and Windows print
 *  `::ffff:127.0.0.1`, /proc compresses to `::ffff:7f00:1`. An IPv6 wildcard's
 *  dual-stack IPv4 fallback must not cross into a separate IPv4 wildcard. */
const IPV4_LOOPBACK_BINDS = ['127.0.0.1', '::ffff:127.0.0.1', '::ffff:7f00:1'];
const WILDCARD_LOOPBACK_CANDIDATES = {
  '0.0.0.0': [['127.0.0.1', IPV4_LOOPBACK_BINDS]],
  '::': [['::1', ['::1']], ['127.0.0.1', [...IPV4_LOOPBACK_BINDS, '0.0.0.0']]],
};

/** Set `connectAddress` on each wildcard socket: its first loopback candidate
 *  no other listener on the port claims, or null when all are claimed. Run it
 *  over every visible listener, not only owned ones. An IPv6-only socket may
 *  still refuse the IPv4 fallback; this is a scan-time choice, not a
 *  reservation against later socket changes. */
function withConnectAddresses(ports) {
  const addressesByPort = new Map();
  for (const { port, address } of ports) {
    if (!addressesByPort.has(port)) addressesByPort.set(port, new Set());
    addressesByPort.get(port).add(address);
  }
  return ports.map((entry) => {
    const candidates = WILDCARD_LOOPBACK_CANDIDATES[entry.address];
    if (!candidates) return entry;
    const bound = addressesByPort.get(entry.port);
    const free = candidates.find(([, claimedBy]) => !claimedBy.some((address) => bound.has(address)));
    return { ...entry, connectAddress: free ? free[0] : null };
  });
}

module.exports.withConnectAddresses = withConnectAddresses;

/** De-duplicated by (family, address, port) and sorted by port, then address — the shape a
 *  caller reads a Surface's ports in. */
function dedupeListeningPorts(ports) {
  const seen = new Map();
  for (const entry of ports) {
    const key = `${entry.wslDistro ?? ''}|${entry.family}|${entry.address}|${entry.port}`;
    if (!seen.has(key)) seen.set(key, entry);
  }
  return [...seen.values()].sort((a, b) => a.port - b.port || a.address.localeCompare(b.address));
}

// ── Windows shells whose work the process table cannot follow ───────────────
//
// Git Bash: an MSYS program's exec of another (winpty, a shell-script shim such
// as npm installs) replaces the Windows process, so the program it runs names a
// parent that no longer exists. MSYS's own `ps` keeps the link (its pids
// survive exec) and names each process's Windows pid.
//
// WSL: a Linux listener is no Windows process, and with mirrored networking
// not even a Windows socket. The distro finds the pane's processes itself, by
// the DORMOUSE_SURFACE_ID the pane's WSLENV carries in.

/** `[msysPid, msysPpid, winpid]` rows of MSYS `ps` output. */
function parseMsysPs(output) {
  const rows = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*[A-Z]?\s*(\d+)\s+(\d+)\s+\d+\s+(\d+)\s/.exec(line);
    if (match) rows.push([Number(match[1]), Number(match[2]), Number(match[3])]);
  }
  return rows;
}

module.exports.parseMsysPs = parseMsysPs;

/** `parseMsysPs` rows, [] when `ps` fails, from the MSYS `ps.exe` beside a Git
 *  Bash shell (`bin\bash.exe` or `usr\bin\bash.exe`); undefined for any other
 *  shell, which starts nothing. */
function readMsysRows(shell, runtime = {}) {
  if (!shell || shellStem(shell) !== 'bash') return undefined;
  const dir = path.win32.dirname(shell);
  const msysPs = [path.win32.join(dir, 'ps.exe'), path.win32.join(dir, '..', 'usr', 'bin', 'ps.exe')]
    .find((candidate) => fileExists(candidate, runtime.fsModule));
  return msysPs && runTextLenient(runtime, msysPs, ['-a'], { timeout: OPEN_PORT_TIMEOUT_MS }).then(parseMsysPs);
}

/** Grows each owned set across MSYS execs: an MSYS process it holds owns its
 *  MSYS descendants, and each of those its Windows descendants. A set keeps an
 *  adopted process ahead of what runs beneath it. */
function adoptMsysDescendants(owned, children, msysRows) {
  const byWinpid = new Map(msysRows.map(([pid, , winpid]) => [winpid, pid]));
  const winpidOf = new Map(msysRows.map(([pid, , winpid]) => [pid, winpid]));
  const msysChildren = childrenIndex(msysRows);
  for (const pids of owned) {
    // Each adopted Windows subtree may hold another MSYS process, so newly
    // owned pids are visited in turn.
    const pending = [...pids];
    while (pending.length > 0) {
      const msys = byWinpid.get(pending.pop());
      if (msys === undefined) continue;
      for (const child of descendantsIn(msysChildren, msys)) {
        const winpid = winpidOf.get(child);
        if (winpid === undefined || pids.has(winpid)) continue;
        for (const descendant of descendantsIn(children, winpid)) {
          if (!pids.has(descendant)) { pids.add(descendant); pending.push(descendant); }
        }
      }
    }
  }
}

const SURFACE_ID_PATTERN = /^[A-Za-z0-9:._-]+$/;

/** The `sh` script listing, inside a distro, the processes whose environment
 *  names one of `surfaceIds`, their sockets, and the distro's TCP tables. */
function wslPortScript(surfaceIds) {
  const alternatives = surfaceIds.map((id) => id.replace(/\./g, '\\.')).join('|');
  return [
    `m=$(grep -s -H -a -z -o -x -E 'DORMOUSE_SURFACE_ID=(${alternatives})' /proc/[0-9]*/environ | tr '\\0' '\\n');`,
    'echo "$m";',
    'for x in $(echo "$m" | sed -n "s#^/proc/\\([0-9]*\\)/environ:.*#\\1#p"); do',
    'c=; read -r c < /proc/$x/comm 2>/dev/null; echo "@$x $c"; ls -l /proc/$x/fd 2>/dev/null; done;',
    "echo '#tcp'; cat /proc/net/tcp 2>/dev/null; echo '#tcp6'; cat /proc/net/tcp6 2>/dev/null",
  ].join(' ');
}

/** Listening ports from `wslPortScript` output, each tagged with the surface
 *  id its process carries. */
function parseWslPortScan(output) {
  const surfaceOf = new Map();
  const names = new Map();
  const inodeToPid = new Map();
  const tables = { tcp: '', tcp6: '' };
  let section = 'env';
  let current;
  for (const line of output.split(/\r?\n/)) {
    if (line === '#tcp' || line === '#tcp6') { section = line.slice(1); continue; }
    if (section !== 'env') { tables[section] += line + '\n'; continue; }
    const env = /^\/proc\/(\d+)\/environ:DORMOUSE_SURFACE_ID=(.+)$/.exec(line);
    if (env) { surfaceOf.set(Number(env[1]), env[2]); continue; }
    const proc = /^@(\d+) ?(.*)$/.exec(line);
    if (proc) { current = Number(proc[1]); if (proc[2]) names.set(current, proc[2]); continue; }
    const socket = /socket:\[(\d+)\]/.exec(line);
    if (socket && current !== undefined) inodeToPid.set(socket[1], current);
  }
  return withConnectAddresses([
    ...parseProcNetTcp(tables.tcp, 'IPv4', inodeToPid),
    ...parseProcNetTcp(tables.tcp6, 'IPv6', inodeToPid),
  ]).filter((port) => surfaceOf.has(port.pid)).map((port) => ({ ...port, processName: names.get(port.pid), surfaceId: surfaceOf.get(port.pid) }));
}

/** Listening ports inside every running distro for `surfaceIds`, before the
 *  port scan's deadline (`remaining`); [] on any failure. */
async function wslListeningPorts(surfaceIds, runtime, remaining) {
  const env = runtime.env || process.env;
  const wsl = windowsSystemPath(env, 'System32', 'wsl.exe');
  // UTF-8 output: plain wsl.exe listings are UTF-16.
  const options = (timeout) => ({ timeout, env: { ...env, WSL_UTF8: '1' } });
  try {
    const listing = await runText(runtime, wsl, ['--list', '--running', '--quiet'], options(remaining()));
    const distros = listing.replace(/\0/g, '').split(/\r?\n/).map((name) => name.trim()).filter((name) => /^[A-Za-z0-9._-]+$/.test(name));
    const script = wslPortScript(surfaceIds);
    const scans = await Promise.all(distros.map((distro) =>
      runTextLenient(runtime, wsl, ['-d', distro, '-e', 'sh', '-c', script], options(remaining()))));
    return scans.flatMap((output, i) => parseWslPortScan(output).map((port) => ({ ...port, wslDistro: distros[i] })));
  } catch {
    return [];
  }
}

/**
 * `rootPid -> listening ports` for a whole set of terminals, in ONE process-table
 * read and ONE socket scan.
 *
 * Batched at this layer for the same reason `getCwdsForPids` is: `dor list --all
 * --ports` asks about every terminal of every Workspace at once, and each step is
 * a subprocess — two spawns for N terminals instead of 2N, and on Windows one
 * PowerShell start answering both. Returns [] per pid on any platform failure
 * rather than throwing.
 *
 * Each root is `{ pid, shell, surfaceId }`: on Windows its shell and Surface
 * drive the Git Bash and WSL reads above. Git Bash's runs beside the tables'
 * read; WSL's, needing that read's process names, in the step after it, where
 * the other platforms scan sockets.
 */
async function getOpenPortsForPids(rootList, runtime = {}) {
  const byRoot = new Map();
  const shellOf = new Map();
  const surfaceOf = new Map();
  for (const { pid, shell, surfaceId } of rootList) {
    if (!Number.isInteger(pid)) continue;
    shellOf.set(pid, shell);
    surfaceOf.set(pid, surfaceId);
  }
  const roots = [...shellOf.keys()];
  if (roots.length === 0) return byRoot;
  const windows = (runtime.platform || process.platform) === 'win32';
  // The socket scan's budget scales with the request (`budgetCount` when
  // coalesced requests share this scan); the process-table read's does not,
  // its cost being the whole table either way.
  const scanTimeoutMs = openPortScanTimeoutMs(runtime.budgetCount ?? roots.length);
  // Windows reads the socket table in the same start as the process table,
  // so that start and the reads after it (the netstat fallback, WSL) share
  // one deadline: both steps' budgets.
  const scanRemaining = windows ? scanDeadline(runtime, OPEN_PORT_TIMEOUT_MS + scanTimeoutMs) : undefined;

  let msysRead;
  if (windows) for (const shell of shellOf.values()) if ((msysRead = readMsysRows(shell, runtime))) break;
  const [tables, msysRows = []] = await Promise.all([
    // Both Windows tables from one PowerShell start; what it printed before
    // failing or timing out still counts.
    windows ? runPowerShell(WINDOWS_PORT_SCAN_SCRIPT, runtime, scanRemaining())
      .catch((err) => (typeof err?.stdout === 'string' ? err.stdout : '')).then(parseWindowsPortScan)
      : readProcessTable(runtime).then((pairs) => ({ pairs })),
    msysRead,
  ]);
  const { pairs } = tables;
  // A failed scan is tolerated here (unlike aux terminal work inspection): each root
  // then owns only itself.
  const children = pairs ? childrenIndex(pairs) : new Map();
  const owned = new Map(roots.map((root) => [root, descendantsIn(children, root)]));
  if (pairs && msysRows.length > 0) adoptMsysDescendants(owned.values(), children, msysRows);
  const union = new Set();
  for (const pids of owned.values()) for (const pid of pids) union.add(pid);

  // A root running wsl.exe anywhere beneath it, by the Surface it carries.
  const names = pairs ? new Map(pairs.map(([pid, , name]) => [pid, name])) : undefined;
  const wslSurfaces = new Map();
  if (windows && names) {
    for (const [root, pids] of owned) {
      const surfaceId = surfaceOf.get(root);
      if (surfaceId && SURFACE_ID_PATTERN.test(surfaceId) && [...pids].some((pid) => names.get(pid)?.toLowerCase() === 'wsl.exe')) wslSurfaces.set(root, surfaceId);
    }
  }

  const [ports, wslPorts] = await Promise.all([
    getListeningPortsForPids([...union], { ...runtime, scanTimeoutMs, scanRemaining, netTcpConnections: tables.sockets }, names),
    wslSurfaces.size > 0 ? wslListeningPorts([...new Set(wslSurfaces.values())], runtime, scanRemaining) : [],
  ]);
  for (const [root, pids] of owned) {
    const surfaceId = wslSurfaces.get(root);
    const linux = surfaceId ? wslPorts.filter((entry) => entry.surfaceId === surfaceId).map(({ surfaceId: _, ...entry }) => entry) : [];
    byRoot.set(root, dedupeListeningPorts([...ports.filter((entry) => pids.has(entry.pid)), ...linux]));
  }
  return byRoot;
}

module.exports.getOpenPortsForPids = getOpenPortsForPids;

/**
 * Directory validation belongs to context(); this only launches the native UI.
 * The path is terminal-reported (OSC 7), so any program names it: the opener
 * must never run a program it names.
 */
function openNativeDirectory(nativePath, done, runtime = {}) {
  const platform = runtime.platform || process.platform;
  if (platform === 'win32') {
    // Explorer splits its command line at commas, and a file it is handed it
    // runs, so `C:\x,\Users\me\evil.exe` would launch `\Users\me\evil.exe`.
    if (nativePath.includes(',')) return done(new Error('Explorer cannot open a path containing a comma'));
    // Explorer is a shell UI: acknowledge process launch, not its lifetime or
    // exit status. Keep OS-level launch errors visible to the caller.
    const explorer = windowsSystemPath(runtime.env || process.env, 'explorer.exe');
    const child = (runtime.spawn || spawn)(explorer, [nativePath], { windowsHide: true, stdio: 'ignore' });
    let settled = false;
    const finish = error => { if (!settled) { settled = true; done(error); } };
    child.once('error', finish);
    child.once('spawn', () => { child.unref(); finish(null); });
  } else {
    // `open` launches a bundle directory (`.app`, `.prefPane`, ...) instead of
    // showing it, so macOS reveals (`-R`), a plain folder too; xdg-open hands
    // any directory to the inode/directory handler.
    const [exe, args] = platform === 'darwin' ? ['open', ['-R', nativePath]] : ['xdg-open', [nativePath]];
    (runtime.execFile || execFile)(exe, args, { windowsHide: true }, done);
  }
}
module.exports.openNativeDirectory = openNativeDirectory;

// Paced input: docs/specs/transport.md -> "Paced input"; its rationale holds
// the measurements behind these numbers.
const PACED_CHUNK_BYTES = 256;
const PACED_CHUNK_GAP_MS = 10;
const PACED_KEY_SETTLE_MS = 100;

/** Split text into runs of at most PACED_CHUNK_BYTES UTF-8 bytes, never
 *  cutting a code point. */
function pacedTextRuns(text) {
  const runs = [];
  let start = 0;
  let bytes = 0;
  for (let i = 0; i < text.length;) {
    const codePoint = text.codePointAt(i);
    const size = codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
    if (bytes + size > PACED_CHUNK_BYTES) {
      runs.push(text.slice(start, i));
      start = i;
      bytes = 0;
    }
    bytes += size;
    i += codePoint > 0xffff ? 2 : 1;
  }
  if (text.length > start) runs.push(text.slice(start));
  return runs;
}
module.exports.pacedTextRuns = pacedTextRuns;

// node-pty 1.2.0-beta.18 on Windows frees a PTY's conout worker thread (an
// isolate, ~14 MB) and its input pipe only from `kill()`, and with
// `useConptyDll` not even then: `kill()` waits for output a closed pipe never
// sends. So every exited PTY pinned both for the life of the process, and a
// process with no other work never exited. Call once the PTY has exited, when
// ConPTY has flushed all it will. Optional chaining so a node-pty that renames
// these internals degrades to the leak, not a crash. Upstream:
// microsoft/node-pty#1025 (exit) and #977 (kill); remove this once a release
// we adopt fixes both (diffplug/dormouse#2142).
function releaseExitedWindowsPty(p) {
  const agent = p?._agent;
  try { agent?._conoutSocketWorker?.dispose(); } catch { /* already disposed */ }
  try { agent?._inSocket?.destroy(); } catch { /* already destroyed */ }
}
module.exports.releaseExitedWindowsPty = releaseExitedWindowsPty;

// node-pty 1.2.0-beta.19 on POSIX writes the master by its fd number, and its
// read socket closes that fd without stopping the writer: a write still in
// libuv's pool, or queued behind one, then lands on whatever next takes the
// number, such as the next terminal's input (#2366). So the socket's close
// drops the queue and waits for a write in flight to return. A node-pty without
// these internals is left as it is. Remove once a release we adopt fixes
// microsoft/node-pty#987 (#2412).
function closeWriterWithMaster(p) {
  const socket = p?._socket;
  const writer = p?._writeStream;
  const destroy = socket?._destroy;
  if (typeof destroy !== 'function' || !Array.isArray(writer?._writeQueue)) return;
  socket._destroy = function (error, callback) {
    // A queued write with no EAGAIN retry pending is in the pool. Its callback
    // calls `_processWriteQueue`, or empties the queue on an error.
    let returned = writer._writeQueue.length === 0 || writer._writeImmediate !== undefined;
    clearImmediate(writer._writeImmediate);
    writer.write = () => {};
    writer._processWriteQueue = () => { returned = true; };
    const close = () => {
      if (!returned && writer._writeQueue.length > 0) return void setTimeout(close, 1);
      writer._writeQueue.length = 0;
      destroy.call(this, error, callback);
    };
    close();
  };
}

/** Whether `pid` still runs. An unknown pid reads as running: ConPTY names its
 *  shell's only once connected. EPERM is a process this one may not signal. */
function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/**
 * Shared PTY manager — the single place where node-pty processes are managed.
 *
 * Usage: const mgr = require('./pty-core').create(send, nodePty)
 *   where send(event, data) is a transport callback.
 */

// `sliceSince` is injected rather than imported: its implementation is shared
// with the VS Code extension host and lives in `lib/src/host/replay-buffer.ts`,
// which reaches this process only as the generated `recovery.cjs` bundle. Taking
// it as an option keeps this file — and its `node --test` suite — free of any
// build artifact. `main.js` supplies the real one.
//
// `onAux(id, isAux)` hears every aux terminal decision — each spawn and each
// promotion that succeeds — so the host's alerts, which keep an aux terminal inert,
// read this map's answer rather than keeping their own (docs/specs/alert.md).
//
// `onInputWritten(id)` hears each slice of queued input (`sendInput`'s paced
// runs, or a `write` queued behind them) as it is written, which can be long
// after the call: on Windows a paused PTY must be read for input to arrive,
// and the host's flow control decides when.
//
// `splitOutput()` makes one PTY generation's OSC 367 splitter, which takes the
// Tool messages out of its output before the replay buffer or any `data`
// event sees it; each arrives as a `tool` event, in order with the output
// (docs/specs/dor-tool.md -> OSC 367). It is `createToolMessageSplitter` in
// `lib/src/lib/tool-message-splitter.ts`, injected as `sliceSince` is.
//
// `canonicalDirectory(path)` validates a directory to open and canonicalizes
// both sides of a `runsIn` compare, injected for the same reason:
// `canonicalLocalDirectory` in `lib/src/host/local-directory.ts`, which
// `main.js` takes from `git-info.cjs` and VS Code's `pty-host.js` bundles.
// The default opens nothing.
module.exports.create = function create(send, ptyModule, { platform = process.platform, openNative = openNativeDirectory, replay = false, sliceSince = null, splitOutput = () => (data) => [data], onAux = () => {}, canonicalDirectory = async () => null, resolveBinary = () => undefined, readLocale = platform === 'darwin' ? readAppleLocale : async () => null, scanPorts = createPortScanner((roots, count) => getOpenPortsForPids(roots, { budgetCount: count })), processAlive = isProcessAlive, onInputWritten = () => {}, readTable = () => readProcessTable({ platform }), readMsys = platform === 'win32' ? readMsysRows : () => undefined } = {}) {
  if (!ptyModule || typeof ptyModule.spawn !== 'function') {
    throw new TypeError('create() requires a node-pty compatible module');
  }
  // Read once, without blocking a spawn: one before it answers gets `en_US.UTF-8`.
  let systemLocale = null;
  readLocale().then((locale) => { systemLocale = locale; });

  const pty = ptyModule;
  const ptys = new Map(); // id -> pty.IPty
  const auxTerminals = new Map(); // id -> { parentId } for aux terminal PTYs
  // Every spawned, unkilled PTY (exited ones included). Only the standalone host
  // asks for `replay`; VS Code's extension host keeps its own buffers.
  // `chars` is what the buffer currently holds (a trim decrements it);
  // `received` is everything ever received and is never decremented, so it is the
  // only stable coordinate for marking a position in a pane's output
  // (docs/specs/transport.md -> "Universal invariants").
  const sessions = new Map(); // id -> { buffer: ReplayBuffer, shell, exitCode? }
  const REPLAY_CHARS = 200000;
  const ptyShells = new Map(); // id -> resolved shell executable
  // Repaint restoration belongs to the PTY owner, where every local and remote
  // resize passes: a later resize or repaint, exit, kill, or replacement
  // cancels it, and a Viewer's detach does not, or the PTY is left a row off
  // its xterm. A Viewer-local timer cannot see another display taking size
  // authority.
  const repaintTimers = new Map();
  const FORCE_REPAINT_BOUNCE_MS = 60;

  function cancelRepaint(id) {
    clearTimeout(repaintTimers.get(id));
    repaintTimers.delete(id);
  }

  // Per-PTY paced input, kept after its steps drain: `at` / `textAt` time the
  // last paced write and paced text, so a key sent by a later request still
  // settles. While steps are pending, every write for the id joins them, so
  // input keeps its order. Every path that retires a PTY cancels its input
  // first, so the `p` a drain captured is still the live one.
  const inputs = new Map(); // id -> { steps: [{ data, key, paced }], timer, at, textAt }

  function cancelInput(id, error = new Error('PTY input cancelled before delivery completed; some input may have been delivered')) {
    const input = inputs.get(id);
    for (const step of input?.steps ?? []) step.receipt?.reject(error);
    clearTimeout(input?.timer);
    inputs.delete(id);
  }

  function drainInput(id, p, input) {
    input.timer = undefined;
    while (input.steps.length > 0) {
      const step = input.steps[0];
      if (step.receipt) {
        input.steps.shift();
        step.receipt.resolve();
        continue;
      }
      if (step.paced) {
        const dueAt = step.key
          ? Math.max(input.at + PACED_CHUNK_GAP_MS, input.textAt + PACED_KEY_SETTLE_MS)
          : input.at + PACED_CHUNK_GAP_MS;
        const wait = dueAt - Date.now();
        if (wait > 0) {
          input.timer = setTimeout(() => drainInput(id, p, input), wait);
          return;
        }
      }
      input.steps.shift();
      try {
        p.write(step.data);
      } catch {
        // A PTY can die between its last write and the `onExit` that cancels
        // its input. Drop the rest rather than throw from a timer, which has
        // no caller to catch it and would take down every PTY in the process.
        cancelInput(id);
        return;
      }
      try {
        onInputWritten(id);
      } catch (error) {
        console.error(`[pty-core] onInputWritten failed for ${id}:`, error.message);
      }
      // Every write paces what follows it; only paced text settles a key. An
      // unpaced step drains in the same millisecond as the paced one before
      // it, so only a write straddling a millisecond can show the difference.
      if (inputs.get(id) !== input) return;
      input.at = Date.now();
      if (step.paced && !step.key) input.textAt = input.at;
    }
  }

  function validAuxOwner(id, aux) {
    return typeof aux.parentId === 'string'
      && aux.parentId !== id && sessions.has(aux.parentId) && !auxTerminals.has(aux.parentId)
      && ![...auxTerminals].some(([otherId, other]) => otherId !== id && other.parentId === aux.parentId);
  }

  function failSpawn(id, err) {
    console.error(`[pty-core] spawn failed for ${id}:`, err.message);
    send('error', { id, message: err.message });
    // `error` reaches no webview, so a first spawn that failed also exits, or
    // its seeded command runs forever.
    const live = ptys.get(id);
    if (!live) {
      send('exit', { id, exitCode: 1, signal: undefined });
      return;
    }
    // A live generation this spawn was to replace is already retired above
    // the PTY owner: the webview finished its run, and each host ended its
    // stream before asking. Stop it as the spawn would have, unlisted like a
    // kill, so its own exit ends the Session rather than leave a shell no
    // layer above still reads.
    cancelRepaint(id);
    cancelInput(id);
    ptys.delete(id);
    ptyShells.delete(id);
    try { stopPty(live); } catch (error) { console.error(`[pty-core] stopping the live PTY under ${id} failed:`, error.message); }
  }

  function spawn(id, options) {
    let config;
    try {
      config = resolveSpawnConfig({ ...options, id, surfaceId: id }, { platform, resolveBinary, appleLocale: systemLocale });
    } catch (err) {
      failSpawn(id, err);
      return;
    }
    if (!options?.aux) auxTerminals.delete(id);
    else if (validAuxOwner(id, options.aux)) auxTerminals.set(id, { parentId: options.aux.parentId });
    else {
      send('exit', { id, exitCode: 1 });
      return;
    }
    onAux(id, auxTerminals.has(id));

    let p;
    try {
      p = pty.spawn(config.shell, config.shellArgs, {
        name: 'xterm-256color',
        cols: config.cols,
        rows: config.rows,
        cwd: config.cwd,
        env: config.env,
        // Use node-pty's bundled OpenConsole (conpty.dll) on Windows instead of
        // the in-box CreatePseudoConsole. The in-box conhost *swallows* programs'
        // OSC 10/11/12 color queries (they never reach us, so we can't answer and
        // TUIs assume a dark background); the bundled OpenConsole forwards them to
        // the consumer, letting our protocol parser reply from the active theme —
        // the same passthrough Windows Terminal relies on. Verified end-to-end on
        // Windows. Ignored by node-pty on non-Windows platforms.
        useConptyDll: platform === 'win32',
      });
    } catch (err) {
      failSpawn(id, err);
      return;
    }
    if (platform !== 'win32') closeWriterWithMaster(p);

    cancelRepaint(id);
    cancelInput(id);
    // A spawn over a live generation — a cold restore that believed a host
    // silent through both list asks (`collectLivePtys`) — leaves the old shell
    // unreachable: nothing can write to it, and its output and exit no longer
    // speak for the id. Stop it rather than leak it: no later kill can reach a
    // PTY that is no longer in `ptys`.
    const displaced = ptys.get(id);
    ptys.set(id, p);
    if (displaced) {
      console.error(`[pty-core] spawn replaced a live PTY under ${id}; stopping the old one`);
      try { stopPty(displaced); } catch (error) { console.error(`[pty-core] stopping the displaced PTY under ${id} failed:`, error.message); }
    }
    const session = { buffer: new ReplayBuffer(REPLAY_CHARS), shell: config.shell };
    sessions.set(id, session);
    ptyShells.set(id, config.shell);

    const split = splitOutput();
    p.onData((read) => {
      // A generation replaced under the id never speaks for it, as its exit
      // does not: its late output would interleave into the Session that
      // replaced it. Output after its own exit still flows (ConPTY flushes late).
      const current = ptys.get(id);
      if (current && current !== p) return;
      for (const part of split(read)) {
        if (typeof part === 'string') output(part, current);
        else send('tool', { id, body: part.tool });
      }
    });
    const output = (data, current) => {
      // Appended BEFORE the send, and synchronously. Two consumers depend on
      // that order: the replay a reconnecting webview reads, and a Workspace
      // transfer, whose host suppresses this id's output the instant it
      // reassigns ownership and then asks for `list([id])` — so the chunk it
      // suppressed has to already be in the buffer the replay is built from,
      // exactly once (docs/specs/transport.md -> "Transferring a Workspace").
      if (replay && current === p) session.buffer.append(data);
      send('data', { id, data });
    };

    p.onExit(({ exitCode, signal }) => {
      if (platform === 'win32') releaseExitedWindowsPty(p);
      unpausable.add(p);
      resumePty(p);
      session.exitCode = exitCode;
      // A generation replaced under the id never reports: once a reaped Tool
      // respawns, the killed shell's late exit would end the new Session
      // (docs/specs/dor-tool.md -> Reaping). A killed one still does.
      const current = ptys.get(id);
      if (current && current !== p) return;
      send('exit', { id, exitCode, signal });
      if (current !== p) return;
      cancelRepaint(id);
      cancelInput(id);
      ptys.delete(id);
      ptyShells.delete(id);
    });

    if (config.cwdWarning) output(`\r\n${config.cwdWarning}\r\n`, p);

    console.error(`[pty-core] spawned: ${id} (${config.shell}, ${config.cols}x${config.rows})`);
  }

  // Console window parenting (docs/specs/standalone.md): `hex` is an HWND's
  // native-order bytes, which only the host can name. Best effort: a refusal is
  // logged and the terminal runs on unparented.
  function setParentWindow(ids, hex) {
    if (typeof hex !== 'string' || !/^(?:[0-9a-f]{2})+$/.test(hex)) return;
    const handle = Buffer.from(hex, 'hex');
    for (const id of Array.isArray(ids) ? ids : []) {
      const p = ptys.get(id);
      if (typeof p?.setParentWindow !== 'function') continue;
      try {
        if (!p.setParentWindow(handle)) console.error(`[pty-core] ConPTY did not take a parent window for ${id}`);
      } catch (error) {
        console.error(`[pty-core] setting ${id}'s parent window failed:`, error.message);
      }
    }
  }

  function write(id, data) {
    const p = ptys.get(id);
    if (!p) return;
    // An interrupt skips the line and discards what waits in it, as the tty
    // flushes its own input queue on one.
    if (data === '\x03') cancelInput(id);
    const input = inputs.get(id);
    if (!input?.steps.length) {
      p.write(data);
      return;
    }
    input.steps.push({ data, key: false, paced: false });
    if (input.timer === undefined) drainInput(id, p, input);
  }

  /** One atomic batch and a receipt after its last actual node-pty write.
   * Named keys retain their pacing role even when their bytes are also text. */
  // Tauri runs receipt-waiting commands on workers, so cancellation can arrive
  // before submission. Remember unmatched tokens within a bounded race window.
  const cancelledInputs = new Map();
  function cancelSendInput(id, inputId) {
    if (typeof id !== 'string' || typeof inputId !== 'string' || !inputId) return;
    const input = inputs.get(id);
    let found = false;
    if (input) {
      input.steps = input.steps.filter(step => {
        if (step.inputId !== inputId) return true;
        found = true;
        step.receipt?.reject(new Error('PTY input cancelled; some input may have been delivered'));
        return false;
      });
      if (found) {
        clearTimeout(input.timer);
        input.timer = undefined;
        const p = ptys.get(id);
        if (p) drainInput(id, p, input);
      }
    }
    if (!found) {
      cancelledInputs.set(JSON.stringify([id, inputId]), Date.now());
      if (cancelledInputs.size > 1024) cancelledInputs.delete(cancelledInputs.keys().next().value);
    }
  }

  function sendInput(id, events, inputId = Symbol()) {
    const cancelledKey = typeof inputId === 'string' ? JSON.stringify([id, inputId]) : undefined;
    if (cancelledKey && cancelledInputs.has(cancelledKey)) {
      const at = cancelledInputs.get(cancelledKey);
      cancelledInputs.delete(cancelledKey);
      if (Date.now() - at < 60_000) return Promise.reject(new Error('PTY input cancelled before delivery'));
    }
    if (!Array.isArray(events) || events.length === 0 || events.some(event =>
      !event || !['text', 'key'].includes(event.kind) || typeof event.data !== 'string'
      || Object.keys(event).length !== 2)) {
      return Promise.reject(new Error('invalid PTY input events'));
    }
    const p = ptys.get(id);
    if (!p) return Promise.reject(new Error('PTY is not running'));
    if (!events.some(event => event.data.length)) return Promise.reject(new Error('input cannot be empty'));
    if (events.length === 1 && events[0].kind === 'key' && events[0].data === '\x03') cancelInput(id);
    let input = inputs.get(id);
    if (!input) {
      input = { steps: [], timer: undefined, at: -Infinity, textAt: -Infinity };
      inputs.set(id, input);
    }
    return new Promise((resolve, reject) => {
      for (const event of events) {
        if (event.kind === 'key') input.steps.push({ data: event.data, key: true, paced: true, inputId });
        else for (const run of pacedTextRuns(event.data)) input.steps.push({ data: run, key: false, paced: true, inputId });
      }
      input.steps.push({ receipt: { resolve, reject }, inputId });
      if (input.timer === undefined) drainInput(id, p, input);
    });
  }

  function resize(id, cols, rows, repaint = false) {
    cancelRepaint(id);
    const p = ptys.get(id);
    if (!p) return;
    if (!repaint) {
      p.resize(cols, rows);
      return;
    }
    p.resize(cols, rows > 1 ? rows - 1 : rows + 1);
    const timer = setTimeout(() => {
      if (repaintTimers.get(id) !== timer) return;
      repaintTimers.delete(id);
      if (ptys.get(id) !== p) return;
      try {
        p.resize(cols, rows);
      } catch (error) {
        // Process death can race its onExit callback; never crash the owner.
        console.error(`[pty-core] repaint failed for ${id}:`, error.message);
      }
    }, FORCE_REPAINT_BOUNCE_MS);
    timer.unref?.();
    repaintTimers.set(id, timer);
  }

  /** Ids that can still take input. An exited PTY leaves `ptys` in its `onExit`,
   *  so this is exactly the live set the recovery capture must interrupt. */
  function liveIds() {
    return [...ptys.keys()];
  }

  /** A mark in the pane's output stream, cheap enough to take on every poll tick:
   *  `received` is maintained exactly by the data handler, so a caller watching a
   *  pane for growth pays nothing instead of a full `join()`. */
  function receivedChars(id) {
    const session = sessions.get(id);
    return session?.buffer.received ?? 0;
  }

  /** The output received after a `receivedChars` mark. This is the buffer lookup;
   *  the clamping arithmetic is the injected `sliceSince` (see `create`). Without
   *  one there is no recovery capture in this process either, so nothing to read. */
  function outputSince(id, mark) {
    const session = sessions.get(id);
    if (!session || !sliceSince) return '';
    const { chunks, chars, received } = session.buffer;
    return sliceSince(chunks, chars, received, mark);
  }

  /** The shell the current generation started, while it lives: the Burrow's
   *  synchronous liveness check, since a spawn installs a generation before it
   *  can emit and its exit removes it. */
  function shellOf(id) {
    return ptyShells.get(id);
  }

  // Output flow control (docs/specs/transport.md -> "Output flow control"):
  // the host pauses a PTY whose renderer has fallen behind, so the kernel
  // buffer fills and the program's own writes block. Keyed by the PTY object,
  // as `closingPtys` is: a spawn reusing the id starts unpaused.
  const pausedPtys = new Map(); // pty.IPty -> its exit watch
  // Exited or being stopped, so never paused again. node-pty never reads a
  // paused socket to its end: on POSIX it destroys the socket, unread tail and
  // all, 200 ms after the child exits; on Windows it reports no exit until the
  // socket closes. A stop (kill, graceful stop, displacement) needs the same
  // reading to finish its teardown, which is what an unpaused PTY does today.
  const unpausable = new WeakSet();
  // node-pty reports no exit while the socket is paused, so a paused PTY's own
  // process is watched instead; well inside POSIX's 200 ms.
  const PAUSED_EXIT_WATCH_MS = 25;

  function pause(id) {
    const p = ptys.get(id);
    if (!p || pausedPtys.has(p) || unpausable.has(p)) return;
    try {
      p.pause();
    } catch (error) {
      console.error(`[pty-core] pausing ${id} failed:`, error.message);
      return;
    }
    const watch = setInterval(() => {
      if (processAlive(p.pid)) return;
      unpausable.add(p);
      resumePty(p);
    }, PAUSED_EXIT_WATCH_MS);
    watch.unref?.();
    pausedPtys.set(p, watch);
  }

  function resume(id) {
    const p = ptys.get(id);
    if (p) resumePty(p);
  }

  function resumePty(p) {
    const watch = pausedPtys.get(p);
    if (watch === undefined) return;
    clearInterval(watch);
    pausedPtys.delete(p);
    try {
      p.resume();
    } catch (error) {
      console.error('[pty-core] resuming a PTY failed:', error.message);
    }
  }

  // ConPTY closes asynchronously. Calling the pinned addon's native kill twice
  // before onExit can crash the owner, so graceful shutdown and later cleanup
  // share a guard keyed by the PTY object (never by a reusable Session id).
  const closingPtys = new WeakSet();
  // On POSIX, node-pty's default SIGHUP: an interactive bash or zsh ignores
  // SIGTERM, and honours the hangup a closing terminal sends.
  function stopPty(p) {
    unpausable.add(p);
    resumePty(p);
    if (platform !== 'win32') {
      p.kill();
      return;
    }
    if (closingPtys.has(p)) return;
    closingPtys.add(p);
    try { p.kill(); }
    catch (error) { closingPtys.delete(p); throw error; }
  }

  function kill(id) {
    auxTerminals.delete(id);
    sessions.delete(id);
    cancelRepaint(id);
    cancelInput(id);
    const p = ptys.get(id);
    if (p) {
      stopPty(p);
      ptys.delete(id);
      ptyShells.delete(id);
    }
  }

  function killAll() {
    for (const id of repaintTimers.keys()) cancelRepaint(id);
    for (const id of inputs.keys()) cancelInput(id);
    for (const [, p] of ptys) {
      stopPty(p);
    }
    ptys.clear();
    ptyShells.clear();
    auxTerminals.clear();
    sessions.clear();
  }

  /**
   * List (and, where this host buffers, replay) live PTYs.
   *
   * `ids` omitted is every live PTY; an empty array is an empty list — the same
   * "omitted is not empty" rule `interrupt` carries, and for the same reason: a
   * caller forwarding a computed set that came out empty must get a no-op
   * rather than everything. `forWindow` is echoed on the list and on each
   * replay so the host can route both back to the window that asked
   * (docs/specs/standalone.md -> "Windows"), and `requestId` so the asking
   * collector can tell its own answer from a concurrent one's
   * (docs/specs/transport.md -> "Reconnection").
   */
  function list(ids, forWindow, requestId, marks) {
    // A window's own ids include a naturally exited buffer it still shows, so a
    // reload resumes that pane rather than losing it (and the layout around
    // it). Discovery with no ids lists only live PTYs; kill removes the buffer.
    const targets = Array.isArray(ids)
      ? ids.filter((id) => ptys.has(id) || (replay && sessions.has(id)))
      : [...ptys.keys()];
    const result = targets.map((id) => ({
      id, alive: ptys.has(id), shell: sessions.get(id)?.shell,
      ...(!ptys.has(id) ? { exitCode: sessions.get(id)?.exitCode } : {}), ...(auxTerminals.has(id) ? { aux: auxTerminals.get(id) } : {}),
    }));
    const addressed = {
      ...(forWindow ? { forWindow } : {}),
      ...(requestId === undefined || requestId === null ? {} : { requestId }),
    };
    send('list', { ptys: result, ...addressed });
    if (!replay) return;
    for (const { id } of result) {
      // A marked id replays only what came after its mark: the window that
      // asked already holds everything before it, serialized by the window
      // that handed the PTY over (docs/specs/transport.md -> "Transferring a
      // Workspace"). Without a shared `sliceSince` there is no mark arithmetic,
      // and the whole buffer is the safe answer.
      const mark = marks && typeof marks[id] === 'number' ? marks[id] : null;
      const data = mark !== null && sliceSince
        ? outputSince(id, mark)
        : sessions.get(id).buffer.replay(mark === null && ptys.has(id));
      send('replay', { id, data, ...addressed });
    }
  }

  /** Stamp each PTY's output position, **in the stream**: the `marked` line is
   *  written behind every `data` line already sent for the id and ahead of every
   *  one after it, so a reader that consumes in order holds exactly the bytes
   *  before the mark when it sees it. Unknown ids answer 0, so a caller waiting
   *  on a set never hangs on a PTY that exited meanwhile. */
  function mark(ids, requestId) {
    const addressed = requestId === undefined || requestId === null ? {} : { requestId };
    for (const id of Array.isArray(ids) ? ids : []) {
      send('marked', { id, mark: receivedChars(id), ...addressed });
    }
  }

  // pty -> { run, fg, found }: one lookup, kept for the command run (`run`,
  // its start) and the foreground process name node-pty reports (POSIX; fixed
  // on Windows), and while a found process lives. A terminal whose agent is
  // never found, such as one installed as a Node script, costs one table read
  // per run. A miss read within AGENT_SETTLE_MS of the run's start is not
  // kept: the run is stamped before the shell forks, so its agent may not have
  // exec'd yet. Lookups in flight together share one table read, and one read
  // of MSYS's, made only when the table shows a Git Bash shell no agent.
  const AGENT_SETTLE_MS = 5000;
  const agents = new WeakMap();
  let tableRead = null;
  async function agentFor(p, shell, commands, run) {
    const fg = p.process;
    const known = agents.get(p);
    if (known?.run === run && known.fg === fg && (!known.found || processAlive(known.found.pid))) return known.found;
    const read = (tableRead ??= { at: Date.now(), table: Promise.resolve(readTable()).finally(() => { tableRead = null; }) });
    const table = await read.table;
    if (!table) throw new Error('Unable to inspect terminal processes');
    let found = findAgentProcess(table, p.pid, commands);
    const msysRows = found ? undefined : await (read.msysRows ??= readMsys(shell));
    if (msysRows) found = findAgentProcess(table, p.pid, commands, msysRows);
    if (found || read.at - run >= AGENT_SETTLE_MS) agents.set(p, { run, fg, found });
    else agents.delete(p);
    return found;
  }

  const shellBasename = (value) => path.basename(value).replace(/^-/, '').replace(/\.exe$/i, '').toLowerCase();
  async function context(request, requestId) {
    const result = { requestId };
    try {
      const p = ptys.get(request.id);
      if (request.op === 'home') {
        result.home = os.homedir();
        result.hostname = os.hostname();
      } else if (request.op === 'info') {
        // Left null when inspection throws: unknown work is never idle.
        result.busy = null;
        // node-pty's `process` on Windows is the name option it was given,
        // never the foreground program, so only POSIX compares it.
        result.busy = !p ? false
          : await shellHasWork(p.pid, ptyShells.get(request.id))
            || (platform !== 'win32' && !!p.process && shellBasename(p.process) !== shellBasename(ptyShells.get(request.id)));
      } else if (request.op === 'agent') {
        const commands = Array.isArray(request.commands) ? request.commands.filter((command) => typeof command === 'string') : [];
        const found = p && commands.length > 0 ? await agentFor(p, ptyShells.get(request.id), commands, request.run) : null;
        result.agent = found && { pid: found.pid };
      } else if (request.op === 'runsIn') {
        // The process directory is physical and `path` may pass through a
        // link, so both are compared canonical. Null where none is readable.
        result.runsIn = null;
        const actual = p ? (await getCwdsForPids([p.pid])).get(p.pid) : undefined;
        if (actual && typeof request.path === 'string') {
          const [ran, named] = await Promise.all([canonicalDirectory(actual), canonicalDirectory(request.path)]);
          result.runsIn = (ran ?? actual) === (named ?? request.path);
        }
      } else if (request.op === 'promote') {
        if (request.restore) {
          if (!sessions.has(request.id) || !validAuxOwner(request.id, request.restore)) throw new Error('Invalid aux terminal owner');
          auxTerminals.set(request.id, { parentId: request.restore.parentId });
        } else auxTerminals.delete(request.id);
        onAux(request.id, auxTerminals.has(request.id));
      } else if (request.op === 'openDirectory' || request.op === 'revealFile') {
        // The resolver is the only thing that touches the path: a `stat` or
        // `realpath` here would follow a link to a share and reach its host.
        const hostPath = hostDirectory(request.path, { platform, shell: sessions.get(request.id)?.shell });
        if (hostPath === DISTRO_ONLY) throw new Error('Explorer opens only a WSL directory under /mnt');
        const file = request.op === 'revealFile' && typeof hostPath === 'string' ? hostPath : null;
        const native = platform === 'win32' ? path.win32 : path.posix;
        const directory = await canonicalDirectory(file === null ? hostPath : native.dirname(file));
        if (!directory) throw new Error('Directory is unavailable');
        // Only macOS's opener shows one file in its folder; elsewhere it would
        // open the file, so its folder is what opens.
        const nativePath = file !== null && platform === 'darwin' ? native.join(directory, native.basename(file)) : directory;
        // Absolute canonical path is one argument; no shell interprets OSC text.
        openNative(nativePath, (error) => {
          send('context', { ...result, ...(error ? { error: error.message } : {}) });
        });
        return;
      } else throw new Error('Unknown terminal context operation');
    } catch (error) { result.error = error.message; }
    send('context', result);
  }

  /** One scan answering every id; an id with no live PTY answers `empty`.
   *  `scan` gets each live PTY as `{ pid, shell, surfaceId }`. */
  async function answerForIds(ids, empty, scan) {
    const answers = {};
    const live = [];
    for (const id of Array.isArray(ids) ? ids : []) {
      answers[id] = empty;
      const p = ptys.get(id);
      if (p) live.push([id, p]);
    }
    // Hosts dispatch these without awaiting, so a failed scan answers empty
    // rather than rejecting. A PTY's DORMOUSE_SURFACE_ID is its id (`spawn`).
    const resolved = await scan(live.map(([id, p]) => ({ pid: p.pid, shell: ptyShells.get(id), surfaceId: id }))).catch(() => new Map());
    // A scan completing after exit or replacement cannot describe the new PTY.
    for (const [id, p] of live) if (ptys.get(id) === p) answers[id] = resolved.get(p.pid) ?? empty;
    return answers;
  }

  /** One answer for every id a save asks about, so N panes cost one process
   *  scan rather than N (docs/specs/transport.md -> "Persisted session types"). */
  async function getCwds(ids, requestId) {
    const cwds = await answerForIds(ids, null, roots => getCwdsForPids([...new Set(roots.map(root => root.pid))]));
    send('cwds', { cwds, requestId });
  }

  /** One answer for every id a listing or a Dev-Server Chip / Tool serving pass
   *  asks about, so N terminals cost one process scan rather than N
   *  (docs/specs/transport.md -> "Port scan deadlines"). */
  async function getOpenPortsMany(ids, requestId) {
    send('openPortsMany', { ports: await openPortsFor(ids), requestId });
  }

  /** The same scan, answered to a caller in this process. */
  function openPortsFor(ids) {
    return answerForIds(ids, [], scanPorts);
  }

  // Send ONE ^C to the given PTYs (all live ones when `ids` is omitted), so an
  // agent prints its resume invocation before the host tears the process down
  // (docs/compatible-agents.md -> "Capture"). Writes ^C into
  // the pty rather than signalling a pid: the tty line discipline delivers SIGINT
  // to the foreground process group itself, so this needs neither tcgetpgrp nor
  // the master fd node-pty does not expose, and it is the one mechanism both
  // agents honour (SIGTERM to the pty leader is ignored by an interactive shell,
  // and codex prints nothing on SIGTERM at all).
  //
  // The caller decides whether a second press is warranted, per PTY, because the
  // two agents want opposite things and a blanket second press breaks one of them:
  // codex exits on the first press and prints its hint ~255ms later, and a second
  // press landing in that window aborts the print entirely ("Shutting down...^C"
  // and nothing else). Claude needs the second press and prints nothing without
  // it. Only the host can tell them apart, because only the host sees what came
  // back (docs/compatible-agents.md -> "Capture").
  //
  // "Omitted" therefore means omitted, never "an empty list": a caller that
  // forwards a computed set that happened to come out empty must get a no-op, not
  // a broadcast. The blanket second press above is exactly what this must never
  // do by accident, and an emptiness test turns one dropped length guard in the
  // caller into a silent hint-destroying press on every pane.
  function interrupt(ids, requestId) {
    const targets = Array.isArray(ids) ? ids : [...ptys.keys()];
    for (const id of targets) {
      // Guarded per id: one already-dead pty must not abort the rest.
      try { write(id, '\x03'); } catch { /* already dead */ }
    }
    // Only an actual request is acked. The recovery capture presses in-process
    // and has nothing to correlate, so a blanket ack would put a stray
    // `interruptDone {requestId: undefined}` on the protocol channel for every
    // press it makes.
    if (requestId !== undefined) send('interruptDone', { requestId });
  }

  /** How long the acknowledgement waits, after the deadline's SIGKILL, for a
   *  killed target's exit. node-pty reports one when its master socket closes,
   *  and on Linux a child still holding the PTY's slave keeps it open until
   *  node-pty's own 200 ms fallback destroys the socket: the exit came 211 ms
   *  after the SIGKILL with such a child, and 1 to 2 ms without one (Ubuntu
   *  24.04, node-pty 1.2.0-beta.18, 2026-11-10). Must stay above that fallback. */
  const SIGKILL_EXIT_WAIT_MS = 500;

  /**
   * Stop `ids` with the platform's shutdown request and wait for their exits.
   *
   * Always an explicit set, never a blanket kill: one window of several tears
   * down alone, and killing a sibling's terminals is unrecoverable. The host
   * names the window's own PTYs (`pty_graceful_kill` in
   * standalone/src-tauri/src/lib.rs).
   */
  function gracefulKill(ids, timeout = 2000, requestId) {
    const done = () => send('gracefulKillDone', { requestId });
    const targets = (Array.isArray(ids) ? ids : []).filter((id) => ptys.has(id));
    // Nothing live to stop, but a just-exited PTY can still deliver final
    // output shortly after onExit (notably under ConPTY). Keep the same single
    // grace tick used after the live map empties before the quit flush runs.
    if (targets.length === 0) { setTimeout(done, 50); return; }
    // By object, not id: a spawn under the same id meanwhile is not this stop's.
    const stopping = targets.map((id) => [id, ptys.get(id)]);
    for (const [, p] of stopping) {
      try {
        // WindowsTerminal rejects signals (possibly in a deferred callback,
        // beyond this catch). kill() closes the ConPTY; the pinned addon can
        // terminate its shell immediately, so this is no flush guarantee.
        stopPty(p);
      } catch { /* already dead */ }
    }
    // Resolve early once every target has exited (onExit removes it) instead
    // of always sitting out the full timeout — but one grace tick after the last
    // one goes, since ConPTY can fire onExit before the final data flush and that
    // last output must reach the host first.
    const deadline = Date.now() + timeout;
    const tick = () => {
      if (!targets.some((id) => ptys.has(id))) setTimeout(done, 50);
      else if (Date.now() >= deadline) {
        // A PTY whose own process outlives the hangup (a shell trapping it) is
        // killed: the caller drops these ids next, and nothing could reach it
        // after. Only that process: a descendant ignoring the hangup lives on.
        let killed = false;
        if (platform !== 'win32') {
          for (const [id, p] of stopping) {
            if (ptys.get(id) !== p) continue;
            try { p.kill('SIGKILL'); killed = true; } catch { /* already dead */ }
          }
        }
        if (!killed) { setTimeout(done, 50); return; }
        // The killed targets' exits reach the host before the acknowledgement,
        // then the usual grace tick. One still there at the cap is acknowledged
        // anyway: the host gets the acknowledgement first, and the exit later,
        // when node-pty reports it, if the id has not been dropped by then.
        const cap = Date.now() + SIGKILL_EXIT_WAIT_MS;
        const awaitExits = () => {
          if (!stopping.some(([id, p]) => ptys.get(id) === p) || Date.now() >= cap) setTimeout(done, 50);
          else setTimeout(awaitExits, 25);
        };
        setTimeout(awaitExits, 25);
      } else setTimeout(tick, 50);
    };
    setTimeout(tick, 50);
  }

  async function getShells(requestId) {
    send('shells', { shells: await detectAvailableShells(), requestId });
  }

  return { spawn, setParentWindow, write, sendInput, cancelSendInput, resize, pause, resume, shellOf, kill, killAll, list, context,
    getAuxParentId: (id) => auxTerminals.get(id)?.parentId,
    getCwds, getOpenPortsMany, openPortsFor, interrupt, gracefulKill, getShells,
    liveIds, receivedChars, outputSince, mark };
};
