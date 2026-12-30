/**
 * The shared sanitizer for untrusted OSC payload text — OSC 9/99/777
 * notifications and the shell-reported command line, all arbitrary process
 * output that reaches UI (`docs/specs/alert.md` -> "Terminal reports",
 * `docs/specs/terminal-state.md` -> "Supported OSC Inputs"). The OSC 367 parsers in @dor-tools/api carry
 * their own copy of `sanitizeText`, since that package imports nothing.
 */

/** Clamp by code point, so a truncation cannot split a surrogate pair. */
export function truncateText(input: string, limit: number): string {
  if (input.length <= limit) return input;
  return Array.from(input).slice(0, limit).join('');
}

/** Unicode direction controls (embeddings, overrides, isolates, marks): removed
 *  from titles, notification bodies, and OSC 7501 text, so none can reorder how
 *  they read. Command lines and CWDs keep them. */
export const DIRECTION_CONTROLS = /\p{Bidi_Control}/gu;

/** Collapse control characters and runs of whitespace, drop direction controls,
 *  trim, then clamp. Returns null when nothing survives. */
export function sanitizeText(input: string, limit: number): string | null {
  const collapsed = input
    .replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ')
    .replace(DIRECTION_CONTROLS, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!collapsed) return null;
  return truncateText(collapsed, limit);
}

/** {@link sanitizeText} for a shell command line, which keeps its line breaks
 *  and direction controls:
 *  a whitespace run holding one (`\r\n` and `\r` included) collapses to `\n`,
 *  since an unquoted newline separates commands the way `;` does. */
export function sanitizeCommandLine(input: string, limit: number): string | null {
  const collapsed = input
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]+/g, ' ')
    .replace(/\s+/g, (run) => (run.includes('\n') ? '\n' : ' '))
    .trim();
  if (!collapsed) return null;
  return truncateText(collapsed, limit);
}

/** The cap on a shell-reported command line (`OSC 633 ; E`, `OSC 133 ; C`), in
 *  code points. Bounded and sanitized like every other value that comes off the
 *  wire and is then *retained*: it is re-tokenized on every header derivation
 *  and is the key `dor ensure --restart` matches on, and its decoding actively
 *  re-introduces control characters that the emit-side escaping had removed
 *  (`docs/specs/terminal-state.md` → Shell-integration injection). */
export const COMMAND_LINE_LIMIT = 2048;

/** Whether a shell-reported command line is the command `typed`. The report
 *  passed through {@link sanitizeCommandLine}, which rewrites whitespace runs
 *  (a path's double space or U+202F) and clamps, so `typed` is compared after
 *  the same pass; a run seeded from `typed` itself matches verbatim. */
export function isReportedCommandLine(reported: string | null | undefined, typed: unknown): boolean {
  if (reported == null || typeof typed !== 'string') return false;
  return reported === typed || reported === sanitizeCommandLine(typed, COMMAND_LINE_LIMIT);
}

/** Untrusted clipboard text (an `OSC 52` write): line endings normalized to
 *  `\n`, every other control but tab removed, nothing else touched — never
 *  truncated, since a cut-off copy reads as complete; its caller bounds it.
 *  Null when nothing survives. */
export function sanitizeClipboardText(input: string): string | null {
  return input.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '') || null;
}
