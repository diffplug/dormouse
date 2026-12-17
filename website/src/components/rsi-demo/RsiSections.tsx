import { useState, type ReactNode } from "react";
import { sitePath } from "dormouse-lib/site/site-paths";
import { SITE_CODE_CLASS } from "../site-tokens";

const BLOG_URL = "https://nedshed.dev/p/2ef23d17-a4f5-4200-8a99-425d04128220";
const H2_CLASS = "font-display text-[clamp(1.5rem,2.5vw+0.5rem,2.25rem)] leading-tight";
const BODY_CLASS = "text-lg leading-relaxed text-[var(--color-text)]/70";

/** Why to build your own, and where to go next. */
function SomewhereNew() {
  const link = "rounded-lg border border-[var(--color-text)]/20 px-5 py-4 font-display transition-colors hover:border-[var(--color-caramel)] hover:text-[var(--color-caramel)]";
  return (
    <section className="mx-auto max-w-5xl space-y-8 px-6 py-24">
      <p className="max-w-3xl text-balance font-display text-[clamp(1.25rem,1.5vw+0.75rem,1.75rem)] leading-snug">
        Everyone is chatting with the same couple of LLMs, and that leads everyone to the same place. Build your own strange tools in an
        environment that helps them compound, and get to somewhere new.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <a href="https://dor.tools" className={link}>Learn more about Dor Tools →</a>
        <a href={sitePath("/")} className={link}>Learn more about Dormouse, the Human Attention Interface they run in →</a>
      </div>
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
    <section className="mx-auto max-w-6xl space-y-10 px-6 py-24">
      <div className="max-w-3xl space-y-5">
        <h2 className={H2_CLASS}>Wish one into being</h2>
        <p className={BODY_CLASS}>
          Every one of these starts as a sentence you say to an agent, and keeps improving every time you wish it were different. Turn one round to
          see what it became.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {GALLERY.map((tool) => <ToolCard key={tool.name} tool={tool} />)}
        <Innerdogfood />
      </div>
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
