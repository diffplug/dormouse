// Fills a compiled MJML shell (`email-shell.mjml`) with one email's content.
// The content is plain HTML inside the shell's text cell, which gives it its
// face, size, and color; anything it styles beyond that is inline here, so it
// survives clients that drop `<style>`.
import { escapeHtml } from "pgstencil/email";
import { EMAIL_SHELLS } from "./email-shell.generated";

/** The homepage's display face, for anything set in the terminal's voice. */
const DISPLAY = "'Ubuntu Sans Mono',ui-monospace,Menlo,Consolas,monospace";
const MUTED = "#8c8c8c";
/** Long references and URLs wrap rather than widen a phone's column. */
const WRAP = "overflow-wrap:anywhere";

/** `text` escaped, with each web address in it a link. A trailing stop or
 * colon stays outside the link. */
function rich(text: string): string {
  return escapeHtml(text).replace(
    /https?:\/\/[^\s<]+?(?=[.,:;)]?(?:\s|$))/g,
    (url) => `<a href="${url}" style="color:#dedede;text-decoration:underline;text-underline-offset:3px">${url}</a>`,
  );
}

/** The email's opening line in the display face, as the homepage sets its headline. */
export const title = (text: string) =>
  `<h1 style="margin:0 0 24px;font-family:${DISPLAY};font-size:24px;line-height:1.3;font-weight:400;color:#dedede">${escapeHtml(text)}</h1>`;

/** A section heading in the display face. */
export const heading = (text: string) =>
  `<h2 style="margin:32px 0 12px;font-family:${DISPLAY};font-size:18px;line-height:1.3;font-weight:400;color:#dedede">${escapeHtml(text)}</h2>`;

/** A paragraph of `text`. */
export const paragraph = (text: string) => `<p style="margin:0 0 16px;${WRAP}">${rich(text)}</p>`;

/** A muted aside, such as when something expires or who is writing. */
export const aside = (text: string) => `<p style="margin:0 0 16px;color:${MUTED};font-size:15px;${WRAP}">${rich(text)}</p>`;

/** A one-time code, set as Hosted's enrollment confirm digits are. */
export const code = (value: string) =>
  `<p style="margin:4px 0 24px;font-family:${DISPLAY};font-size:40px;line-height:1.1;letter-spacing:0.15em;color:#dedede">${escapeHtml(value)}</p>`;

/** Terms and their values, each term muted in the display face above its value,
 * between hairline rules, so a long value keeps the column's full width. */
export const terms = (rows: readonly (readonly [string, string])[]) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:8px 0 24px;border-collapse:collapse">${rows
    .map(
      ([term, value]) =>
        `<tr><td style="padding:12px 0;border-top:1px solid #262626"><div style="font-family:${DISPLAY};font-size:14px;color:${MUTED}">${escapeHtml(term)}</div><div style="${WRAP}">${rich(value)}</div></td></tr>`,
    )
    .join("")}</table>`;

/** A deadline in a box of its own, its label above it in the display face. */
export const boxed = (label: string, value: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:8px 0 24px;border-collapse:separate"><tr><td style="padding:16px;border:2px solid #dedede"><div style="font-family:${DISPLAY};font-size:14px;color:${MUTED}">${escapeHtml(label)}</div><div style="font-size:18px;font-weight:700;${WRAP}">${escapeHtml(value)}</div></td></tr></table>`;

/** A bulleted list. */
export const list = (items: readonly string[]) =>
  `<ul style="margin:0 0 16px;padding-left:20px">${items.map((item) => `<li style="margin:0 0 8px;${WRAP}">${rich(item)}</li>`).join("")}</ul>`;

/** Which header an email opens with: the burrow picture for one that welcomes
 * or thanks, the wordmark for the rest. */
export type Header = keyof typeof EMAIL_SHELLS;

/** The whole HTML document: `content` (already HTML) in `header`'s shell, with
 * `preheader` as the inbox preview line in place of the content's first words. */
export function emailHtml({ header, preheader, content }: { header: Header; preheader: string; content: string }): string {
  // split/join rather than replace, so a `$` in either never acts as a pattern.
  return EMAIL_SHELLS[header].split("%%PREHEADER%%").join(escapeHtml(preheader)).split("%%CONTENT%%").join(content);
}
