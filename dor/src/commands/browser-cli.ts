/**
 * One runner for every browser provider's `dor` passthrough (`dor agent-browser`,
 * `dor playwright`): identity flags, the host's binding, open-target resolution, the
 * executable, the forwarded run, and the Surface it binds — each provider a
 * `BrowserCliDescriptor` of what genuinely differs.
 */
import {
  BROWSER_PROVIDERS,
  agentBrowserSpawnEnv,
  browserBinaryIsMissing,
  isDirectory,
  parseStreamPort,
  resolveBinaryPath,
  sessionForKey,
  spawnAndCapture,
  type BrowserAutomationProvider,
} from 'dor-lib-common';
import { BROWSER_VIEWPORT_MAX_DPR, BROWSER_VIEWPORT_MAX_SIDE, isFixedBrowserViewport } from 'dor-lib-common/browser-viewports';
import type {
  BrowserExec,
  BrowserExecResult,
  BrowserIdentity,
  BrowserViewportRequest,
  ResolveBrowserResponse,
  CliOptions,
  CliResult,
  ParseResult,
} from './types.js';
import { BROWSER_UNBOUND_EXIT, callerWorkingDirectory, errorMessage, fail, focusMinimizeConflict, requireControlClient, workspaceParam, workspaceRefParser } from './shared.js';
import { inferredUrl, isSurfaceOpenTarget, resolveSurfaceOpenTarget } from './open-target.js';
import { callerWslDistro, linuxPathText, windowsPathArgs, type PathArgs } from './wsl-paths.js';

const KEY_PATTERN = /^[A-Za-z0-9_-]+$/;

/** The three identity flags dor intercepts, in the order they are reported when
 *  more than one is given. */
const IDENTITY_FLAGS = ['--key', '--session', '--surface'] as const;

/** Every flag dor takes out of the forwarded argv: the identities plus the
 *  container and the placement reference, which name a Workspace and a
 *  neighbor rather than a browser. */
const INTERCEPTED_FLAGS = [...IDENTITY_FLAGS, '--workspace', '--from'] as const;
type InterceptedFlag = (typeof INTERCEPTED_FLAGS)[number];

/** How the browser was named: a raw session known CLI-side, a managed `--key`
 *  the host namespaces under the target Workspace, or a Surface handle the host
 *  resolves — exactly one of the three, by construction. `key` rides along only
 *  when it named the session: a raw or surface-addressed session may be
 *  GUI-minted, which no key names. */
export type ResolvedSessionFlags = { rest: string[]; workspace?: string; focus?: boolean; minimize?: boolean; from?: string } & (
  | { session: string; key?: undefined; surface?: undefined }
  | { key: string; session?: undefined; surface?: undefined }
  | { surface: string; session?: undefined; key?: undefined }
);

export function extractSessionFlags(
  args: string[],
  { sessionNoun, sessionAliases = [] }: Pick<BrowserCliDescriptor, 'sessionNoun' | 'sessionAliases'>,
): ParseResult<ResolvedSessionFlags> {
  const values = new Map<InterceptedFlag, string>();
  const rest: string[] = [];
  const booleans = new Map<'--focus' | '--minimize', boolean>();

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    // The providers take their options after the command, so dor's are read
    // anywhere until a bare `--`; it and the rest forward verbatim.
    if (arg === '--') {
      rest.push(...args.slice(index));
      break;
    }
    const spells = (name: string) => arg === name || arg.startsWith(`${name}=`);
    // The booleans, `--focus` and `--minimize`: bare or `=true|false`, never a separate value.
    const boolean = (['--focus', '--minimize'] as const).find(spells);
    if (boolean) {
      const value = arg === boolean ? 'true' : arg.slice(boolean.length + 1);
      if (value !== 'true' && value !== 'false') return { ok: false, message: `${boolean} takes true or false, not '${value}'` };
      if (booleans.has(boolean)) return { ok: false, message: `${boolean} may be given only once` };
      booleans.set(boolean, value === 'true');
      continue;
    }
    const flag = INTERCEPTED_FLAGS.find(spells) ?? (sessionAliases.some(spells) ? '--session' : undefined);
    if (!flag) {
      rest.push(arg);
      continue;
    }

    let value: string | undefined;
    if (arg.includes('=')) {
      value = arg.slice(arg.indexOf('=') + 1);
    } else {
      value = args[index + 1];
      index += 1;
    }
    if (value === undefined || value === '') {
      return { ok: false, message: `${flag} requires a value` };
    }
    // As stricli refuses a repeated flag: which one wins is never a question.
    if (values.has(flag)) return { ok: false, message: `${flag} may be given only once` };
    values.set(flag, value);
  }

  // Three ways to name one browser; naming it twice is always a mistake, never
  // a precedence question.
  const given = IDENTITY_FLAGS.filter((flag) => values.has(flag));
  if (given.length > 1) {
    // "--key and --session"; "--key, --session and --surface" — reported in
    // IDENTITY_FLAGS order, not argv order, so the message is stable.
    const joined = `${given.slice(0, -1).join(', ')} and ${given[given.length - 1]}`;
    return { ok: false, message: `${joined} are mutually exclusive` };
  }

  const key = values.get('--key');
  if (key !== undefined && !KEY_PATTERN.test(key)) {
    return { ok: false, message: `--key must match ${KEY_PATTERN} (it becomes part of ${sessionNoun})` };
  }

  const focus = booleans.get('--focus');
  const minimize = booleans.get('--minimize');
  const conflict = focusMinimizeConflict({ focus, minimize });
  if (conflict) return { ok: false, message: conflict.message };

  const workspaceValue = values.get('--workspace');
  if (workspaceValue !== undefined) {
    try { workspaceRefParser(workspaceValue); }
    catch (error) { return { ok: false, message: errorMessage(error) }; }
  }
  const workspace = { ...workspaceParam(values.get('--workspace')), ...(values.has('--from') ? { from: values.get('--from')! } : {}), ...(focus === undefined ? {} : { focus }), ...(minimize ? { minimize } : {}) };

  const surface = values.get('--surface');
  if (surface !== undefined && values.has('--from')) return { ok: false, message: '--from and --surface are mutually exclusive' };
  if (surface !== undefined) return { ok: true, value: { surface, rest, ...workspace } };

  const session = values.get('--session');
  if (session !== undefined) return { ok: true, value: { session, rest, ...workspace } };

  // The key's session name belongs to the Workspace that will hold the browser,
  // so it is resolved host-side rather than built here.
  return { ok: true, value: { key: key ?? 'default', rest, ...workspace } };
}

