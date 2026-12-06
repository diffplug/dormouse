import { resolveBinaryPath, runInTerminal } from 'dor-lib-common';
import { runCli as runCliOn } from './cli-core.js';
import type { CliHost, CliOptions, CliResult } from './commands/types.js';
import { NODE_HOST } from './node-host.js';

/** `dor` on this machine: `cli-core.ts` over the Node host, which a test may replace. */
export async function runCli(rawArgv: string[], options: Omit<CliOptions, 'host'> & { host?: CliHost } = {}): Promise<CliResult> {
  // Private host helper: stdout stays on a host-owned pipe, never a terminal
  // or control-socket response. The marker separates shell startup chatter.
  if (rawArgv[0] === '__launch-env' && rawArgv.length === 2 && /^[a-f0-9]{32}$/.test(rawArgv[1])) {
    const env = { ...(options.env ?? process.env) };
    delete env.ELECTRON_RUN_AS_NODE;
    // A JSON copy loses process.env's case-insensitive Windows lookup.
    if (process.platform === 'win32') {
      for (const key of Object.keys(env)) {
        const canonical = key.toUpperCase();
        if ((canonical === 'PATH' || canonical === 'PATHEXT') && key !== canonical) {
          env[canonical] = env[key];
          delete env[key];
        }
      }
    }
    return { stdout: `\n${rawArgv[1]}:${Buffer.from(JSON.stringify(env)).toString('base64')}\n`, stderr: '', exitCode: 0 };
  }

  const host = options.host ?? NODE_HOST;
  // The line a host types to run a Tool, where no launcher can become the
  // command (Windows; `dor/bin/dor` runs it itself elsewhere). PowerShell may
  // drop the `--`.
  if (rawArgv[0] === '__run-tool' && rawArgv.length >= 3) {
    const command = rawArgv.slice(rawArgv[2] === '--' ? 3 : 2);
    if (command.length > 0) return runTool(rawArgv[1], command, { ...options, host });
  }
  return runCliOn(rawArgv, { ...options, host });
}

/**
 * `dor __run-tool <launch> [--] <command>…` (docs/specs/dor-cli.md -> Tool
 * runs): redeems the launch for the run's key and runs the command in this
 * terminal with the key in its environment alone, answering its exit code.
 * Ctrl+C reaches the command as it reaches every process on the console; this
 * one waits it out. An unknown or spent launch runs the command keyless.
 */
async function runTool(launch: string, [program, ...args]: string[], options: CliOptions): Promise<CliResult> {
  const redeemed = await runCliOn(['__tool-key', launch], options);
  process.stderr.write(redeemed.stderr);
  const env = { ...(options.env ?? process.env) };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.DOR_TOOL_KEY;
  if (redeemed.exitCode === 0) env.DOR_TOOL_KEY = redeemed.stdout;
  // Searched on PATH alone, as the shell that typed the line searches it.
  const binary = resolveBinaryPath(program, env);
  if (!binary) return { stdout: '', stderr: `dor: ${program}: command not found\n`, exitCode: 127 };
  const ignore = () => {};
  const consoleSignals = ['SIGINT', 'SIGBREAK'] as const;
  for (const signal of consoleSignals) process.on(signal, ignore);
  try {
    return { stdout: '', stderr: '', exitCode: await runInTerminal(binary, args, env) };
  } finally {
    for (const signal of consoleSignals) process.off(signal, ignore);
  }
}
