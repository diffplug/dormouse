import { useRef, useState, type ReactNode } from "react";
import { sitePath } from "dormouse-lib/site/site-paths";
import { prefersReducedMotion } from "dormouse-lib/lib/ui-geometry";
import { SITE_CODE_CLASS, SITE_LINK_CLASS } from "../site-tokens";
import { between, easeOut, riseProgress, throughProgress, useOnScroll } from "./scroll";

const BLOG_URL = "https://nedshed.dev/p/2ef23d17-a4f5-4200-8a99-425d04128220";
const DOR_TOOLS_URL = "https://github.com/diffplug/dor-tools";
const H2_CLASS = "font-display text-[clamp(1.5rem,2.5vw+0.5rem,2.25rem)] leading-tight";
const BODY_CLASS = "text-lg leading-relaxed text-[var(--color-text)]/70";

/** Its children, fading in and rising a little as they come up the screen,
 *  and going back down as they leave it the way they came; under reduced
 *  motion they only fade. */
export function Rise({ children, className = "" }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  useOnScroll(() => {
    if (!ref.current || !innerRef.current) return;
    const t = easeOut(riseProgress(ref.current));
    innerRef.current.style.opacity = String(t);
    if (!prefersReducedMotion()) innerRef.current.style.translate = `0 ${(1 - t) * 16}px`;
  });
  return (
    <div ref={ref} className={className}>
      <div ref={innerRef} style={{ opacity: 0 }}>{children}</div>
    </div>
  );
}

const LOOP_STEPS = ["use", "want", "get"] as const;

/** use → want → get → use, with a mark that runs the ring as the reader
 *  scrolls past it. */
function LoopRing() {
  const ref = useRef<HTMLDivElement>(null);
  const [turn, setTurn] = useState(0);
  useOnScroll(() => ref.current && setTurn(between(throughProgress(ref.current), 0.2, 0.8) * LOOP_STEPS.length));
  const step = Math.round(turn) % LOOP_STEPS.length;
  const radius = 120;
  const at = (index: number) => {
    // "want" at the top, "use" before it and "get" after, clockwise.
    const angle = ((index - 1) / LOOP_STEPS.length) * 2 * Math.PI - Math.PI / 2;
    return { x: 160 + radius * Math.cos(angle), y: 160 + radius * Math.sin(angle) };
  };
  return (
    <div ref={ref} className="relative mx-auto aspect-square w-full max-w-[320px] font-display">
      <svg viewBox="0 0 320 320" className="absolute inset-0 size-full" aria-hidden="true">
        <circle cx="160" cy="160" r={radius} fill="none" stroke="currentColor" strokeOpacity="0.15" strokeWidth="2" />
        <circle
          cx="160" cy="160" r={radius} fill="none" stroke="var(--color-caramel)" strokeWidth="3" strokeLinecap="round"
          pathLength={LOOP_STEPS.length * 100} strokeDasharray={`70 ${LOOP_STEPS.length * 100 - 70}`}
          strokeDashoffset={-turn * 100 - 15}
          transform={`rotate(${-90 - 360 / LOOP_STEPS.length} 160 160)`}
        />
      </svg>
      {LOOP_STEPS.map((label, index) => {
        const { x, y } = at(index);
        const current = step === index;
        return (
          <span
            key={label}
            className={`absolute -translate-x-1/2 -translate-y-1/2 rounded bg-[var(--color-bg)] px-2 text-xl ${current ? "text-[var(--color-caramel)]" : "text-[var(--color-text)]/50"}`}
            style={{ left: `${(x / 320) * 100}%`, top: `${(y / 320) * 100}%` }}
          >
            {label}
          </span>
        );
      })}
      <span className="absolute inset-0 flex items-center justify-center text-center text-sm uppercase tracking-[0.2em] text-[var(--color-text)]/40">
        one pane
      </span>
    </div>
  );
}

function TheLoop() {
  return (
    <section className="mx-auto grid max-w-5xl items-center gap-12 px-6 py-24 md:grid-cols-[3fr_2fr]">
      <div className="space-y-5">
        <h2 className={H2_CLASS}>The loop is one pane wide</h2>
        <p className={BODY_CLASS}>
          Dogfooding is using what you make. Inner dogfooding is making it from inside the thing you are using.
        </p>
        <p className={BODY_CLASS}>
          A Dor Tool is a terminal which asks to be covered with a browser. The page you click, the process behind it, and the agent who
          can change both are all in the pane you are already looking at. So the distance from "I wish it did" to "it does" is one right-click.
        </p>
        <p className={BODY_CLASS}>
          Each turn of the loop makes the next one cheaper. That is recursive self-improvement: not of a model, of your tools.
        </p>
        <p className={BODY_CLASS}>
          More on where this came from in{" "}
          <a href={BLOG_URL} className={SITE_LINK_CLASS}>Snakefood and inner dogfood</a>.
        </p>
      </div>
      <LoopRing />
    </section>
  );
}

const DEV_YML = `tools:
  dev:
    run: npm run dev
    port: auto`;

