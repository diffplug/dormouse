import {
  STRING_CONTROL_INTRODUCER_SCAN,
  stringControlEndScan,
  stringControlKind,
  type StringControlKind,
} from './terminal-controls';

/** A Tool message: the body of one OSC 367 after `367;`, for the owner's
 *  `ToolRunKeys` to judge. */
export interface ToolMessagePart { tool: string }
/** One read as a PTY's owner splits it: output, and the Tool messages between. */
export type SplitPart = string | ToolMessagePart;

/** The longest OSC 367 held across reads; past it the sequence is discarded
 *  through its end. A whole message is far shorter (`TOOL_PAYLOAD_LIMIT`). */
export const TOOL_MESSAGE_HOLD_LIMIT = 16_384;

/** What may follow `367` for the OSC to be 367's: its separator or an end. */
const AFTER_ID = new Set([';', '\x07', '\x1b', '\x9c', '\x18', '\x1a']);

/**
 * Takes every OSC 367 out of a PTY's output where its owner first reads it,
 * before anything buffers, replays, or forwards the output
 * (`docs/specs/dor-tool.md` -> OSC 367). It follows the string-control grammar
 * the parser does (`terminal-controls.ts`), so an introducer inside another
 * string control's payload is payload, and holds an incomplete OSC 367, or a
 * trailing ESC that may begin one, until the read that ends it.
 */
export function createToolMessageSplitter(): (raw: string) => SplitPart[] {
  /** The unread tail of the last read: an ESC, or an OSC 367 or unidentified OSC still open. */
  let held = '';
  /** Inside another string control, whose payload passes through unscanned. */
  let passing: StringControlKind | null = null;
  /** Inside an OSC 367 past the hold limit, dropped through its end. */
  let discarding = false;

  return (raw) => {
    const text = held + raw;
    held = '';
    const parts: SplitPart[] = [];
    let output = '';
    let i = 0;
    /** Where the string control scanned from `from` ends: its terminator's
     *  index and the next byte's, `cancelled` when an ESC opens the next
     *  sequence; `open` when it has not ended, `esc` when the read ends on an
     *  ESC that may be its ST. */
    const endOf = (kind: StringControlKind, from: number) => {
      const scan = stringControlEndScan(kind);
      scan.lastIndex = from;
      const stop = scan.exec(text);
      if (!stop) return 'open' as const;
      const code = text.charCodeAt(stop.index);
      // CAN and SUB cancel the string, and are consumed with it.
      if (code !== 0x1b) return { at: stop.index, next: stop.index + 1, cancelled: code === 0x18 || code === 0x1a };
      if (stop.index + 1 === text.length) return 'esc' as const;
      return text[stop.index + 1] === '\\'
        ? { at: stop.index, next: stop.index + 2, cancelled: false }
        : { at: stop.index, next: stop.index, cancelled: true };
    };
    while (i < text.length) {
      if (discarding) {
        const end = endOf('osc', i);
        if (end === 'esc') held = '\x1b';
        if (typeof end === 'string') return flush(parts, output);
        discarding = false;
        i = end.next;
        continue;
      }
      if (passing) {
        const end = endOf(passing, i);
        if (end === 'open') return flush(parts, output + text.slice(i));
        if (end === 'esc') { held = '\x1b'; return flush(parts, output + text.slice(i, -1)); }
        output += text.slice(i, end.next);
        passing = null;
        i = end.next;
        continue;
      }
      STRING_CONTROL_INTRODUCER_SCAN.lastIndex = i;
      const introducer = STRING_CONTROL_INTRODUCER_SCAN.exec(text);
      if (!introducer) {
        if (text.endsWith('\x1b')) { held = '\x1b'; return flush(parts, output + text.slice(i, -1)); }
        return flush(parts, output + text.slice(i));
      }
      output += text.slice(i, introducer.index);
      const start = introducer.index;
      const content = start + introducer[0].length;
      const kind = stringControlKind(introducer[0]);
      if (kind === 'osc' && text.length - content < 4 && '367;'.startsWith(text.slice(content))) {
        held = text.slice(start);
        return flush(parts, output);
      }
      if (kind !== 'osc' || !text.startsWith('367', content) || !AFTER_ID.has(text[content + 3])) {
        output += introducer[0];
        passing = kind;
        i = content;
        continue;
      }
      const end = endOf('osc', content);
      if (typeof end === 'string') {
        if (text.length - start <= TOOL_MESSAGE_HOLD_LIMIT) held = text.slice(start);
        else { discarding = true; if (end === 'esc') held = '\x1b'; }
        return flush(parts, output);
      }
      // A cancelled sequence, or a bare `367`, says nothing.
      if (!end.cancelled && text[content + 3] === ';') {
        if (output) parts.push(output);
        output = '';
        parts.push({ tool: text.slice(content + 4, end.at) });
      }
      i = end.next;
    }
    return flush(parts, output);
  };
}

function flush(parts: SplitPart[], output: string): SplitPart[] {
  if (output) parts.push(output);
  return parts;
}
