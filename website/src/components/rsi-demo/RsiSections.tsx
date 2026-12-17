import { useRef, useState, type ReactNode } from "react";
import { sitePath } from "dormouse-lib/site/site-paths";
import { SITE_CODE_CLASS } from "../site-tokens";
import { between, clamp01, useOnScroll } from "./scroll";

const BLOG_URL = "https://nedshed.dev/p/2ef23d17-a4f5-4200-8a99-425d04128220";
const H2_CLASS = "font-display text-[clamp(1.5rem,2.5vw+0.5rem,2.25rem)] leading-tight";
const BODY_CLASS = "text-lg leading-relaxed text-[var(--color-text)]/70";

/** Many paths drawn to the one place, and then one leaving it for somewhere
 *  new, each drawn as far as the reader has scrolled it into view. */
function Converge() {
  const meet = { x: 150, y: 110 };
  const ref = useRef<SVGSVGElement>(null);
  useOnScroll(() => {
    const svg = ref.current;
    if (!svg) return;
    const t = clamp01((innerHeight - svg.getBoundingClientRect().top) / (innerHeight * 0.75));
    svg.style.setProperty("--same", String(between(t, 0, 0.6)));
    svg.style.setProperty("--new", String(between(t, 0.55, 1)));
  });
  // y falls off as e^(kt): flat out of the meeting point, then ever steeper.
  const k = 4;
  const rise = Array.from({ length: 33 }, (_, i) => {
    const t = i / 32;
    return `${meet.x + t * 130} ${meet.y - (98 * (Math.exp(k * t) - 1)) / (Math.exp(k) - 1)}`;
  }).join(" L ");
  const drawn = (by: string) => ({ strokeDasharray: 1, strokeDashoffset: `calc(1 - var(${by}, 1))` });
  return (
    <svg ref={ref} viewBox="0 0 300 220" className="w-full max-w-[300px]" aria-hidden="true">
      {[20, 50, 80, 110, 140, 170, 200].map((y) => (
        <path key={y} d={`M0 ${y} C 80 ${y}, 90 ${meet.y}, ${meet.x} ${meet.y}`} pathLength={1} style={drawn("--same")} fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.5" />
      ))}
      <path d={`M${meet.x} ${meet.y} L 210 ${meet.y}`} pathLength={1} style={drawn("--same")} fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.5" />
      <circle cx="210" cy={meet.y} r="5" fill="currentColor" fillOpacity="0.4" style={{ opacity: "var(--same, 1)" }} />
      <path d={`M${rise}`} pathLength={1} style={drawn("--new")} fill="none" stroke="var(--color-caramel)" strokeWidth="2.5" />
      <circle cx="280" cy="12" r="6" fill="var(--color-caramel)" style={{ opacity: "calc((var(--new, 1) - 0.95) * 20)" }} />
    </svg>
  );
}

/** Where to go next: Dor Tools, and the Dormouse they run in. */
function LearnMore({ className = "" }: { className?: string }) {
  const link =
    "group flex items-center justify-between gap-6 py-5 font-display text-lg transition-colors hover:text-[var(--color-caramel)]";
  const arrow = "shrink-0 text-[var(--color-caramel)] transition-transform group-hover:translate-x-1";
  return (
    <nav className={`divide-y divide-[var(--color-text)]/15 border-y border-[var(--color-text)]/15 ${className}`} aria-label="Learn more">
      <a href="https://dor.tools" className={link}>
        Learn more about Dor Tools <span className={arrow}>→</span>
      </a>
      <a href={sitePath("/")} className={link}>
        Learn more about Dormouse, the Human Attention Interface they run in <span className={arrow}>→</span>
      </a>
    </nav>
  );
}

/** Why to build your own, and where to go next. */
function SomewhereNew() {
  return (
    <section className="mx-auto max-w-6xl px-6 pb-8 pt-12 md:pt-20">
      <div className="grid items-center gap-10 md:grid-cols-[minmax(0,1fr)_auto]">
        <div className="space-y-5">
          <p className={`${BODY_CLASS} max-w-xl text-balance text-xl`}>
            Everyone is chatting with the same couple of LLMs, and that leads everyone to the same place.
          </p>
          <p className="max-w-3xl text-balance font-display text-[clamp(1.5rem,2vw+0.75rem,2.5rem)] leading-tight">
            Build your own strange tools in an environment that helps them compound, and get to{" "}
            <em className="text-[var(--color-caramel)]">somewhere new</em>.
          </p>
        </div>
        <div className="hidden text-[var(--color-text)] md:block">
          <Converge />
        </div>
      </div>
      <LearnMore className="mt-12" />
    </section>
  );
}

/** One wish, and what it became: a Tool in the dor.tools showcase, or the
 *  terminal behind a page. */
interface GalleryTool {
  name: string;
  wish: string;
  face: ReactNode;
  back: { showcase: string; shot: string } | { command: string; log: string[] };
}