/**
 * Rewrite a forwarded navigation argv so the provider receives a URL:
 * `surface:` handles resolve via the host port scan, a bare `:port`/`host:port`
 * sugars to http. Non-navigation commands and plain URLs pass through unchanged.
 *
 * Only the first positional target after the actual navigation command is
 * rewritten. Skip known option values; preserve the entire argv when an
 * unknown option makes command or target position ambiguous.
 */
export async function resolveOpenTargetArgs(
  rest: string[],
  options: CliOptions,
  workspace: string | undefined,
  verbs: ReadonlySet<string>,
  provider: BrowserAutomationProvider = verbs.has('navigate') ? 'agent-browser' : 'playwright',
  commandIndex = firstPositional(provider, rest),
): Promise<ParseResult<string[]>> {
  if (commandIndex == null || !verbs.has(rest[commandIndex]!)) return { ok: true, value: rest };
  const index = firstPositional(provider, rest, commandIndex + 1);
  if (index == null) return { ok: true, value: rest };
  const raw = rest[index]!;
  let url: string;
  if (isSurfaceOpenTarget(raw)) {
    // A Surface handle only resolves against a live Dormouse host; outside one
    // there is no control endpoint and the error says so.
    const client = requireControlClient(options);
    if (client instanceof Error) return { ok: false, message: client.message };
    const resolved = await resolveSurfaceOpenTarget(raw, client, workspace);
    if (resolved instanceof Error) return { ok: false, message: resolved.message };
    url = resolved;
  } else {
    const inferred = inferredUrl(raw, false);
    if (inferred === null) return { ok: true, value: rest };
    url = inferred;
  }

  const next = [...rest];
  next[index] = url;
  return { ok: true, value: next };
}

// Adapt spawnAndCapture's result to the injected executor's rejection contract.
export async function execBrowserProcess(binary: string, args: string[], cwd?: string, env?: Record<string, string>, stdin?: 'inherit'): Promise<BrowserExecResult> {
  const result = await spawnAndCapture(binary, args, { cwd, env: env ? { ...process.env, ...env } : undefined, stdin });
  if (!result.ok) {
    const error: Error & { code?: string } = new Error(result.error.message);
    error.code = result.error.code;
    throw error;
  }
  return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
}

/** What differs between the providers `runBrowserCli` drives. Their binary
 *  override, default name and allowlist come from the provider registry. */
