import type { MetaArgs } from "react-router";
import SiteHeader from "../components/SiteHeader";
import { RsiHero } from "../components/rsi-demo/RsiHero";
import { RsiDemo } from "../components/rsi-demo/RsiDemo";
import { Rise, RsiSections } from "../components/rsi-demo/RsiSections";
import { siteMeta } from "../lib/site-meta";

export function meta({ location }: MetaArgs) {
  return siteMeta(location.pathname, {
    title: "Your RSI is here: Recursive Self Improve Your Tools — Dormouse",
    description: "A Dor Tool is a terminal which asks to be covered with a browser. Use it, wish it were different, and improve it from inside itself.",
  });
}

export default function Rsi() {
  return (
    <div className="bg-[var(--color-bg)] text-[var(--color-text)]">
      <SiteHeader />
      <RsiHero />

      <section className="mx-auto flex min-h-[80svh] max-w-4xl flex-col justify-center gap-10 px-6 py-24 font-display text-[clamp(1.75rem,3.5vw+0.5rem,3.25rem)] leading-tight">
        <Rise>You work with interfaces.</Rise>
        <Rise>Sometimes you wish they were different.</Rise>
        <Rise className="text-[var(--color-caramel)]">Improving them should be as easy as using them.</Rise>
      </section>

      <RsiDemo />

      <RsiSections />
    </div>
  );
}