const SHOWCASE = "https://dor.tools/showcase/";
const row = "h-2 rounded-sm bg-[var(--color-text)]/25";

const GALLERY: GalleryTool[] = [
  {
    name: "dor-ttt",
    wish: "I wish I could use my T3 Code's agent fleet and sidebar.",
    back: { showcase: "#dor-ttt", shot: "dor-ttt/2-thread.webp" },
    face: (
      <div className="space-y-2.5">
        {[70, 50, 85, 60].map((width, i) => (
          <div key={i} className="flex items-center gap-2">
            <span className={`size-2 shrink-0 rounded-full ${i === 1 ? "bg-[var(--color-caramel)]" : "bg-green-500/70"}`} />
            <div className={row} style={{ width: `${width}%` }} />
          </div>
        ))}
      </div>
    ),
  },
  {
    name: "priδm",
    wish: "I wish I could look at Markdown diffs inline with the WYSIWYG.",
    back: { showcase: "#pri%CE%B4m", shot: "pridm/3-markdown.webp" },
    face: (
      <div className="space-y-1.5">
        <div className="h-3 w-1/3 rounded-sm bg-[var(--color-text)]/40" />
        {[["", 80], ["del", 65], ["del", 40], ["add", 75], ["", 55]].map(([kind, width], i) => (
          <div
            key={i}
            className={`h-2 rounded-sm ${kind === "del" ? "bg-red-400/60" : kind === "add" ? "bg-green-500/60" : "bg-[var(--color-text)]/25"}`}
            style={{ width: `${width}%` }}
          />
        ))}
      </div>
    ),
  },
  {
    name: "selfie",
    wish: "I wish I could use local Storybook snapshot diffs as an agent control plane.",
    back: { showcase: "#selfie", shot: "selfie/1-review.webp" },
    face: (
      <div className="grid grid-cols-2 gap-3">
        {["golden", "current"].map((side) => (
          <div key={side} className="space-y-1.5 rounded border border-[var(--color-text)]/15 p-2">
            <div className={`h-3 rounded-sm ${side === "current" ? "bg-pink-400/70 outline-dashed outline-1 outline-offset-2 outline-pink-400" : "bg-[var(--color-text)]/30"}`} />
            {[80, 55, 70].map((width, i) => <div key={i} className={row} style={{ width: `${width}%` }} />)}
          </div>
        ))}
      </div>
    ),
  },
  {
    name: "whoknows",
    wish: "I wish I had a script editor with a model of who knows what when.",
    back: { command: "node whoknows.js heist.fountain", log: ["42 scenes, 7 characters", "GET /knows?scene=12 200", "POST /reveal scene=31 MARA 200"] },
    face: (
      <div className="grid grid-cols-6 gap-1.5">
        {Array.from({ length: 24 }, (_, i) => (
          <span key={i} className={`size-2.5 rounded-full ${i % 6 >= Math.floor(i / 6) + 2 ? "bg-[var(--color-text)]/15" : i === 9 ? "bg-[var(--color-caramel)]" : "bg-[var(--color-text)]/50"}`} />
        ))}
      </div>
    ),
  },
  {
    name: "leveledit",
    wish: "I wish my game had a better level editor.",
    back: { command: "node leveledit.js levels/", log: ["12 levels, tiles.png 16×16", "GET /level/3 200", "POST /save level-03.json 200"] },
    face: (
      <div className="grid grid-cols-8 gap-0.5">
        {Array.from({ length: 32 }, (_, i) => (
          <span key={i} className={`h-4 rounded-[2px] ${i >= 24 || i === 19 || i === 20 ? "bg-[var(--color-text)]/45" : i === 13 ? "bg-[var(--color-caramel)]" : "bg-[var(--color-text)]/10"}`} />
        ))}
      </div>
    ),
  },
];

/** A card that turns round on hover, focus, or tap, to the Tool in the
 *  showcase or to the terminal behind its page. */