export interface BrowserCliDescriptor {
  provider: BrowserAutomationProvider;
  /** How the `--key` charset error names the provider's sessions. */
  sessionNoun: string;
  /** The provider CLI's own spellings of `--session` (Playwright's `-s`);
   *  reported as `--session` in errors. */
  sessionAliases?: readonly string[];
  /** The verbs whose target `resolveOpenTargetArgs` rewrites. */
  navigationVerbs: ReadonlySet<string>;
  /** Native commands that never create or resurrect a Surface. */
  noBind: ReadonlySet<string>;
  /** Flags that make any command informational: nothing binds, and nothing
   *  is asked of the host. */
  informational: ReadonlySet<string>;
  /** Whether a session lives in its CLI's project scope, so every command
   *  runs in the binding's directory with its executable. Otherwise a command
   *  runs where and with what the caller has. */
  projectScoped: boolean;
  /** The guidance printed when the binary is not installed. */
  missingBinaryMessage(binary: string): string;
  /** The release below which a fresh browser's command warns: `note` follows
   *  the floor in the warning, and `upgrade` is the command that updates. */
  versionFloor?: { min: string; note: string; upgrade: string };
  /** Where a WSL caller's Linux paths are translated for the Windows CLI. */
  paths: PathArgs;
  /** A test's stand-in for the spawn. */
  exec(options: CliOptions): BrowserExec | undefined;
  /** The argv that reads the session's stream port once a command that may
   *  bind has succeeded — the browser exists then, so asking starts none
   *  (verbs that never start one belong in `noBind`) — under the
   *  caller's own environment; the port it prints is handed over with the
   *  bind. Absent when the host reports the port. */
  streamStatus?(session: string, headed?: boolean): string[];
}

const AGENT_BROWSER_VALUE_FLAGS = new Set([
  '--headers', '--profile', '--restore-save', '--restore-check-url', '--restore-check-text', '--restore-check-fn',
  '--session-name', '--state', '--namespace', '--executable-path', '--extension', '--init-script', '--enable',
  '--args', '--user-agent', '--proxy', '--proxy-bypass', '--hide-scrollbars', '--provider', '-p', '--device',
  '--screenshot-dir', '--screenshot-quality', '--screenshot-format', '--cdp', '--color-scheme', '--download-path',
  '--max-output', '--allowed-domains', '--action-policy', '--confirm-actions', '--engine', '--model', '--config',
]);
const AGENT_BROWSER_BOOLEAN_FLAGS = new Set([
  '--headed', '--ignore-https-errors', '--allow-file-access', '--json', '--annotate', '--auto-connect', '--content-boundaries',
  '--confirm-interactive', '--no-auto-dialog', '--verbose', '-v', '--quiet', '-q', '--debug', '--restore',
]);

// Each native CLI call can reconfigure the daemon. Changing these options
// between the blank page and the viewport writes can replace its browser.
// Output flags stay on the user's command: quiet/boundaries would hide the DPR.
const AGENT_BROWSER_LAUNCH_FLAGS = new Set([
  '--config', '--profile', '--executable-path', '--extension', '--args', '--proxy', '--proxy-bypass',
  '--user-agent', '--allow-file-access', '--headed', '--ignore-https-errors', '--color-scheme',
  '--download-path', '--engine', '--enable', '--init-script', '--hide-scrollbars', '--allowed-domains',
]);

const PLAYWRIGHT_OPEN_VALUE_FLAGS = new Set(['--browser', '--config', '--device', '--idle-timeout', '--profile']);
const PLAYWRIGHT_OPEN_BOOLEAN_FLAGS = new Set(['--headed', '--mobile', '--persistent', '--json', '--raw']);

// A prepared launch must have exactly one target. Guessing an unknown flag's
// arity could let destination scripts run before the viewport is ready.
function prepareNavigation(provider: BrowserAutomationProvider, args: string[], verb: number): { blank: string[]; destination: string[] } | Error {
  const playwright = provider === 'playwright';
  const values = playwright ? PLAYWRIGHT_OPEN_VALUE_FLAGS : AGENT_BROWSER_VALUE_FLAGS;
  const booleans = playwright ? PLAYWRIGHT_OPEN_BOOLEAN_FLAGS : AGENT_BROWSER_BOOLEAN_FLAGS;
  const destination: string[] = [];
  let target: number | undefined;
  let targets = 0;
  for (let i = 0; i < args.length; i++) {
    const start = i;
    const arg = args[i]!;
    const [name] = arg.split('=', 1);
    if (!arg.startsWith('-')) {
      if (i !== verb) {
        target = i;
        targets++;
      }
    } else if (values.has(name)) {
      if (!arg.includes('=')) {
        i++;
        if (i >= args.length) return new Error(`${name} requires a value`);
      }
    } else if (!booleans.has(name)) {
      return new Error(playwright ? `Cannot prepare playwright viewport with option '${arg}'`
        : `Cannot prepare viewport with unknown agent-browser option '${arg}'`);
    } else if (!playwright && (args[i + 1] === 'true' || args[i + 1] === 'false')) i++;
    // Repeating --state replaces the prepared browser.
    if (!playwright && name !== '--state') {
      destination.push(arg);
      if (i !== start) destination.push(args[i]!);
    }
  }
  if (target === undefined || targets !== 1) return new Error(`Cannot determine the ${provider} navigation URL for viewport preparation`);
  const blank = [...args];
  blank[target] = 'about:blank';
  if (playwright) destination.push('goto', args[target]!, ...args.filter((arg) => arg === '--json' || arg === '--raw'));
  return { blank, destination };
}

