// What a dev script run as a Dor Tool tells its host: one OSC 367 message,
// under its run's key, on its terminal and never its standard output
// (docs/specs/dor-tool.md -> OSC 367). Without a key or a terminal there is
// no host to tell, and it writes nothing.
import { closeSync, openSync, writeSync } from 'node:fs';

/** @param {'serve' | 'state'} verb @param {Record<string, unknown>} payload */
export function tellDorHost(verb, payload) {
  const key = process.env.DOR_TOOL_KEY;
  if (!key) return;
  let terminal;
  try {
    terminal = openSync(process.platform === 'win32' ? 'CONOUT$' : '/dev/tty', 'w');
  } catch {
    return;
  }
  try {
    writeSync(terminal, `\u001b]367;${verb};${JSON.stringify(payload)};${key}\u001b\\`);
  } finally {
    closeSync(terminal);
  }
}
