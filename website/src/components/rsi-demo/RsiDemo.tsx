import { lazy, useEffect, useRef } from "react";
import { prefersReducedMotion } from "dormouse-lib/lib/ui-geometry";
import { DEMO_WINDOW_SHADOW } from "../homepage-demos";
import { offsetWithin } from "../pocket-demo/finger";
import { StandaloneDemoWindow } from "../vscode-demo/StandaloneDemoWindow";
import { BOUNDARIES, CHAPTERS, DemoStoreProvider, useDemoStore, useDemoView } from "./chapters";
import { follow, slotAt, targetFor } from "./frames";
import { between, useOnScroll } from "./scroll";

const RsiWall = lazy(() => import("./RsiWall"));

const ASPECT = 0.62;
/** A frame's chapter plays as its window's middle rises from the first of
 *  these shares of the screen's height to the second. */
const BAND = [0.9, 0.5] as const;
/** The most tour units a second the window plays, however fast the reader
 *  scrolls: slow enough to see each click land. */
const MAX_SPEED = 8;

/** The window at each chapter boundary, baked by `pnpm bake:tools`: `b<k>.webp`
 *  shows it at `BOUNDARIES[k]` as a desktop lays it out, and `b<k>-phone.webp`
 *  as a phone does. A frame shows its chapter's start until it has played,
 *  then its end; the first frame's start is never shown, since the live
 *  window is on it until it has played. */
const STILLS = import.meta.glob<string>("../../assets/tools-stills/b*.webp", { eager: true, import: "default" });
const still = (k: number, phone = false): string | undefined => STILLS[`../../assets/tools-stills/b${k}${phone ? "-phone" : ""}.webp`];
/** Where the phone's stills take over: below it, the live window lays out
 *  nearer a phone's width than a desktop's. */
const PHONE_MEDIA = "(max-width: 767px)";

/** The window, its pages clickable once the tour hands them to the reader. */
function DemoWindow() {
  const readerTurn = useDemoView((view) => view.readerTurn);
  return <StandaloneDemoWindow tabs={[{ name: "acorn", shown: true }, { name: "api" }]} aspect={ASPECT} minWidth={480} wall={RsiWall} playable={readerTurn} />;
}

/** One chapter: what it shows, and a still of the window where the live one
 *  is not. */
function Frame({ index, slotRef }: { index: number; slotRef(slot: HTMLDivElement | null): void }) {
  const { title, line } = CHAPTERS[index];
  const played = useDemoView((view) => view.x >= BOUNDARIES[index + 1]);
  const yourTurn = useDemoView((view) => index === CHAPTERS.length - 1 && view.readerTurn);
  const k = played ? index + 1 : index;
  const src = still(k);
  const phone = still(k, true);
  return (
    <section className="mx-auto grid w-full max-w-7xl grid-cols-[minmax(0,1fr)] gap-5 px-4 py-[8svh] md:px-6 lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] lg:items-center lg:gap-8">
      <div className="mx-auto w-full max-w-2xl font-display lg:max-w-none">
        <span className="text-sm tabular-nums text-[var(--color-caramel)]">{String(index + 1).padStart(2, "0")}</span>
        <h2 className="text-2xl leading-snug text-[var(--color-text)]">{title}</h2>
        <p aria-live={yourTurn ? "polite" : undefined} className="mt-2 text-balance text-lg leading-snug text-[var(--color-text)]/75">
          {yourTurn ? "Your turn: click a file in folderview, or edit the one it opens." : line}
        </p>
      </div>
      <div
        ref={slotRef}
        className={`mx-auto w-full overflow-hidden rounded-[10px] bg-[var(--color-text)]/5 ${DEMO_WINDOW_SHADOW}`}
        style={{ maxWidth: `calc((100svh - 10rem) / ${ASPECT})`, aspectRatio: `1 / ${ASPECT}` }}
      >
        {src ? (
          <picture>
            {phone ? <source media={PHONE_MEDIA} srcSet={phone} /> : null}
            <img src={src} alt="" loading="lazy" decoding="async" className="block size-full" />
          </picture>
        ) : null}
      </div>
    </section>
  );
}