/** Native forms that wait on the terminal or never exit. The passthrough prints
 *  a command's output only once it exits, so through `dor` each would sit
 *  silent; they are refused instead. `blocks` sees the args after the command. */
const BLOCKING_FORMS: readonly {
  provider: BrowserAutomationProvider;
  command: string;
  form: string;
  blocks(args: string[], stdinIsTTY: boolean): boolean;
}[] = [
  // A REPL only with no message and a terminal on stdin; piped input runs once.
  // Read past options as the command itself is found, so the two never
  // disagree; an unknown option leaves the message's position unknown.
  { provider: 'agent-browser', command: 'chat', form: 'chat', blocks: (args, tty) => tty && firstPositional('agent-browser', args) === undefined },
  // An MCP stdio server: its replies are its stdout, and it serves until stdin closes.
  { provider: 'agent-browser', command: 'mcp', form: 'mcp', blocks: () => true },
  // `--port` makes the dashboard a blocking HTTP server whose URL is its output.
  { provider: 'playwright', command: 'show', form: 'show --port', blocks: (args) => args.some((arg) => arg === '--port' || arg.startsWith('--port=')) },
];

/**
 * The first positional of `args` after known options, never a flag's value:
 * `undefined` when there is none, `null` when an unknown option leaves its
 * position unknown. The target scan accepts explicit booleans for both
 * providers. Before a verb only agent-browser takes them.
 */
function firstPositional(provider: BrowserAutomationProvider, args: string[], start = 0): number | null | undefined {
  const playwright = provider === 'playwright';
  const valueFlags = playwright ? PLAYWRIGHT_OPEN_VALUE_FLAGS : AGENT_BROWSER_VALUE_FLAGS;
  const booleanFlags = playwright ? PLAYWRIGHT_OPEN_BOOLEAN_FLAGS : AGENT_BROWSER_BOOLEAN_FLAGS;
  for (let i = start; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (!arg.startsWith('-')) return i;
    const [name] = arg.split('=', 1);
    if (valueFlags.has(name)) { if (!arg.includes('=')) i += 1; continue; }
    if (!booleanFlags.has(name)) return null;
    if ((!playwright || start > 0) && (args[i + 1] === 'true' || args[i + 1] === 'false')) i += 1;
  }
  return undefined;
}

/**
 * Forward `args` to the provider's CLI against the session the identity flags
 * name, then open or reuse the Surface bound to it (docs/specs/dor-browser.md
 * → "Managed identity").
 */