function ToolCard({ tool }: { tool: GalleryTool }) {
  const [turned, setTurned] = useState(false);
  const face = "absolute inset-0 flex flex-col overflow-hidden rounded-lg [backface-visibility:hidden]";
  const header = "flex items-center gap-2 border-b border-black/30 bg-[#5c4a36] px-3 py-1.5 font-display text-xs text-[var(--color-text)]/80";
  const { back } = tool;
  return (
    <div className="group h-56 [perspective:1200px]">
      <div
        className={`relative size-full transition-transform duration-700 ease-[cubic-bezier(0.65,0,0.35,1)] [transform-style:preserve-3d] motion-reduce:transition-none group-hover:[transform:rotateY(180deg)] group-focus-within:[transform:rotateY(180deg)] ${turned ? "[transform:rotateY(180deg)]" : ""}`}
      >
        <button
          type="button"
          aria-label={`${tool.name}: ${tool.wish} Turn it round.`}
          onClick={() => setTurned(true)}
          className={`${face} border border-[var(--color-text)]/15 bg-[#2a1f12] text-left focus-visible:outline-none`}
        >
          <div className={`${header} w-full`}><span className="opacity-60">{">_"}</span>{tool.name}</div>
          <div className="w-full flex-1 p-4 text-[var(--color-text)]">{tool.face}</div>
          <p className="px-4 pb-3 text-sm leading-snug text-[var(--color-text)]/70">{tool.wish}</p>
        </button>
        {"showcase" in back ? (
          <a href={SHOWCASE + back.showcase} className={`${face} border border-[var(--color-caramel)]/60 bg-white [transform:rotateY(180deg)]`}>
            <img src={SHOWCASE + back.shot} alt={`${tool.name} in Dormouse`} loading="lazy" className="min-h-0 w-full flex-1 object-cover object-left-top" />
            <span className="bg-[#1e1810] px-3 py-2 font-display text-sm text-[var(--color-caramel)]">{tool.name} in the dor.tools showcase →</span>
          </a>
        ) : (
          <button
            type="button"
            aria-label={`${tool.name}: turn it back.`}
            onClick={() => setTurned(false)}
            className={`${face} border border-[var(--color-caramel)]/60 bg-[#1e1810] text-left [transform:rotateY(180deg)] focus-visible:outline-none`}
          >
            <div className={`${header} w-full`}>
              <span className="opacity-60">{">_"}</span>{tool.name}
              <span className="ml-auto rounded bg-[var(--color-caramel)] px-1.5 text-[10px] text-black">terminal</span>
            </div>
            <pre className="w-full flex-1 overflow-hidden whitespace-pre-wrap p-3 font-display text-xs leading-relaxed text-[var(--color-text)]/80">
              <span className="text-green-500">~/acorn$</span> {back.command}
              {back.log.map((line) => "\n" + line)}
            </pre>
          </button>
        )}
      </div>
    </div>
  );
}

function Gallery() {
  return (
    <section className="mx-auto max-w-6xl space-y-10 px-6 pb-24 pt-20">
      <div className="max-w-3xl space-y-5">
        <h2 className={H2_CLASS}>Want. Get. Use. Want. Get. Use.</h2>
        <p className={BODY_CLASS}>
          Every one of these starts as a sentence you say to an agent, and keeps improving every time you wish it were different. Turn one round to
          see what it became.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {GALLERY.map((tool) => <ToolCard key={tool.name} tool={tool} />)}
        <Innerdogfood />
      </div>
      <LearnMore />
    </section>
  );
}

/** The last card: Dormouse itself, as a Tool inside Dormouse. */
function Innerdogfood() {
  return (
    <div className="relative flex h-56 flex-col justify-between overflow-hidden rounded-lg border border-[var(--color-caramel)] p-5">
      <Droste />
      <div className="relative space-y-2">
        <p className="font-display text-sm text-[var(--color-caramel)]">innerdogfood</p>
        <p className="text-sm leading-snug text-[var(--color-text)]/80">I wish Dormouse did this.</p>
      </div>
      <p className="relative text-sm leading-snug text-[var(--color-text)]/70">
        Dormouse is developed this way: <code className={SITE_CODE_CLASS}>dor tool innerdogfood</code> runs Dormouse as a Tool inside Dormouse,
        and its right-click improves Dormouse.
      </p>
    </div>
  );
}

/** Panes inside panes, each a little smaller. */
function Droste() {
  return (
    <div className="pointer-events-none absolute -right-6 -top-6 size-40 opacity-40" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((depth) => (
        <div key={depth} className="absolute rounded border border-[var(--color-caramel)]" style={{ inset: `${depth * 14}px`, rotate: `${depth * 2}deg`, opacity: 1 - depth * 0.15 }} />
      ))}
    </div>
  );
}

function TryIt() {
  const link = "rounded-lg border border-[var(--color-text)]/20 px-5 py-4 transition-colors hover:border-[var(--color-caramel)] hover:text-[var(--color-caramel)]";
  return (
    <section className="mx-auto max-w-5xl space-y-8 px-6 pb-32 pt-24">
      <h2 className={`${H2_CLASS} text-[var(--color-caramel)]`}>Improve your tools.</h2>
      <div className="grid gap-3 font-display sm:grid-cols-2">
        <a href={sitePath("/") + "#download"} className={link}>Download Dormouse →</a>
        <a href={sitePath("/playground")} className={link}>Try the playground in your browser →</a>
        <a href={sitePath("/dor") + "#tool"} className={link}>Read <code>dor tool</code> →</a>
        <a href={BLOG_URL} className={link}>Snakefood and inner dogfood →</a>
      </div>
    </section>
  );
}

/** Everything on /rsi after its demo. */
export function RsiSections() {
  return (
    <>
      <SomewhereNew />
      <Gallery />
      <TryIt />
    </>
  );
}
