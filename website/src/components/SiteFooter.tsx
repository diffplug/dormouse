import { sitePath } from "dormouse-lib/site/site-paths";
import { withHostedRef, type HostedRef } from "dormouse-lib/lib/hosted-links";
import elevenLabsGrantsUrl from "../assets/elevenlabs-grants.png";

const FOOTER_LINK_CLASS = "underline hover:text-[var(--color-text)]";
/** The product's account on X, where releases are announced. */
export const DORMOUSE_X_URL = "https://x.com/dormouse_sh";
/** The author's Substack, where the project's essays are published. */
export const NEDSHED_URL = "https://nedshed.dev";

/** The site's footer, its Hosted link carrying the page's own `ref`. */
export default function SiteFooter({ hostedRef }: { hostedRef: HostedRef }) {
  return (
    <footer className="border-t border-[var(--color-text)]/20 py-10">
      <div className="mx-auto max-w-5xl px-4 md:px-6 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-base text-center text-[var(--color-text)]/50">
        <a href={sitePath("/tools")} className={FOOTER_LINK_CLASS}>Improve your tools</a>
        <a href={sitePath("/dor")} className={FOOTER_LINK_CLASS}>CLI reference</a>
        <a href={sitePath("/agent-skill")} className={FOOTER_LINK_CLASS}>Agent skill</a>
        <a href={sitePath("/self-host")} className={FOOTER_LINK_CLASS}>How to self-host</a>
        <a href={withHostedRef(sitePath("/hosted"), hostedRef)} className={FOOTER_LINK_CLASS}>Dormouse Hosted</a>
        <a href={sitePath("/security")} className={FOOTER_LINK_CLASS}>Security</a>
        <a href={sitePath("/privacy")} className={FOOTER_LINK_CLASS}>Hosted privacy</a>
        <a href={sitePath("/terms")} className={FOOTER_LINK_CLASS}>Hosted terms</a>
        <a href={sitePath("/supply-chain")} className={FOOTER_LINK_CLASS}>Supply Chain</a>
        <a href="https://github.com/diffplug/dormouse/issues" className={FOOTER_LINK_CLASS}>Report an issue</a>
        <a href={DORMOUSE_X_URL} className={FOOTER_LINK_CLASS}>@dormouse_sh on X</a>
        <p>
          Built by{" "}
          <a href={NEDSHED_URL} className={FOOTER_LINK_CLASS}>nedshed.dev</a>{" "}
          <span className="whitespace-nowrap">
            (the labs division of{" "}
            <a href="https://diffplug.com" className={FOOTER_LINK_CLASS}>DiffPlug LLC</a>)
          </span>
        </p>
        {/* The ElevenLabs Grants program requires this logo at the bottom of the site. A mask so it takes the theme's text color. */}
        <a
          href="https://elevenlabs.io/startup-grants"
          aria-label="ElevenLabs Grants"
          className="block h-3 w-[137px] bg-[var(--color-text)]/50 hover:bg-[var(--color-text)]"
          style={{
            maskImage: `url("${elevenLabsGrantsUrl}")`,
            maskSize: "contain",
            maskRepeat: "no-repeat",
          }}
        />
      </div>
    </footer>
  );
}