export async function runBrowserCli(d: BrowserCliDescriptor, args: string[], options: CliOptions): Promise<CliResult> {
  const parsed = extractSessionFlags(args, d);
  if (!parsed.ok) return fail(parsed.message);
  const flags = parsed.value;

  // A `--` before the provider's command hides that command from dor, so no
  // pane would bind (playwright-cli accepts the `--`; agent-browser refuses it).
  const delimiter = flags.rest.indexOf('--');
  if (delimiter >= 0 && firstPositional(d.provider, flags.rest.slice(0, delimiter)) === undefined) {
    return fail(`put -- after the ${d.provider} command, before the values it protects: dor ${d.provider} fill ${d.provider === 'playwright' ? 'e1' : '@e1'} -- --focus`);
  }

  if (flags.rest[0] === 'dor-embed-size') return runEmbedSize(d.provider, flags, options);
  if (flags.rest[0] === 'dor-diagnostics') return runDiagnostics(d.provider, flags, options);

  const commandIndex = firstPositional(d.provider, flags.rest);
  const command = commandIndex == null ? undefined : flags.rest[commandIndex];
  // After the `--`, a `--help` is a value the command carries, not a request for help.
  const informational = (delimiter < 0 ? flags.rest : flags.rest.slice(0, delimiter)).some((arg) => d.informational.has(arg));
  const mayBind = command !== undefined && !d.noBind.has(command) && !informational;

  const spec = BROWSER_PROVIDERS[d.provider];
  // A matched command has an index, so the slice starts after it.
  const blocking = informational ? undefined : BLOCKING_FORMS.find((row) => row.provider === d.provider && row.command === command
    && row.blocks(flags.rest.slice(commandIndex! + 1), options.stdinIsTTY === true));
  if (blocking) return fail(`dor ${d.provider} ${blocking.form} would show nothing until it exits; run ${spec.defaultBin} ${blocking.form} directly.`);
  const env = options.env ?? {};
  // An empty override is unset, as for the host.
  const defaultBinary = env[spec.binEnv] || spec.defaultBin;
  // Resolve the binary to an absolute path once: it proves the install present
  // (below), is what we spawn, and travels to the host as `binaryPath` (a GUI
  // host may not share this terminal's PATH). undefined means "not found on
  // PATH", or a relative explicit path; an absolute one comes back verbatim,
  // which browserBinaryIsMissing re-checks on disk.
  const defaultBinaryPath = resolveBinaryPath(defaultBinary, env);
  const client = requireControlClient(options);
  const callerCwd = callerWorkingDirectory(undefined, options);

  // A managed identity belongs to the answering Workspace. Never fall back
  // to a locally minted session when that Workspace refuses a request.
  let resolved: ResolveBrowserResponse;
  if (informational || flags.session !== undefined) {
    resolved = { binding: { session: flags.session ?? (flags.key === undefined ? '' : sessionForKey(flags.key)) } };
  } else if (client instanceof Error) {
    if (flags.key === undefined) return fail(client.message);
    resolved = { binding: { session: sessionForKey(flags.key) } };
  } else {
    const proposed = mayBind ? { cwd: callerCwd, ...(defaultBinaryPath ? { binaryPath: defaultBinaryPath } : {}) } : undefined;
    try {
      resolved = await client.resolveBrowser({
        provider: d.provider,
        ...(flags.from !== undefined ? { from: flags.from } : {}),
        ...(flags.key === undefined ? { surface: flags.surface } : { key: flags.key, ...(proposed ? { proposed } : {}) }),
        ...workspaceParam(flags.workspace),
      });
    } catch (error) {
      return fail(errorMessage(error));
    }
  }
  const { binding, fresh, headed, initialViewport, launchViewport } = resolved;
  // A binding comes off saved pane params, so its directory can be gone (a
  // removed worktree). Say so, rather than let the spawn's ENOENT read as a
  // missing CLI on every later command.
  if (d.projectScoped && binding.cwd !== undefined && !isDirectory(binding.cwd)) {
    return fail(`The directory this ${spec.label} browser was first opened in no longer exists: ${binding.cwd}\nClose its Dormouse pane, or use another --key.`);
  }
  const cwd = d.projectScoped ? binding.cwd ?? callerCwd : undefined;

  // A Dormouse target (a Surface handle, a bare :port) resolves to a URL
  // before forwarding, because the provider only understands URLs. Every other
  // command's args pass through untouched.
  const resolvedRest = await resolveOpenTargetArgs(flags.rest, options, flags.workspace, d.navigationVerbs, d.provider, commandIndex);
  if (!resolvedRest.ok) return fail(resolvedRest.message);
  // From WSL the CLI is a Windows process: Linux paths cross to it, and the
  // Windows paths it reports cross back.
  const distro = callerWslDistro(env);
  const rest = distro === undefined ? resolvedRest.value : windowsPathArgs(resolvedRest.value, command, d.paths, distro);

  // A project-scoped binding's pinned executable replaces the caller's, but it
  // comes back from the host (and off a hand-editable session file), so it
  // passes the same allowlist the host spawns under or the caller's own runs
  // instead — as it also does once the pinned one is gone (an uninstall, a Node
  // version switch). A pin that is the caller's own executable changes nothing.
  let pinned = d.projectScoped && binding.binaryPath !== defaultBinaryPath && spec.isAllowedBinary(binding.binaryPath, env[spec.binEnv])
    ? binding.binaryPath
    : undefined;
  let replacedPin = '';
  if (pinned !== undefined && browserBinaryIsMissing(pinned, env, resolveBinaryPath(pinned, env))) {
    replacedPin = `Warning: this browser's ${spec.defaultBin} (${pinned}) is gone; ran ${defaultBinaryPath ?? defaultBinary} instead.\n`;
    pinned = undefined;
  }
  const binary = pinned ?? defaultBinary;
  const binaryPath = binary === defaultBinary ? defaultBinaryPath : resolveBinaryPath(binary, env);
  const missing = () => fail(d.missingBinaryMessage(binary) + (distro === undefined ? ''
    : `\n\nFrom WSL, dor runs ${spec.defaultBin} on Windows: install it there, in PowerShell, not inside ${distro}.`));

  // Detect a missing install deterministically, before spawning. A failed
  // spawn on Windows emits BOTH 'error' (ENOENT) and 'close'; if 'close' wins
  // that race the process resolves with a bogus exit code and no output.
  // Skipped when a stub exec is injected (tests), which supplies its own
  // ENOENT behavior via the catch below.
  const stub = d.exec(options);
  if (stub === undefined && browserBinaryIsMissing(binary, env, binaryPath)) return missing();
  const exec = stub ?? execBrowserProcess;
  // Spawn the resolved path, never the bare name: cross-spawn resolves a bare
  // name through `which`, which checks `process.cwd()` *before* PATH on
  // Windows, so an `agent-browser.cmd` sitting in a cloned repository would
  // win the race against the real install (docs/specs/dor-cli.md ->
  // "Spawning External Binaries"). `?? binary` is reached only by a stub.
  const spawnEnv = d.provider === 'agent-browser' ? agentBrowserSpawnEnv(env) : undefined;
  const run = (argv: string[], envOverride?: Record<string, string>, stdin?: 'inherit') =>
    exec(binaryPath ?? binary, argv, cwd, envOverride ?? spawnEnv, stdin);

  // Only launch options travel to probes. A different configuration can
  // replace the daemon's browser. Output controls stay on the user command.
  const nativeLaunchOptions: string[] = [];
  const agent = d.provider === 'agent-browser';
  const deviceFlags = agent ? ['--device', '--cdp', '--auto-connect', '--provider', '-p'] : ['--device', '--mobile', '--headed'];
  let explicitDevice = rest.some((arg) => deviceFlags.includes(arg.split('=', 1)[0]!));
  let mode = headed;
  if (agent) {
    explicitDevice ||= Boolean(env.AGENT_BROWSER_IOS_DEVICE || env.AGENT_BROWSER_CDP || env.AGENT_BROWSER_AUTO_CONNECT || env.AGENT_BROWSER_PROVIDER)
      || env.AGENT_BROWSER_HEADED === 'true'
      || rest.some((arg, i) => (arg === '--headed' && rest[i + 1] !== 'false') || arg === '--headed=true');
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i]!;
      if (arg === '--') break;
      const name = arg.split('=', 1)[0]!;
      const start = i;
      if (AGENT_BROWSER_VALUE_FLAGS.has(name) && !arg.includes('=')) i++;
      else if (AGENT_BROWSER_BOOLEAN_FLAGS.has(name) && (rest[i + 1] === 'true' || rest[i + 1] === 'false')) i++;
      if (name === '--headed') mode = undefined;
      if (AGENT_BROWSER_LAUNCH_FLAGS.has(name)) nativeLaunchOptions.push(...rest.slice(start, i + 1));
    }
  }
  const surface = (wsPort?: number) => ({
    ...(flags.from !== undefined ? { from: flags.from } : {}),
    focus: flags.focus === true,
    minimized: flags.minimize === true,
    provider: d.provider,
    key: flags.key,
    ...(flags.surface === undefined ? {} : { surface: flags.surface }),
    session: binding.session,
    cwd: cwd ?? callerCwd,
    ...(binaryPath ? { binaryPath } : {}),
    ...(wsPort === undefined ? {} : { wsPort }),
    ...(fresh && initialViewport && !explicitDevice ? { initialViewport } : {}),
    ...workspaceParam(flags.workspace),
  });
  let result: BrowserExecResult;
  let prebound = false;
  try {
    const sessionArgs = binding.session ? spec.sessionArgs(binding.session, mode) : [];
    const launching = fresh === true && d.provider === 'agent-browser' && d.navigationVerbs.has(command ?? '')
      && launchViewport !== undefined && !explicitDevice;
    let destinationArgs = rest;
    if (launching) {
      const navigation = prepareNavigation(d.provider, rest, commandIndex!);
      if (navigation instanceof Error) return fail(navigation.message);
      destinationArgs = navigation.destination;
      const blank = await run([...sessionArgs, ...navigation.blank]);
      if (blank.exitCode !== 0) return fail(`Could not prepare the agent-browser viewport before navigation: ${blank.stderr.trim() || `agent-browser exited ${blank.exitCode}`}`);
      let dpr = launchViewport.dpr;
      if (dpr === undefined) {
        // Boundaries the user turned on in agent-browser's env or config would
        // wrap the number in marker lines; the flag overrides both.
        const ratio = await run([...sessionArgs, ...nativeLaunchOptions, '--content-boundaries', 'false', 'eval', 'window.devicePixelRatio']);
        // CLI builds return plain text or up to three JSON envelopes.
        let value: unknown = ratio.stdout.trim();
        try { value = JSON.parse(ratio.stdout); } catch { /* plain text */ }
        for (let depth = 0; depth < 3 && value && typeof value === 'object'; depth++) {
          const envelope = value as Record<string, unknown>;
          value = envelope.result ?? envelope.value ?? envelope.data;
        }
        dpr = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
        if (ratio.exitCode !== 0 || !(dpr > 0 && dpr <= BROWSER_VIEWPORT_MAX_DPR)) return fail('Could not measure agent-browser DPR before navigation');
      }
      const viewport = await run([...sessionArgs, ...nativeLaunchOptions, 'set', 'viewport', String(launchViewport.width), String(launchViewport.height), String(dpr)]);
      if (viewport.exitCode !== 0) return fail(`Could not set the agent-browser viewport before navigation: ${viewport.stderr.trim() || `agent-browser exited ${viewport.exitCode}`}`);
    }
    const playwrightOpen = d.provider === 'playwright' && command === 'open' && launchViewport !== undefined && !explicitDevice;
    const launchEnv = playwrightOpen
      ? { PLAYWRIGHT_MCP_VIEWPORT_SIZE: `${launchViewport.width}x${launchViewport.height}` }
      : undefined;
    const requestedDpr = playwrightOpen && initialViewport?.mode === 'fixed' ? initialViewport.dpr : undefined;
    if (requestedDpr !== undefined) {
      if (client instanceof Error) return fail(client.message);
      const navigation = prepareNavigation(d.provider, rest, commandIndex!);
      if (navigation instanceof Error) return fail(navigation.message);
      const blank = await run([...sessionArgs, ...navigation.blank], launchEnv);
      if (blank.exitCode !== 0) return fail(`Could not prepare the playwright viewport before navigation: ${blank.stderr.trim() || `playwright exited ${blank.exitCode}`}`);
      const preparedSurface = await client.browserSurface(surface());
      prebound = true;
      const measured = await client.browserViewport({
        provider: d.provider,
        ...identityOf(flags),
        ...workspaceParam(flags.workspace),
      });
      if (!measured.actual || Math.abs(measured.actual.dpr - requestedDpr) > 0.001) {
        if (preparedSurface.status === 'created') {
          try {
            await client.killSurface({ surface: preparedSurface.surfaceId, confirmation: { mode: 'dangerously' }, ...workspaceParam(flags.workspace) });
          } catch {
            // The DPR refusal remains the useful error even if cleanup loses
            // a race with the user closing the preparatory Surface.
          }
        }
        return fail(`playwright context DPR is ${measured.actual?.dpr ?? 'unavailable'}; requested ${requestedDpr}. The destination was not opened.`);
      }
      result = await run([...sessionArgs, ...navigation.destination], undefined, 'inherit');
    } else {
      result = await run([...sessionArgs, ...destinationArgs], launchEnv, 'inherit');
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? missing() : fail(errorMessage(error));
  }
  // Once per new browser, so no later command pays for the extra spawn.
  const version = fresh === true && d.versionFloor ? await run(['--version']).catch(() => undefined) : undefined;
  const found = version?.exitCode === 0 ? /\d+\.\d+\.\d+/.exec(version.stdout)?.[0] : undefined;
  const floor = d.versionFloor;
  const outdated = found && floor && found.localeCompare(floor.min, 'en', { numeric: true }) < 0
    ? `Warning: ${spec.defaultBin} ${found} is older than ${floor.min}${floor.note}. Update it with: ${floor.upgrade}\n`
    : '';
  result.stderr = replacedPin + outdated + result.stderr;
  if (distro !== undefined && command !== undefined && d.paths.verbs.has(command)) {
    result.stdout = linuxPathText(result.stdout, distro);
    result.stderr = linuxPathText(result.stderr, distro);
  }

  // Outside a Dormouse terminal there is no control endpoint; stay a pure
  // passthrough rather than nagging about the missing surface.
  if (result.exitCode === 0 && mayBind && binding.session !== undefined && !(client instanceof Error) && !prebound) {
    try {
      const statusArgs = d.streamStatus?.(binding.session, mode);
      const wsPort = statusArgs === undefined ? undefined : parseStreamPort((await run([...statusArgs, ...nativeLaunchOptions])).stdout);
      await client.browserSurface(surface(wsPort));
    } catch (error) {
      result.exitCode = BROWSER_UNBOUND_EXIT;
      result.stderr += `Error: the ${d.provider} command succeeded, but Dormouse could not open its browser Surface: ${errorMessage(error)}. The command already ran; do not repeat it blindly.\n`;
    }
  }
  return result;
}

