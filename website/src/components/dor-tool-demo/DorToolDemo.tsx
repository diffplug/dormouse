import { lazy, memo, Suspense, useEffect, useRef, useState, type CSSProperties } from "react";
import { loadVsCodeDemoWall } from "../vscode-demo/VsCodeDemoWindow";
import type { ToolSceneName } from "../vscode-demo/scenes";

const DemoWall = lazy(loadVsCodeDemoWall);

/** The page the Tool serves, shown until its Wall paints over it. */
const COMIC_URL = "/demo-tool/dor-tools.webp";
/** The comic's height over its width. */
const COMIC_ASPECT = 1402 / 1122;

/** One face's layout size; the demo scales down whole to fit its column. */
const CARD_WIDTH = 520;
/** A Wall's Pane header and gutters around the page. */
const CARD_CHROME = 34;
const CARD_HEIGHT = Math.round(CARD_WIDTH * COMIC_ASPECT) + CARD_CHROME;
/** The Wall's Baseboard (`h-7`), drawn below the card's clip: a Tool pane
 *  alone has none. */
const BASEBOARD_HEIGHT = 28;
/** How far the faces travel apart, as fractions of the demo. */
const SPREAD_X = 0.2;
const SPREAD_Y = 0.24;
const DEMO_WIDTH = Math.round(CARD_WIDTH / (1 - SPREAD_X));
const DEMO_HEIGHT = Math.round(CARD_HEIGHT / (1 - SPREAD_Y));

/** Stacked, then the page slides down and right off the terminal running its
 *  dev server, baring the terminal's output, holds, and settles back. Reduced
 *  motion holds it apart. */
const PAGE_APART = "translate(var(--dx), var(--dy)) rotate(1.5deg)";
const TERMINAL_APART = "translate(calc(-1 * var(--dx)), calc(-1 * var(--dy))) rotate(-2deg)";
const UNSTACK_CSS = `
@keyframes dor-tool-page {
  0%, 30%, 92%, 100% { transform: none; }
  42%, 80% { transform: ${PAGE_APART}; }
}
@keyframes dor-tool-terminal {
  0%, 30%, 92%, 100% { transform: none; }
  42%, 80% { transform: ${TERMINAL_APART}; }
}
.dor-tool-face { transition: none; animation: 10s cubic-bezier(0.65, 0, 0.35, 1) infinite both paused; }
.dor-tool-demo[data-playing] .dor-tool-face { animation-play-state: running; }
.dor-tool-face[data-face="toolPage"] { animation-name: dor-tool-page; }
.dor-tool-face[data-face="toolTerminal"] { animation-name: dor-tool-terminal; }
@media (prefers-reduced-motion: reduce) {
  .dor-tool-face { animation: none; }
  .dor-tool-face[data-face="toolPage"] { transform: ${PAGE_APART}; }
  .dor-tool-face[data-face="toolTerminal"] { transform: ${TERMINAL_APART}; }
}
`;

/**
 * The homepage's Dor Tool: one Tool's two faces, each a real Wall on the fake
 * PTY (`../vscode-demo/scenes.ts`), stacked as the app shows them, the serving
 * page in front. On a loop while on screen, the page lifts off the terminal
 * running behind it. Mounts its Walls once it is a screen away.
 */
export function DorToolDemo({ className = "" }: { className?: string }) {
  const slotRef = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [available, setAvailable] = useState<number | null>(null);

  useEffect(() => {
    const slot = slotRef.current;
    if (!slot) return;
    const nearby = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setNear(true);
    }, { rootMargin: "100% 0px" });
    const visible = new IntersectionObserver(([entry]) => setPlaying(entry.isIntersecting), { threshold: 0.35 });
    nearby.observe(slot);
    visible.observe(slot);
    const refit = () => setAvailable(slot.clientWidth);
    refit();
    const resize = new ResizeObserver(refit);
    resize.observe(slot);
    return () => {
      nearby.disconnect();
      visible.disconnect();
      resize.disconnect();
    };
  }, []);

  const scale = Math.min(1, (available ?? DEMO_WIDTH) / DEMO_WIDTH);
  const demoStyle = {
    width: DEMO_WIDTH,
    height: DEMO_HEIGHT,
    transform: scale === 1 ? undefined : `scale(${scale})`,
    transformOrigin: "top left",
    "--dx": `${((DEMO_WIDTH - CARD_WIDTH) / 2)}px`,
    "--dy": `${((DEMO_HEIGHT - CARD_HEIGHT) / 2)}px`,
  } as CSSProperties;

  return (
    <div ref={slotRef} className={`min-w-0 ${className}`} style={{ height: DEMO_HEIGHT * scale }}>
      <style>{UNSTACK_CSS}</style>
      <div
        aria-hidden
        inert
        className="dor-tool-demo relative select-none"
        data-playing={playing ? "" : undefined}
        style={demoStyle}
      >
        <Face scene="toolTerminal" near={near} />
        <Face scene="toolPage" near={near} />
      </div>
    </div>
  );
}

/** One face, centered in the demo: a Wall, mounted once the demo is near the
 *  viewport. Memoized: the demo's refits would otherwise re-render the Wall. */
const Face = memo(function Face({ scene, near }: { scene: ToolSceneName; near: boolean }) {
  return (
    <div
      data-face={scene}
      className="dor-tool-face absolute flex overflow-hidden rounded-[10px] bg-[#221a0f] shadow-[0_0_0_1px_rgba(0,0,0,0.5),0_18px_50px_rgba(0,0,0,0.45)]"
      style={{ width: CARD_WIDTH, height: CARD_HEIGHT, left: (DEMO_WIDTH - CARD_WIDTH) / 2, top: (DEMO_HEIGHT - CARD_HEIGHT) / 2 }}
    >
      {scene === "toolPage" ? (
        <img src={COMIC_URL} alt="" loading="lazy" decoding="async" className="absolute inset-x-0 bottom-0 bg-white object-contain" style={{ top: CARD_CHROME }} />
      ) : null}
      {near ? (
        <div className="absolute inset-x-0 top-0 flex" style={{ height: CARD_HEIGHT + BASEBOARD_HEIGHT }}>
          <Suspense fallback={null}>
            <DemoWall scene={scene} />
          </Suspense>
        </div>
      ) : null}
    </div>
  );
});