const FOLDERVIEW_YML = `tools:
  folderview:
    run: node folderview.js
    port: announced`;

const SERVE = `import { tellHost } from "@dor-tools/scaffold/server";
import { serveSequence } from "@dor-tools/api/osc";

// Port 0: the first one free. Then say which.
server.listen(0, () => {
  const { port } = server.address();
  tellHost((key) => serveSequence({ port }, key));
});`;

function CodeCard({ label, children }: { label: string; children: string }) {
  return (
    <figure className="min-w-0 overflow-hidden rounded-lg border border-[var(--color-text)]/15 bg-[var(--color-text)]/[0.04]">
      <figcaption className="border-b border-[var(--color-text)]/10 px-4 py-2 font-display text-sm text-[var(--color-text)]/50">{label}</figcaption>
      <pre className="overflow-x-auto px-4 py-3 text-sm leading-relaxed text-[var(--color-text)]/85"><code>{children}</code></pre>
    </figure>
  );
}

function ToolIsSmall() {
  return (
    <section className="mx-auto max-w-5xl space-y-8 px-6 py-24">
      <div className="max-w-3xl space-y-5">
        <h2 className={H2_CLASS}>A Tool asks for its browser</h2>
        <p className={BODY_CLASS}>
          A Dor Tool is a terminal which asks to be covered with a browser. Declare one in <code className={SITE_CODE_CLASS}>dormouse.yml</code>,
          and <code className={SITE_CODE_CLASS}>dor tool &lt;name&gt;</code> runs it in one pane, which shows the terminal until it asks.
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-[2fr_3fr] md:items-center">
        <CodeCard label="dormouse.yml">{DEV_YML}</CodeCard>
        <p className={BODY_CLASS}>
          The dev server you already run asks by opening a port. With <code className={SITE_CODE_CLASS}>port: auto</code>, the browser covers the
          terminal at the one port its command opens. Nothing in the project changes.
        </p>
      </div>
      <p className={`${BODY_CLASS} max-w-3xl`}>
        A script of your own can ask in words. folderview listens on the first port free, then writes it in the serve sequence. With{" "}
        <code className={SITE_CODE_CLASS}>port: announced</code>, Dormouse covers the terminal only once it hears that.
      </p>
      <div className="grid gap-4 md:grid-cols-[2fr_3fr]">
        <CodeCard label="dormouse.yml">{FOLDERVIEW_YML}</CodeCard>
        <CodeCard label="folderview.js">{SERVE}</CodeCard>
      </div>
      <p className={`${BODY_CLASS} max-w-3xl`}>
        Commit <code className={SITE_CODE_CLASS}>dormouse.yml</code> and everyone who clones the repo gets the Tool, and the right-click that improves
        it. The protocol is a few escape sequences, MIT licensed in{" "}
        <a href={DOR_TOOLS_URL} className={SITE_LINK_CLASS}>dor-tools</a>; the{" "}
        <a href={sitePath("/agent-skill") + "#dor-tools"} className={SITE_LINK_CLASS}>agent skill</a> teaches it to your agent, so you can just
        ask for one.
      </p>
    </section>
  );
}

interface GalleryTool {
  name: string;
  wish: string;
  command: string;
  log: string[];
  face: ReactNode;
}

const row = "h-2 rounded-sm bg-[var(--color-text)]/25";

