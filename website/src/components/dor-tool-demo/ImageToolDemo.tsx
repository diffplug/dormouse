import { lazy, memo, Suspense, useCallback, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { prefersReducedMotion } from "dormouse-lib/lib/ui-geometry";
import { DEMO_WINDOW_SHADOW } from "../homepage-demos";
import { loadVsCodeDemoWall } from "../vscode-demo/VsCodeDemoWindow";

/** The demo's module, which the homepage also fetches ahead, once it has loaded. */
export const loadImageToolWall = () => import("./ImageToolWall");
const ImageToolWall = lazy(loadImageToolWall);
const DemoWall = lazy(loadVsCodeDemoWall);

/** One face's layout size; the demo scales down whole to fit its column. */
const CARD_WIDTH = 520;
const CARD_HEIGHT = 700;
/** The Wall's Baseboard (`h-7`), drawn below the card's clip: a Tool pane
 *  alone has none. */
const BASEBOARD_HEIGHT = 28;

/** Exploded, each face moves this far from the stack, the page toward the
 *  reader and down-right, the terminal away and up-left, so the terminal's
 *  command line clears the page. */
const EXPLODE = { x: 64, y: 116, z: 110 };
/** The exploded view's turn, enough to read as depth. */
const TILT = "rotateX(8deg) rotateY(18deg)";
/** Room around the stack for the exploded faces and their callouts. */
const MARGIN = { x: 40, y: 44 };
const DEMO_WIDTH = CARD_WIDTH + 2 * (EXPLODE.x + MARGIN.x);
const DEMO_HEIGHT = CARD_HEIGHT + 2 * (EXPLODE.y + MARGIN.y);

/** A dashed guide from each of the terminal's corners to the page's, along
 *  the explode axis, in the stack's own coordinates. */
const GUIDE = (() => {
  const v = { x: 2 * EXPLODE.x, y: 2 * EXPLODE.y, z: 2 * EXPLODE.z };
  const length = Math.hypot(v.x, v.y, v.z);
  const turnY = -Math.asin(v.z / length);
  const turnZ = Math.atan2(v.y, v.x);
  return {
    length,
    transform: `translate3d(${-EXPLODE.x}px, ${-EXPLODE.y}px, ${-EXPLODE.z}px) rotateZ(${turnZ}rad) rotateY(${turnY}rad)`,
  };
})();
const CORNERS = [[0, 0], [CARD_WIDTH, 0], [0, CARD_HEIGHT], [CARD_WIDTH, CARD_HEIGHT]] as const;

const STAGE_CSS = `
.dor-tool-stage, .dor-tool-layer { transform-style: preserve-3d; transition: transform 800ms cubic-bezier(0.77, 0, 0.175, 1); }
.dor-tool-demo[data-apart] .dor-tool-stage { transform: ${TILT}; }
.dor-tool-demo[data-apart] .dor-tool-layer[data-layer="page"] { transform: translate3d(${EXPLODE.x}px, ${EXPLODE.y}px, ${EXPLODE.z}px); }
.dor-tool-demo[data-apart] .dor-tool-layer[data-layer="terminal"] { transform: translate3d(${-EXPLODE.x}px, ${-EXPLODE.y}px, ${-EXPLODE.z}px); }
.dor-tool-annotation { opacity: 0; transition: opacity 200ms cubic-bezier(0.22, 1, 0.36, 1); }
.dor-tool-demo[data-apart] .dor-tool-annotation { opacity: 1; transition-delay: 650ms; }
@media (prefers-reduced-motion: reduce) {
  .dor-tool-stage, .dor-tool-layer, .dor-tool-annotation { transition: none; }
}
`;

/**
 * The homepage's Dor Tool: a built-in Tool, the product's image editor, open
 * on the Dor Tools cartoon, its terminal stacked behind its page as the app
 * holds them. While on screen, `./ImageToolWall.tsx` marks the cartoon up,
 * explodes the Tool into an engineering view of its page and its terminal,
 * puts it back, and opens "Improve this Tool". Reduced motion holds the
 * exploded view. Mounts its Walls once it is a screen away.
 */
export function ImageToolDemo({ className = "" }: { className?: string }) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [near, setNear] = useState(false);
  const [apart, setApartState] = useState(false);
  const [available, setAvailable] = useState<number | null>(null);
  const setApart = useCallback((value: boolean) => setApartState(value), []);

  useEffect(() => {
    if (!slot) return;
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
          <Layer face="terminal" callout="terminal · node dist/main.js image">
            {near ? <DemoWall scene="imageToolTerminal" /> : null}
          </Layer>
          {CORNERS.map(([x, y]) => (
            <div
              key={`${x},${y}`}
              className="dor-tool-annotation absolute border-t border-dashed border-current"
              style={{ left: x, top: y, width: GUIDE.length, transformOrigin: "0 0", transform: GUIDE.transform, borderColor: "color-mix(in srgb, currentColor 45%, transparent)" }}
            />
          ))}
          <Layer face="page" callout="browser · the image editor">
            {near ? <ImageToolWall setApart={setApart} /> : null}
          </Layer>
        </div>
      </div>
    </div>
  );
}

/** One face of the stack with its callout: a card holding a Wall, its
 *  Baseboard below the clip. Memoized: the demo's refits would otherwise
 *  re-render the Wall. */
const Layer = memo(function Layer({ face, callout, children }: { face: "page" | "terminal"; callout: string; children: ReactNode }) {
  const page = face === "page";
  return (
    <div data-layer={face} className="dor-tool-layer absolute inset-0">
      <div className={`absolute inset-0 overflow-hidden rounded-[10px] bg-app-bg ${DEMO_WINDOW_SHADOW}`}>
        <div className="absolute inset-x-0 top-0 flex" style={{ height: CARD_HEIGHT + BASEBOARD_HEIGHT }}>
          <Suspense fallback={null}>{children}</Suspense>
        </div>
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
