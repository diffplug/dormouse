import { findNextStringControl, findStringControlEnd, OSC_END_CHARS } from './terminal-controls';

/** A Tool message: the body of one OSC 367 after `367;`, for the owner's
 *  `ToolRunKeys` to judge. */
export interface ToolMessagePart { tool: string }
/** One read as a PTY's owner splits it: output, and the Tool messages between. */
export type SplitPart = string | ToolMessagePart;

/** The longest OSC 367 held across reads; past it the sequence is discarded
 *  through its end. A whole message is far shorter (`TOOL_PAYLOAD_LIMIT`). */
export const TOOL_MESSAGE_HOLD_LIMIT = 16_384;

/** An OSC's id when it is 367: its separator or an end follows. */
const TOOL_ID = new RegExp(`367(?=[;${OSC_END_CHARS}])`, 'y');
/** The rest of a read, from an OSC's id, that may yet begin 367's. */
const TOOL_ID_START = /(?:3(?:6(?:7)?)?)?$/y;

/**
 * Takes every OSC 367 out of a PTY's output where its owner first reads it,
 * before anything buffers, replays, or forwards the output
 * (`docs/specs/dor-tool.md` -> OSC 367). It ends string controls as the parser
 * does (`terminal-controls.ts`), and holds an incomplete OSC 367, or a trailing
 * ESC that may begin one, until the read that ends it. Every introducer also
 * ends any string control open before it, so another control's payload needs
 * no state of its own.
 */
export function createToolMessageSplitter(): (raw: string) => SplitPart[] {
  /** The unread tail of the last read: an ESC, or an OSC 367 or unidentified OSC still open. */
  let held = '';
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
    if (discarding) {
      const end = findStringControlEnd(text, 0, 'osc');
      if (!end) {
        holdEsc();
        return parts;
      }
      discarding = false;
      from = i = end.end;
    }
    while (i < text.length) {
      const control = findNextStringControl(text, i);
      if (!control) return output(holdEsc());
      const { index: start, contentStart: content, kind } = control;
      TOOL_ID_START.lastIndex = content;
      if (kind === 'osc' && text.length - start <= TOOL_MESSAGE_HOLD_LIMIT && TOOL_ID_START.test(text)) {
        output(start);
        held = text.slice(start);
        return parts;
      }
      TOOL_ID.lastIndex = content;
      if (kind !== 'osc' || !TOOL_ID.test(text)) {
        i = content;
        continue;
      }
      const id = TOOL_ID.lastIndex;
      output(start);
      const end = findStringControlEnd(text, id, 'osc');
      if (!end) {
        if (text.length - start <= TOOL_MESSAGE_HOLD_LIMIT) held = text.slice(start);
        else { discarding = true; holdEsc(); }
        return parts;
      }
      // A cancelled sequence, or a bare `367`, says nothing.
      if (!end.cancelled && text[id] === ';') parts.push({ tool: text.slice(id + 1, end.index) });
      from = i = end.end;
    }
    return output(text.length);
  };
}
