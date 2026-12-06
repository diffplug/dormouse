import { findNextStringControl, findStringControlEnd, type StringControlKind } from './terminal-controls';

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
    /** Where the output not yet in `parts` starts: the bytes a message or a
     *  discard drops are never between it and the scan. */
    let from = 0;
    const output = (to: number) => {
      if (to > from) parts.push(text.slice(from, to));
      return parts;
    };
    /** At a read that ends in a string control with no end yet: an ESC ending
     *  the read may begin its ST, so it is held; where the output stops. */
    const holdEsc = () => (text.endsWith('\x1b') ? ((held = '\x1b'), text.length - 1) : text.length);
    let i = 0;
    while (i < text.length) {
      if (discarding || passing) {
        const end = findStringControlEnd(text, i, passing ?? 'osc');
        if (!end) {
          const to = holdEsc();
          return discarding ? parts : output(to);
        }
        if (discarding) from = end.end;
        discarding = false;
        passing = null;
        i = end.end;
        continue;
      }
      const control = findNextStringControl(text, i);
      if (!control) return output(holdEsc());
      const { index: start, contentStart: content, kind } = control;
      if (kind === 'osc' && text.length - content < 4 && '367;'.startsWith(text.slice(content))) {
        held = text.slice(start);
        return output(start);
      }
      if (kind !== 'osc' || !text.startsWith('367', content) || !AFTER_ID.has(text[content + 3])) {
        passing = kind;
        i = content;
        continue;
      }
      output(start);
      const end = findStringControlEnd(text, content, 'osc');
      if (!end) {
        if (text.length - start <= TOOL_MESSAGE_HOLD_LIMIT) held = text.slice(start);
        else { discarding = true; holdEsc(); }
        return parts;
      }
      // A cancelled sequence, or a bare `367`, says nothing.
      if (!end.cancelled && text[content + 3] === ';') parts.push({ tool: text.slice(content + 4, end.index) });
      from = i = end.end;
    }
    return output(text.length);
  };
}
