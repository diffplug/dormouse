import { lazy, memo, Suspense, useCallback, useEffect, useState, type CSSProperties } from "react";
import { prefersReducedMotion } from "dormouse-lib/lib/ui-geometry";
import { APP_TYPE_SCALE } from "../homepage-demos";
import { loadVsCodeDemoWall } from "../vscode-demo/VsCodeDemoWindow";
import type { ToolSceneName } from "../vscode-demo/scenes";

const DemoWall = lazy(loadVsCodeDemoWall);
const DorToolTour = lazy(() => import("./DorToolTour"));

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

/** Exploded, each face moves this far from the stack, the page toward the
 *  reader and down-right, the terminal away and up-left, so the terminal's
 *  output clears the page. */
const EXPLODE = { x: 64, y: 116, z: 110 };
/** The exploded view's turn, enough to read as depth. */
const TILT = "rotateX(8deg) rotateY(18deg)";
/** Room around the stack for the exploded faces and their callouts. */
const MARGIN = { x: 40, y: 44 };
const DEMO_WIDTH = CARD_WIDTH + 2 * (EXPLODE.x + MARGIN.x);
const DEMO_HEIGHT = CARD_HEIGHT + 2 * (EXPLODE.y + MARGIN.y);
const EASE = "cubic-bezier(0.25, 0.1, 0.1, 1)";

/** A dashed guide from each of the terminal's corners to the page's, along
 *  the explode axis, in the stack's own coordinates. */
const GUIDE = (() => {
  const v = { x: 2 * EXPLODE.x, y: 2 * EXPLODE.y, z: 2 * EXPLODE.z };
  const length = Math.hypot(v.x, v.y, v.z);
  // The guide's x axis, turned by rotateY then rotateZ, onto `v`.
  const turnY = -Math.asin(v.z / length);
  const turnZ = Math.atan2(v.y, v.x);
  return {
    length,
    transform: `translate3d(${-EXPLODE.x}px, ${-EXPLODE.y}px, ${-EXPLODE.z}px) rotateZ(${turnZ}rad) rotateY(${turnY}rad)`,
  };
})();
const CORNERS = [[0, 0], [CARD_WIDTH, 0], [0, CARD_HEIGHT], [CARD_WIDTH, CARD_HEIGHT]] as const;

const STAGE_CSS = `
.dor-tool-stage, .dor-tool-layer { transform-style: preserve-3d; transition: transform 1100ms ${EASE}; }
.dor-tool-demo[data-apart] .dor-tool-stage { transform: ${TILT}; }
.dor-tool-demo[data-apart] .dor-tool-layer[data-layer="toolPage"] { transform: translate3d(${EXPLODE.x}px, ${EXPLODE.y}px, ${EXPLODE.z}px); }
.dor-tool-demo[data-apart] .dor-tool-layer[data-layer="toolTerminal"] { transform: translate3d(${-EXPLODE.x}px, ${-EXPLODE.y}px, ${-EXPLODE.z}px); }
.dor-tool-annotation { opacity: 0; transition: opacity 250ms linear; }
.dor-tool-demo[data-apart] .dor-tool-annotation { opacity: 1; transition-delay: 900ms; }
@media (prefers-reduced-motion: reduce) {
  .dor-tool-stage, .dor-tool-layer, .dor-tool-annotation { transition: none; }
}
`;

/**
 * The homepage's Dor Tool: one Tool's two faces, each a real Wall on the fake
 * PTY (`../vscode-demo/scenes.ts`), stacked as the app shows them, the serving
 * page in front. While on screen, `./DorToolTour.tsx` explodes it into an
 * engineering view of its page and its terminal, then tours its context and
 * improve modal. Mounts its Walls and tour once it is a screen away.
 */