function RsiFrames() {
  const store = useDemoStore();
  const ready = useDemoView((view) => view.ready);
  const containerRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const slots = useRef<(HTMLDivElement | null)[]>([]);
  /** Each frame's window as last laid out, so a scroll reads no layout: its
   *  place among the frames, and its middle down the page. */
  const boxes = useRef<{ top: number; left: number; width: number; middle: number }[]>([]);
  /** The frame the live window is on. */
  const slot = useRef(0);
  /** Where the reader has scrolled the tour to; it plays toward it. */
  const target = useRef(0);
  const frame = useRef(0);
  const started = useRef(false);

  /** Lays the live window over its frame's still, by style alone: moved in
   *  the tree, its pages would reload. */
  const place = () => {
    const layer = layerRef.current;
    const box = boxes.current[slot.current];
    if (!layer || !box) return;
    layer.style.top = `${box.top}px`;
    layer.style.left = `${box.left}px`;
    layer.style.width = `${box.width}px`;
  };

  const show = (x: number) => {
    store.update({ x });
    if (slotAt(x) !== slot.current) {
      slot.current = slotAt(x);
      place();
    }
    // The chapter boundary it is at, for the stills' bake.
    const at = BOUNDARIES.indexOf(x);
    if (at < 0) delete layerRef.current?.dataset.rsiAt;
    else if (layerRef.current) layerRef.current.dataset.rsiAt = String(at);
  };

  const play = (last: number) => (now: number) => {
    show(follow(store.get().x, target.current, (MAX_SPEED * Math.min(100, now - last)) / 1000));
    frame.current = store.get().x === target.current ? 0 : requestAnimationFrame(play(now));
  };

  const scrolled = () => {
    const rises = boxes.current.map(({ middle }) => between(middle - scrollY, innerHeight * BAND[0], innerHeight * BAND[1]));
    const jump = prefersReducedMotion();
    target.current = targetFor(rises, jump);
    // The page's first frame is wherever it opened, and reduced motion jumps.
    if (!started.current || jump) {
      started.current = true;
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      show(target.current);
    } else if (!frame.current && store.get().x !== target.current) {
      frame.current = requestAnimationFrame(play(performance.now()));
    }
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () => {
      const top = container.getBoundingClientRect().top + scrollY;
      boxes.current = slots.current.map((slot) => {
        const { x, y } = offsetWithin(slot!, container);
        return { top: y, left: x, width: slot!.offsetWidth, middle: top + y + slot!.offsetHeight / 2 };
      });
      place();
    };
    // Before the first scroll reads them; again whenever the page reflows.
    measure();
    const refit = new ResizeObserver(() => {
      measure();
      scrolled();
    });
    refit.observe(container);
    refit.observe(document.documentElement);
    return () => {
      refit.disconnect();
      cancelAnimationFrame(frame.current);
    };
  }, []);

  useOnScroll(scrolled);

  return (
    <div ref={containerRef} id="demo" className="relative">
      {CHAPTERS.map((chapter, i) => (
        <Frame key={chapter.id} index={i} slotRef={(slot) => { slots.current[i] = slot; }} />
      ))}
      <div ref={layerRef} data-rsi-live className={`absolute top-0 left-0 z-10 ${ready ? "" : "invisible"}`}>
        <DemoWindow />
      </div>
    </div>
  );
}

/**
 * The /tools page's demo: a picture of the standalone app around the real
 * Wall (`./RsiWall.tsx`), one frame per chapter down the page. The page
 * scrolls as any page does, never moved by the demo: as a frame's window
 * rises up the screen, the one live window moves onto it and plays its
 * chapter as far as the reader has scrolled, forward or back. The frames it
 * is not on show stills of the tour.
 */
export function RsiDemo() {
  return (
    <DemoStoreProvider>
      <RsiFrames />
    </DemoStoreProvider>
  );
}
