import { builtinHandler, VIEW_ERROR_ARGV } from '@dor-tools/suite/file-viewer-format';
import { buildShellCommandForKind, hasShellInputControls, type ShellCommandKind } from './shell-quote.js';

const BASE64_ARGS = '--base64-args';

function viewerArity(verb: string): number {
  if (verb === VIEW_ERROR_ARGV) return 2;
  return builtinHandler('argv', verb) ? 1 : 0;
}

/** dor.cmd expands environment references even inside a PowerShell-quoted
 * filename. Transport only the built-in viewer's data across that batch hop. */
export function windowsViewerArgs(argv: readonly string[]): readonly string[] {
  const [program, verb, ...values] = argv;
  if (program !== 'dor' || !values.some(value => /[%!]/.test(value))
    || values.length !== viewerArity(verb) || values.some(hasShellInputControls)) return argv;
  return [program, verb, BASE64_ARGS, ...values.map(value => {
    const bytes = new TextEncoder().encode(value);
    return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
  })];
}

export function buildToolShellCommand(kind: ShellCommandKind, argv: readonly string[]): string {
  return buildShellCommandForKind(kind, kind === 'posix' ? argv : windowsViewerArgs(argv));
}

/** Decode only the extra-argument form of a recognized private entry. A file
 * literally named like the switch still takes the ordinary one-argument form. */
export function readViewerArgs(argv: string[]): string[] {
  const [verb, flag, ...values] = argv;
  if (flag !== BASE64_ARGS || !values.length || values.length !== viewerArity(verb)) return argv;
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  return [verb, ...values.map(value => {
    const decoded = decoder.decode(Uint8Array.from(atob(value), char => char.charCodeAt(0)));
    if (hasShellInputControls(decoded)) throw new Error('Invalid viewer argument');
    return decoded;
  })];
}
