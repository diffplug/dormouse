import type { CSSProperties } from "react";
import { ACTION_CLASS, CARD_BASE_CLASS } from "dormouse-lib/site/docs-tokens";
import { Peek, PEEK_HOST_CLASS } from "dormouse-lib/site/PlanCards";
import { DORMOUSE_X_URL } from "./SiteFooter";

/** The dev log post to start from; the footer links the log itself. */
const DEV_LOG_POST_URL = "https://nedshed.dev/p/dormouse-snakefood-and-inner-dogfood";

/** The download section's accent: the Homepage's "Get Dormouse" wears it, and
 *  so does this card wherever it is. */
export const DOWNLOAD_ACCENT_STYLE = {
  "--download-accent": "oklch(72% 0.15 72)",
  "--download-accent-strong": "oklch(77% 0.16 72)",
  "--download-border": "color-mix(in oklch, var(--download-accent) 58%, transparent)",
  "--download-primary": "color-mix(in oklch, var(--download-accent) 72%, var(--color-bg))",
  "--download-primary-hover": "color-mix(in oklch, var(--download-accent-strong) 82%, var(--color-bg))",
  "--download-panel": "color-mix(in oklch, var(--color-surface) 82%, var(--color-bg))",
  "--download-panel-hover": "color-mix(in oklch, var(--download-accent) 12%, var(--download-panel))",
} as CSSProperties;

/**
 * The button tokens `siteButton` reads, pinned to the download section's
 * accent. `body` carries the picked terminal theme's `--vscode-*` for the live
 * demos, so left alone `--docs-accent` would follow that theme's link colour
 * on a page whose own colours a reader cannot retheme.
 */
const FOLLOW_CARD_ACCENT = {
  "--docs-accent": "var(--download-accent)",
  "--docs-button-text": "var(--download-accent)",
} as CSSProperties;

/** The card's lead button: the solid fill of the section's own lead, "Try it in the Playground". */
const FOLLOW_BUTTON_SOLID =
  "flex min-h-12 w-full items-center justify-center rounded-md border px-4 py-3 text-center font-display text-base transition-[background-color,border-color] "
  + "border-[var(--download-accent)] bg-[var(--download-primary)] text-[var(--color-text)] "
  + "hover:border-[var(--download-accent-strong)] hover:bg-[var(--download-primary-hover)]";

/**
 * Where to follow the project, closing the homepage's "Get Dormouse" and the
 * bottom of /tools. It wears
 * the Hosted page's founding card (`founding-glow` in lib/src/site/site.css,
 * the one filled button the dormice dance for), so it reads as
 * an action and not as a footnote.
 */
export function FollowCard({ className = "" }: { className?: string }) {
  return (
    <div
      className={`${className} flex flex-wrap items-center gap-x-4 gap-y-5 ${CARD_BASE_CLASS} founding-glow`}
      style={{ ...DOWNLOAD_ACCENT_STYLE, ...FOLLOW_CARD_ACCENT }}
    >
      <h3 className="grow font-display text-2xl leading-none text-[var(--color-text)]">Follow along</h3>
      <div className="flex min-w-0 flex-auto flex-wrap gap-3">
        <a href={DORMOUSE_X_URL} target="_blank" rel="noopener" className={`${PEEK_HOST_CLASS} flex-[1_1_max-content]`}>
          <Peek peek="dance" button={FOLLOW_BUTTON_SOLID}>
            <span>
              protips on <svg viewBox="0 0 24 24" aria-hidden="true" className="inline-block size-[1em] align-[-0.1em] fill-current">
                <path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.64 7.584H.47l8.6-9.835L0 1.154h7.594l5.243 6.932zM17.61 20.644h2.039L6.487 3.24H4.299z" />
              </svg><span className="sr-only">X</span> @dormouse_sh
            </span>
          </Peek>
        </a>
        <a href={DEV_LOG_POST_URL} target="_blank" rel="noopener" className={`${PEEK_HOST_CLASS} flex-[1_1_max-content]`}>
          <Peek peek="right" button={ACTION_CLASS}>
            <span>
              dev log on <svg viewBox="0 0 24 24" aria-hidden="true" className="inline-block size-[1em] align-[-0.1em]" fill="#ff6719">
                <path d="M22.54 8.242H1.46V5.406h21.08zM1.46 10.812V24L12 18.11 22.54 24V10.812zM22.54 0H1.46v2.836h21.08z" />
              </svg><span className="sr-only">Substack</span> nedshed.dev
            </span>
          </Peek>
        </a>
      </div>
    </div>
  );
}