async function runEmbedSize(provider: BrowserAutomationProvider, flags: ResolvedSessionFlags, options: CliOptions): Promise<CliResult> {
  const { rest } = flags;
  const positional: string[] = [];
  let preset: string | undefined;
  let dpr: number | undefined;
  let json = false;
  for (let i = 1; i < rest.length; i += 1) {
    const arg = rest[i] ?? '';
    if (arg === '--json') { json = true; continue; }
    if (arg === '--preset' || arg.startsWith('--preset=')) {
      if (preset !== undefined) return fail('--preset may be given only once');
      preset = arg === '--preset' ? rest[++i] : arg.slice('--preset='.length);
      if (!preset || preset.startsWith('-')) return fail('--preset requires a name');
      continue;
    }
    if (arg === '--dpr' || arg.startsWith('--dpr=')) {
      if (dpr !== undefined) return fail('--dpr may be given only once');
      const raw = arg === '--dpr' ? rest[++i] : arg.slice('--dpr='.length);
      dpr = Number(raw);
      if (!raw || !Number.isFinite(dpr) || dpr <= 0 || dpr > 10) return fail('--dpr must be greater than 0 and at most 10');
      continue;
    }
    if (arg.startsWith('-')) return fail(`unknown dor-embed-size option '${arg}'`);
    positional.push(arg);
  }
  if (preset !== undefined && positional.length) return fail('dimensions and --preset are mutually exclusive');
  if (preset === 'pane-sync' && dpr !== undefined) return fail('--dpr cannot be used with pane-sync');
  const ratio = dpr === undefined ? {} : { dpr };
  let setting: BrowserViewportRequest['setting'];
  if (preset !== undefined) setting = { preset, ...ratio };
  else if (positional.length) {
    if (positional.length !== 2) return fail('dor-embed-size requires width and height');
    if (!positional.every((v) => /^\d+$/.test(v))) return fail('width and height must be whole CSS pixels');
    setting = { mode: 'fixed', width: Number(positional[0]), height: Number(positional[1]), ...ratio };
    if (!isFixedBrowserViewport(setting)) return fail(`width and height must be 1–${BROWSER_VIEWPORT_MAX_SIDE} CSS pixels`);
  } else if (dpr !== undefined) return fail('--dpr requires dimensions or --preset');
  const client = requireControlClient(options);
  if (client instanceof Error) return fail(client.message);
  const request = {
    provider,
    ...identityOf(flags),
    ...(flags.workspace === undefined ? {} : { workspace: flags.workspace }),
    ...(setting === undefined ? {} : { setting }),
  };
  try {
    const result = await client.browserViewport(request);
    if (json) return { exitCode: 0, stdout: `${JSON.stringify({
      surface_id: result.surfaceId, provider: result.provider,
      render_mode: result.renderMode, requested: result.requested, actual: result.actual, ready: result.ready,
    })}\n`, stderr: '' };
    const requested = result.requested.mode === 'pane-sync'
      ? 'pane-sync'
      : `fixed ${result.requested.width} × ${result.requested.height} CSS px${result.requested.dpr === undefined ? '' : ` @ ${result.requested.dpr} DPR`}`;
    const actual = result.actual
      ? `${result.actual.width} × ${result.actual.height} CSS px @ ${result.actual.dpr} DPR`
      : 'unavailable';
    return { exitCode: 0, stdout: `${result.surfaceId} ${provider} ${result.renderMode}: ${requested} (${result.ready ? 'ready' : 'not ready'}; actual ${actual})\n`, stderr: '' };
  } catch (error) {
    return fail(errorMessage(error));
  }
}

