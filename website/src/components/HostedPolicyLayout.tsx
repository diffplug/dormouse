import type { ReactNode } from "react";
import SiteHeader, { STATIC_PAGE_HEADER_STYLE } from "./SiteHeader";
import { BODY_TEXT_CLASS, LINK_CLASS, MUTED_TEXT_CLASS, PAGE_TITLE_CLASS } from "dormouse-lib/site/docs-tokens";
import { sitePath } from "dormouse-lib/site/site-paths";

export type PolicySection = { id: string; title: string; body: ReactNode };

export type PolicyPage = { title: string; applicability: string; sections: PolicySection[] };

/**
 * A policy's own text, without the site around it: what its live page shows
 * and its version's archive holds (`website/src/pages/policy-archive.test.tsx`).
 */
export function PolicyText({ title, applicability, sections }: PolicyPage) {
  return (
    <>
      <p className={`mb-3 font-display text-sm ${MUTED_TEXT_CLASS}`}>Dormouse Hosted</p>
      <h1 className={`mb-4 ${PAGE_TITLE_CLASS}`}>{title}</h1>
      <p className={`mb-12 ${MUTED_TEXT_CLASS}`}>Last updated <time dateTime="2026-12-02">December 2, 2026</time>. {applicability}</p>
      {sections.map(({ id, title, body }) => (
        <section key={id} aria-labelledby={id} className="mb-10">
          <h2 id={id} className="mb-3 scroll-mt-24 font-display text-2xl">{title}</h2>
          <div className={`${BODY_TEXT_CLASS} space-y-4`}>{body}</div>
        </section>
      ))}
    </>
  );
}

export default function HostedPolicyLayout({ path, ...page }: PolicyPage & { path: string }) {
  return (
    <>
      <SiteHeader activePath={path} style={STATIC_PAGE_HEADER_STYLE} />
      <div className="min-h-screen bg-[var(--color-bg)] px-4 pt-28 pb-12 text-[var(--color-text)] md:px-6 md:pt-36">
        <main className="mx-auto max-w-3xl">
          <PolicyText {...page} />
        </main>
        <footer className="mx-auto mt-12 max-w-3xl border-t border-[var(--color-text)]/20 pt-6">
          <nav aria-label="Hosted policies" className="flex flex-wrap gap-x-6 gap-y-3">
            <a className={LINK_CLASS} href={sitePath("/hosted")}>About Dormouse Hosted</a>
            <a className={LINK_CLASS} href={sitePath("/privacy")} aria-current={path === "/privacy" ? "page" : undefined}>Privacy</a>
            <a className={LINK_CLASS} href={sitePath("/terms")} aria-current={path === "/terms" ? "page" : undefined}>Terms</a>
            <a className={LINK_CLASS} href="https://hosted.dormouse.sh">Your account</a>
          </nav>
        </footer>
      </div>
    </>
  );
}
