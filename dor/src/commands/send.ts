/** Private `surface.send` command wiring and input-byte rendering. */

import { validateInputEvents, SEND_INPUT_TIMEOUT_MS, type SendInputEvent } from '../input-events.js';
import { buildCommand } from '@stricli/core';
import { commandError } from './errors.js';
import type {
  Command,
  DorCommandContext,
  WorkspaceScopedFlags,
} from './types.js';
import {
  errorMessage,
  renderJson,
  requireControlClient,
  stringParser,
  workspaceFlag,
  workspaceParam,
  writeStdout,
} from './shared.js';
import { surfaceTarget } from './chat.js';

interface SendFlags extends WorkspaceScopedFlags {
  readonly json?: boolean;
  readonly key?: string[];
  readonly sequence?: string;
  readonly stdin?: boolean;
  readonly text?: string[];
}

const SEND_USAGE = [
  '<surface> (--text value | --key name | --stdin)... [--json] [--workspace ref]',
  '<surface> --sequence json [--json] [--workspace ref]',
];

export const sendCommand: Command = {
  name: 'send',
  preParse(args) {
    const raw = args.indexOf('--raw');
    const end = args.indexOf('--');
    return raw >= 0 && (end < 0 || raw < end)
      ? { ok: false, message: '--raw was removed; --text is always literal' }
      : { ok: true, value: undefined };
  },
  helpPatches: [
    {
      // stricli's root line puts <surface> last and lists --sequence beside
      // the event flags it cannot combine with.
      scope: 'root',
      findReplace: ['  dor send [--json] [--key value]<TO-EOL>', SEND_USAGE.map(usage => `  dor send ${usage}\n`).join('')],
    },
  ],
  command: buildCommand<SendFlags, [string], DorCommandContext>({
    docs: {
      brief: 'Send text or key input to a terminal surface.',
      customUsage: SEND_USAGE,
      fullDescription: `Sends an ordered batch of text and key events to a terminal surface. Repeat --text and --key in any order. --stdin inserts standard input at its position and may occur once. --sequence is an alternative to these flags.

All text is literal: no backslash decoding, newline conversion, implicit Enter, or paste wrapping. Shell quoting and JSON parsing are the only decoding layers. --raw has been removed.

The complete batch is validated before anything is sent. Text arrives in short bursts; named keys wait for prior text to settle. Cursor keys use the terminal's active cursor-key mode. A batch stays together in the host queue. A lone ctrl-c interrupts pending input immediately; ctrl-c inside a larger batch stays ordered.

"sent" means the final write reached the live PTY, not that the program processed it. A failed or cancelled batch may have been partially delivered: do not retry automatically. Use dor await for program completion.

Supported keys: enter, escape, esc, tab, backspace, delete, up, down, left, right, ctrl-a through ctrl-z.

Sequence input is an ordered JSON array of {"text":"..."} and {"key":"..."} objects.

Option values are literal arguments, including empty strings, leading dashes, and line breaks. --text=value and --text value are equivalent.

JSON output:
  {
    "status": "sent",
    "surface_id": "...",
    "input_count": 1
  }

Examples:
  dor send surface:3 --text "echo hello"
  dor send surface:3 --text "npm test" --key enter
  dor send surface:3 --key ctrl-c
  cat script.sh | dor send surface:3 --stdin
  dor send surface:3 --sequence '[{"text":"npm test"},{"key":"enter"}]'`,
    },
    parameters: {
      flags: {
        json: { kind: 'boolean', brief: 'Print a JSON result or error object.', optional: true, withNegated: false },
        key: { kind: 'parsed', variadic: true, parse: stringParser, brief: 'Send a named key or chord.', optional: true },
        sequence: { kind: 'parsed', parse: stringParser, brief: 'Send an ordered JSON sequence of text and key events.', optional: true, placeholder: 'json' },
        stdin: { kind: 'boolean', brief: 'Read text from standard input and send it as text.', optional: true, withNegated: false },
        text: { kind: 'parsed', variadic: true, parse: stringParser, brief: 'Send literal text; repeat to add another event.', optional: true },
        workspace: workspaceFlag,
      },
      positional: {
        kind: 'tuple',
        parameters: [
          { parse: stringParser, brief: 'Target surface.', placeholder: 'surface' },
        ],
      },
    },
    async func(flags, surface) {
      // Read normalized options in argv order, independent of stricli's per-flag arrays.
      const events: SendInputEvent[] = [];
      let stdin = -1;
      let duplicateStdin = false;
      for (const arg of this.commandArgs) {
        if (arg === '--') break;
        if (arg === '--stdin' || /^--stdin=true$/i.test(arg)) {
          if (stdin >= 0) duplicateStdin = true;
          stdin = events.length;
          events.push({ text: '' });
        } else if (arg.startsWith('--text=')) events.push({ text: arg.slice(7) });
        else if (arg.startsWith('--key=')) events.push({ key: arg.slice(6) });
      }
      let batch: unknown = events;
      if (flags.sequence !== undefined) {
        if (events.length) return new Error('--sequence cannot be combined with --text, --key, or --stdin');
        try { batch = JSON.parse(flags.sequence); }
        catch (error) { return new Error(`invalid --sequence JSON: ${errorMessage(error)}`); }
      }
      if (duplicateStdin) return new Error('--stdin may be given only once');
      const inputs = validateInputEvents(batch);
      if (!inputs.ok) return new Error(inputs.message);
      if (stdin >= 0) {
        if (!this.options.readStdin) return new Error('stdin is not available');
        inputs.value[stdin] = { text: await this.options.readStdin() };
      }
      if (!inputs.value.some(event => 'key' in event || event.text.length > 0)) return new Error('input cannot be empty');

      const client = requireControlClient(this.options, SEND_INPUT_TIMEOUT_MS + 5_000);
      if (client instanceof Error) return client;

      try {
        const { status, surfaceId, inputCount } = await client.sendSurface({
          surface: await surfaceTarget(surface, this.options, client),
          events: inputs.value,
          ...workspaceParam(flags.workspace),
        });
        writeStdout(this, flags.json
          ? renderJson({ status, surface_id: surfaceId, input_count: inputCount })
          : `${status} ${surfaceId}  [${inputCount} ${inputCount === 1 ? 'input' : 'inputs'}]\n`);
      } catch (error) { return commandError(error); }
    },
  }),
};
