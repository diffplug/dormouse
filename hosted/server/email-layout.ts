// Fills the compiled MJML shell (`email-shell.mjml`) with one email's content.
// The content is plain HTML inside the shell's text cell, which gives it its
// face, size, and color; anything it styles beyond that is inline here.
import { escapeHtml } from "pgstencil/email";
import { EMAIL_SHELL } from "./email-shell.generated";

/** A paragraph's inline style, so spacing survives clients that drop `<style>`. */
const P = "margin:0 0 16px";

/** A paragraph of `text`, escaped. */
export const paragraph = (text: string) => `<p style="${P}">${escapeHtml(text)}</p>`;

/** A one-time code, set large in monospace on its own line. */
export const code = (value: string) =>
  `<p style="${P};padding:16px 20px;background:#362712;border-radius:4px;font-family:'Ubuntu Mono',ui-monospace,Menlo,Consolas,monospace;font-size:32px;line-height:1.2;letter-spacing:6px;color:#d3af86">${escapeHtml(value)}</p>`;

/** The whole HTML document: `content` (already HTML) in the shell, with
 * `preheader` as the inbox preview line in place of the content's first words. */
export function emailHtml({ preheader, content }: { preheader: string; content: string }): string {
  // split/join rather than replace, so a `$` in either never acts as a pattern.
  return EMAIL_SHELL.split("%%PREHEADER%%").join(escapeHtml(preheader)).split("%%CONTENT%%").join(content);
}
