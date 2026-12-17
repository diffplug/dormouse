import { useState, type ReactNode } from "react";
import { sitePath } from "dormouse-lib/site/site-paths";
import { SITE_CODE_CLASS, SITE_LINK_CLASS } from "../site-tokens";

const BLOG_URL = "https://nedshed.dev/p/2ef23d17-a4f5-4200-8a99-425d04128220";
const DOR_TOOLS_URL = "https://github.com/diffplug/dor-tools";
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
      <SomewhereNew />
      <ToolIsSmall />
      <Gallery />
      <TryIt />
    </>
  );
}
