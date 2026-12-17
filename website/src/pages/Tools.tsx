import type { MetaArgs } from "react-router";
import { HOSTED_REFS } from "dormouse-lib/lib/hosted-links";
import { sitePath } from "dormouse-lib/site/site-paths";
import SiteFooter from "../components/SiteFooter";
import SiteHeader, { STATIC_PAGE_HEADER_STYLE } from "../components/SiteHeader";
import { RsiHero } from "../components/rsi-demo/RsiHero";
import { RsiDemo } from "../components/rsi-demo/RsiDemo";
import { RsiSections } from "../components/rsi-demo/RsiSections";
import { siteMeta } from "../lib/site-meta";

export function meta({ location }: MetaArgs) {
  return siteMeta(location.pathname, {
    title: "Your RSI is here: Recursive Self Improve Your Tools — Dormouse",
    description: "A Dor Tool is a terminal which asks to be covered with a browser. Use it, wish it were different, and improve it from inside itself.",
  });
}

export default function Tools() {
  return (
    <div className="bg-[var(--color-bg)] text-[var(--color-text)]">
      <SiteHeader activePath={sitePath("/tools")} style={STATIC_PAGE_HEADER_STYLE} />
      <RsiHero />

      <RsiDemo />

      <RsiSections />
      <SiteFooter hostedRef={HOSTED_REFS.tools} />
    </div>
  );
}