export function DorToolDemo({ className = "" }: { className?: string }) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [demo, setDemo] = useState<HTMLDivElement | null>(null);
  const [modalBox, setModalBox] = useState<HTMLDivElement | null>(null);
  const [near, setNear] = useState(false);
  const [apart, setApartState] = useState(false);
  const [available, setAvailable] = useState<number | null>(null);
  const setApart = useCallback((value: boolean) => setApartState(value), []);

  useEffect(() => {
    if (!slot) return;
    // Reduced motion holds the exploded view, and runs no tour.
    if (prefersReducedMotion()) setApartState(true);
    const nearby = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setNear(true);
    }, { rootMargin: "100% 0px" });
    nearby.observe(slot);
    const refit = () => setAvailable(slot.clientWidth);
    refit();
    const resize = new ResizeObserver(refit);
    resize.observe(slot);
    return () => {
      nearby.disconnect();
      resize.disconnect();
    };
  }, [slot]);

  const scale = Math.min(1, (available ?? DEMO_WIDTH) / DEMO_WIDTH);
  const demoStyle: CSSProperties = {
    width: DEMO_WIDTH,
    height: DEMO_HEIGHT,
    transform: scale === 1 ? undefined : `scale(${scale})`,
    transformOrigin: "top left",
    perspective: 2400,
  };

  return (
    <div ref={setSlot} className={`min-w-0 ${className}`} style={{ height: DEMO_HEIGHT * scale }}>
      <style>{STAGE_CSS}</style>
      <div
        ref={setDemo}
        aria-hidden
        inert
        className="dor-tool-demo relative select-none text-[var(--color-text)]"
        data-apart={apart ? "" : undefined}
        style={demoStyle}
      >
        <div
          className="dor-tool-stage absolute"
          style={{ width: CARD_WIDTH, height: CARD_HEIGHT, left: (DEMO_WIDTH - CARD_WIDTH) / 2, top: (DEMO_HEIGHT - CARD_HEIGHT) / 2 }}
        >
          <Layer scene="toolTerminal" near={near} callout="terminal · pnpm dev" />
          {CORNERS.map(([x, y]) => (
            <div
              key={`${x},${y}`}
              className="dor-tool-annotation absolute border-t border-dashed border-current"
              style={{ left: x, top: y, width: GUIDE.length, transformOrigin: "0 0", transform: GUIDE.transform, borderColor: "color-mix(in srgb, currentColor 45%, transparent)" }}
            />
          ))}
          <Layer scene="toolPage" near={near} callout="browser · localhost:5173" onModalBox={setModalBox} />
        </div>
        {near && demo && modalBox ? (
          <Suspense fallback={null}>
            <DorToolTour root={demo} modalBox={modalBox} setApart={setApart} />
          </Suspense>
        ) : null}
      </div>
    </div>
  );
}

/** One face of the stack with its callout: a card holding a Wall, mounted
 *  once the demo is near the viewport. The page's card also holds the box its
 *  improve modal opens in. Memoized: the demo's refits would otherwise
 *  re-render the Wall. */
const Layer = memo(function Layer({ scene, near, callout, onModalBox }: {
  scene: ToolSceneName;
  near: boolean;
  callout: string;
  onModalBox?: (box: HTMLDivElement | null) => void;
}) {
  const page = scene === "toolPage";
  return (
    <div data-layer={scene} className="dor-tool-layer absolute inset-0">
      <div className="absolute inset-0 overflow-hidden rounded-[10px] bg-[#221a0f] shadow-[0_0_0_1px_rgba(0,0,0,0.5),0_18px_50px_rgba(0,0,0,0.45)]">
        {page ? (
          <img src={COMIC_URL} alt="" loading="lazy" decoding="async" className="absolute inset-x-0 bottom-0 bg-white object-contain" style={{ top: CARD_CHROME }} />
        ) : null}
        {near ? (
          <div className="absolute inset-x-0 top-0 flex" style={{ height: CARD_HEIGHT + BASEBOARD_HEIGHT }}>
            <Suspense fallback={null}>
              <DemoWall scene={scene} />
            </Suspense>
          </div>
        ) : null}
        {/* Its transform holds the modal's fixed overlay to the card. */}
        {onModalBox ? <div ref={onModalBox} className="absolute inset-0 z-20 empty:hidden" style={{ ...APP_TYPE_SCALE, transform: "translateZ(0)" }} /> : null}
      </div>
      <div
        className={`dor-tool-annotation absolute flex items-center gap-2 font-mono text-sm whitespace-nowrap ${page ? "right-0 top-full mt-3 flex-row-reverse" : "left-0 bottom-full mb-3"}`}
      >
        <span className="h-px w-6 bg-current" />
        {callout}
      </div>
    </div>
  );
});
