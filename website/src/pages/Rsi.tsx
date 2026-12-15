import type { MetaArgs } from "react-router";
import SiteHeader from "../components/SiteHeader";
import { RsiHero } from "../components/rsi-demo/RsiHero";
import { RsiDemo } from "../components/rsi-demo/RsiDemo";
import { Reveal, RsiSections } from "../components/rsi-demo/RsiSections";
import { siteMeta } from "../lib/site-meta";

export function meta({ location }: MetaArgs) {
  return siteMeta(location.pathname, {
    title: "RSI is here: Recursive Self Improve Your Tools — Dormouse",
    description: "A terminal and a browser, folded into one pane: a Dor Tool. Use it, wish it were different, and improve it from inside itself.",
  });
}

export default function Rsi() {
  return (
    <div className="bg-[var(--color-bg)] text-[var(--color-text)]">
      <SiteHeader />
      <RsiHero />

      <section className="mx-auto flex min-h-[80svh] max-w-4xl flex-col justify-center gap-10 px-6 py-24 font-display text-[clamp(1.75rem,3.5vw+0.5rem,3.25rem)] leading-tight">
        <Reveal>You work with interfaces.</Reveal>
        <Reveal delay={150}>Sometimes you wish they were different.</Reveal>
        <Reveal delay={300} className="text-[var(--color-caramel)]">Improving them should be as easy as using them.</Reveal>
      </section>

      <section id="demo" className="mx-auto max-w-7xl px-4 py-16 md:px-6">
        <RsiDemo />
      </section>

      <RsiSections />
    </div>
  );
}
