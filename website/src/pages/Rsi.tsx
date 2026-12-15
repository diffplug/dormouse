import { useEffect, useRef, useState, type ReactNode } from "react";
import type { MetaArgs } from "react-router";
import SiteHeader from "../components/SiteHeader";
import { RsiHero } from "../components/rsi-demo/RsiHero";
import { RsiDemo } from "../components/rsi-demo/RsiDemo";
import { siteMeta } from "../lib/site-meta";

export function meta({ location }: MetaArgs) {
  return siteMeta(location.pathname, {
    title: "RSI is here: Recursive Self Improve Your Tools — Dormouse",
    description: "A terminal and a browser, folded into one pane: a Dor Tool. Use it, wish it were different, and improve it from inside itself.",
  });
}

/** Fades its children in, rising a little, the first time they scroll into view. */
function Reveal({ children, className = "", delay = 0 }: { children: ReactNode; className?: string; delay?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      setSeen(true);
      observer.disconnect();
    }, { threshold: 0.4 });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className={`transition-[opacity,translate] duration-[900ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${seen ? "" : "translate-y-4 opacity-0"} ${className}`}
      style={{ transitionDelay: `${delay}ms` }}
    >
      {children}
    </div>
  );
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
    </div>
  );
}