const GALLERY: GalleryTool[] = [
  {
    name: "testview",
    wish: "I wish failing tests were a list I could click.",
    command: "node testview.js",
    log: ["vitest run --reporter=json", "212 passed, 2 failed", "GET / 200", "POST /open streaks.test.ts:41 200"],
    face: (
      <div className="space-y-1.5">
        {[1, 1, 0, 1, 0, 1, 1].map((pass, i) => (
          <div key={i} className="flex items-center gap-2">
            <span className={`text-[10px] ${pass ? "text-green-500" : "text-red-400"}`}>{pass ? "✓" : "✗"}</span>
            <div className={row} style={{ width: `${45 + ((i * 37) % 40)}%` }} />
          </div>
        ))}
      </div>
    ),
  },
  {
    name: "logview",
    wish: "I wish I could filter these logs without grep.",
    command: "tail -f app.log | node logview.js",
    log: ["logview on http://localhost:4180/", "1,204 lines, 3 levels", "GET /lines?level=warn 200"],
    face: (
      <div className="space-y-1.5">
        <div className="mb-2 flex gap-1">
          {["info", "warn", "error"].map((level, i) => (
            <span key={level} className={`rounded px-1.5 text-[9px] ${i === 1 ? "bg-[var(--color-caramel)] text-black" : "bg-[var(--color-text)]/15"}`}>{level}</span>
          ))}
        </div>
        {[60, 85, 40, 70, 55].map((width, i) => <div key={i} className={row} style={{ width: `${width}%` }} />)}
      </div>
    ),
  },
  {
    name: "tableview",
    wish: "I wish I could just see that table.",
    command: "node tableview.js habits.db",
    log: ["opened habits.db (4 tables)", "GET /table/habits 200", "GET /table/checkins?page=2 200"],
    face: (
      <div className="grid grid-cols-3 gap-1">
        {Array.from({ length: 15 }, (_, i) => (
          <div key={i} className={`h-3 rounded-sm ${i < 3 ? "bg-[var(--color-caramel)]/60" : "bg-[var(--color-text)]/15"}`} />
        ))}
      </div>
    ),
  },
  {
    name: "branchview",
    wish: "I wish I could see every branch and worktree at once.",
    command: "node branchview.js",
    log: ["git log --all --graph", "6 branches, 4 worktrees", "POST /checkout rsi 200"],
    face: (
      <svg viewBox="0 0 120 70" className="h-[70px] w-full" aria-hidden="true">
        <path d="M10 60 L110 60 M30 60 C40 60 40 35 55 35 L95 35 M65 35 C75 35 75 12 90 12 L110 12" fill="none" stroke="currentColor" strokeOpacity="0.35" strokeWidth="2" />
        {[[10, 60], [50, 60], [90, 60], [55, 35], [80, 35], [95, 35], [90, 12], [110, 12]].map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r="4" fill={i === 7 ? "var(--color-caramel)" : "currentColor"} fillOpacity={i === 7 ? 1 : 0.6} />
        ))}
      </svg>
    ),
  },
  {
    name: "transcript",
    wish: "I wish I could see what my agent actually did.",
    command: "node transcript.js",
    log: ["watching 3 sessions", "GET /session/2 200", "POST /open src/streaks.ts 200"],
    face: (
      <div className="space-y-2">
        {[["you", 50], ["agent", 80], ["agent", 65], ["you", 35]].map(([who, width], i) => (
          <div key={i} className={`flex ${who === "you" ? "justify-end" : ""}`}>
            <div className={`h-3 rounded ${who === "you" ? "bg-[var(--color-caramel)]/60" : "bg-[var(--color-text)]/20"}`} style={{ width: `${width}%` }} />
          </div>
        ))}
      </div>
    ),
  },
];

/** A card that is an iframe in front of a terminal: hover, focus, or tap turns it round. */
function ToolCard({ tool }: { tool: GalleryTool }) {
  const [turned, setTurned] = useState(false);
  return (
    <button
      type="button"
      aria-pressed={turned}
      aria-label={`${tool.name}: ${tool.wish} Show the terminal behind it.`}
      onClick={() => setTurned((was) => !was)}
      className="group h-56 text-left [perspective:1200px] focus-visible:outline-none"
    >
      <div
        className={`relative size-full transition-transform duration-700 ease-[cubic-bezier(0.65,0,0.35,1)] [transform-style:preserve-3d] motion-reduce:transition-none group-hover:[transform:rotateY(180deg)] group-focus-visible:[transform:rotateY(180deg)] ${turned ? "[transform:rotateY(180deg)]" : ""}`}
      >
        <div className="absolute inset-0 flex flex-col overflow-hidden rounded-lg border border-[var(--color-text)]/15 bg-[#2a1f12] [backface-visibility:hidden]">
          <div className="flex items-center gap-2 border-b border-black/30 bg-[#5c4a36] px-3 py-1.5 font-display text-xs text-[var(--color-text)]/80">
            <span className="opacity-60">{">_"}</span>{tool.name}
          </div>
          <div className="flex-1 p-4 text-[var(--color-text)]">{tool.face}</div>
          <p className="px-4 pb-3 text-sm leading-snug text-[var(--color-text)]/70">{tool.wish}</p>
        </div>
        <div className="absolute inset-0 flex flex-col overflow-hidden rounded-lg border border-[var(--color-caramel)]/60 bg-[#1e1810] [backface-visibility:hidden] [transform:rotateY(180deg)]">
          <div className="flex items-center gap-2 border-b border-black/30 bg-[#5c4a36] px-3 py-1.5 font-display text-xs text-[var(--color-text)]/80">
            <span className="opacity-60">{">_"}</span>{tool.name}
            <span className="ml-auto rounded bg-[var(--color-caramel)] px-1.5 text-[10px] text-black">terminal</span>
          </div>
          <pre className="flex-1 overflow-hidden whitespace-pre-wrap p-3 font-display text-xs leading-relaxed text-[var(--color-text)]/80">
            <span className="text-green-500">~/acorn$</span> {tool.command}
            {tool.log.map((line) => "\n" + line)}
          </pre>
        </div>
      </div>
    </button>
  );
}

function Gallery() {
  return (
    <section className="mx-auto max-w-6xl space-y-10 px-6 py-24">
      <div className="max-w-3xl space-y-5">
        <h2 className={H2_CLASS}>Wish one into being</h2>
        <p className={BODY_CLASS}>
          Every one of these starts as a sentence you say to an agent, and keeps improving every time you wish it were different. Turn one round to
          see the terminal behind it.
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
      <TheLoop />
      <ToolIsSmall />
      <Gallery />
      <TryIt />
    </>
  );
}