/** The one identity flag `flags` carries, as a request names it. */
function identityOf(flags: ResolvedSessionFlags): BrowserIdentity & { from?: string } {
  if (flags.key !== undefined) return { ...(flags.from !== undefined ? { from: flags.from } : {}), key: flags.key };
  return { ...(flags.from !== undefined ? { from: flags.from } : {}), ...(flags.surface !== undefined ? { surface: flags.surface } : { session: flags.session! }) };
}

/** `dor-diagnostics`: the webview's and the host's record of the browser
 *  Surface the identity flags name, as indented JSON. */
async function runDiagnostics(provider: BrowserAutomationProvider, flags: ResolvedSessionFlags, options: CliOptions): Promise<CliResult> {
  const extra = flags.rest.slice(1);
  if (extra.length) return fail(`dor-diagnostics takes no arguments (got '${extra[0]}')`);
  const client = requireControlClient(options);
  if (client instanceof Error) return fail(client.message);
  try {
    const result = await client.browserDiagnostics({
      provider,
      ...identityOf(flags),
      ...(flags.workspace === undefined ? {} : { workspace: flags.workspace }),
    });
    return { exitCode: 0, stdout: `${JSON.stringify({
      surface_id: result.surfaceId, provider: result.provider, render_mode: result.renderMode,
      session: result.session, webview: result.webview, host: result.host,
    }, null, 2)}\n`, stderr: '' };
  } catch (error) {
    return fail(errorMessage(error));
  }
}
