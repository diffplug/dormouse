import { lazy, useEffect, useRef, type RefObject } from "react";
import { StandaloneDemoWindow } from "../vscode-demo/StandaloneDemoWindow";
import { CHAPTER_STARTS, CHAPTERS, DemoStoreProvider, TOUR_LENGTH, chapterAt, useDemoStore, useDemoView, type ChapterId } from "./chapters";
import { clamp01, useOnScroll } from "./scroll";
import { Chevron } from "./RsiHero";

const RsiWall = lazy(() => import("./RsiWall"));

/** One scroll unit, in svh: the tour is `TOUR_LENGTH` of them long. */
const UNIT_SVH = 12;
/** Scroll units the window stays pinned after the tour, for the reader's turn. */
const TAIL = 3;
const ASPECT = 0.62;
/** The most scroll units a second the tour plays, however fast the reader
 *  scrolls: slow enough to see each click land. */
const MAX_SPEED = 1.5;
/** The most scroll units the page may run ahead of the tour while the window
 *  is pinned, so the tour stops soon after the reader does. */
const MAX_LEAD = 0.5;

/** The chapter list beside the window: where the tour is, and a way to jump. */
function ChapterRail({ onPick }: { onPick(id: ChapterId): void }) {
  const current = useDemoView((view) => chapterAt(view.x));
  const index = current ? CHAPTERS.findIndex((c) => c.id === current) : CHAPTERS.length;
  return (
    <ol className="flex flex-col gap-1" aria-label="What the demo shows">
      {CHAPTERS.map((chapter, i) => {
        const state = i === index ? "now" : i < index ? "done" : "next";
        return (
          <li key={chapter.id}>
            <button
              type="button"
              data-state={state}
              onClick={() => onPick(chapter.id)}
              className="group grid w-full grid-cols-[1.75rem_1fr] items-baseline rounded-md px-2 py-1.5 text-left transition-[background-color,opacity] duration-300 hover:opacity-100 data-[state=next]:opacity-45 data-[state=now]:bg-[color-mix(in_srgb,var(--color-caramel)_16%,transparent)]"
            >
              <span className="font-display text-sm tabular-nums text-[var(--color-caramel)]">{String(i + 1).padStart(2, "0")}</span>
              <span>
                <span className="block font-display text-base leading-snug text-[var(--color-text)]">{chapter.title}</span>
                <span className="grid grid-rows-[0fr] opacity-0 transition-[grid-template-rows,opacity] duration-300 group-data-[state=now]:grid-rows-[1fr] group-data-[state=now]:opacity-75">
                  <span className="overflow-hidden text-sm leading-relaxed">{chapter.line}</span>
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** Under the window, how far through the tour the reader is and that scrolling
 *  plays it; and the chapter's line, above the window between arrows to the
 *  chapters either side while the chapter list is not beside it, or, once the
 *  tour is theirs, what they can do with it. */
function Progress({ barRef, onPick, onSkip }: { barRef: RefObject<HTMLDivElement | null>; onPick(id: ChapterId | null): void; onSkip(): void }) {
  const current = useDemoView((view) => chapterAt(view.x));
  const readerTurn = useDemoView((view) => view.readerTurn);
  const index = current ? CHAPTERS.findIndex((c) => c.id === current) : CHAPTERS.length;
  const arrow = "shrink-0 rounded-md p-3 text-[var(--color-text)]/60 hover:text-[var(--color-caramel)] disabled:opacity-20 lg:hidden";
  return (
    <>
      <div className="mt-4 flex items-center gap-4 font-display">
        <div className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--color-text)]/15">
          <div ref={barRef} className="h-full origin-left bg-[var(--color-caramel)]" style={{ transform: "scaleX(0)" }} />
        </div>
        <span className="flex items-center gap-1.5 text-sm uppercase tracking-[0.2em] text-[var(--color-text)]/45" aria-hidden="true">
          {readerTurn ? "your turn" : "scroll to play"}
          {readerTurn ? null : <Chevron />}
        </span>
      </div>
      <button
        type="button"
        onClick={onSkip}
        className={`mt-2 self-end font-display text-sm text-[var(--color-text)]/60 underline-offset-4 hover:text-[var(--color-caramel)] hover:underline ${readerTurn ? "invisible" : ""}`}
      >
        Skip walkthrough
      </button>
      <div className="flex min-h-[3.5rem] items-end font-display lg:items-start max-lg:order-first max-lg:mb-3 lg:mt-3">
        <button type="button" aria-label="Previous chapter" disabled={index === 0} onClick={() => onPick(CHAPTERS[index - 1].id)} className={arrow}>
          <span className="block rotate-90"><Chevron /></span>
        </button>
        {/* Every line is laid out in one cell, so the box is as tall as the
            longest wraps to and the window under it never moves. */}
        <p aria-live="polite" className="grid flex-1 items-end text-balance text-center text-lg leading-snug">
          {CHAPTERS.map((chapter, i) => (
            <span key={chapter.id} className={`[grid-area:1/1] lg:hidden ${!readerTurn && i === index ? "" : "invisible"}`}>{chapter.line}</span>
          ))}
          <span className={`[grid-area:1/1] ${readerTurn ? "" : "invisible"}`}>Your turn: click a file in folderview, or edit the one it opens.</span>
        </p>
        <button type="button" aria-label="Next chapter" disabled={!current} onClick={() => onPick(CHAPTERS[index + 1]?.id ?? null)} className={arrow}>
          <span className="block -rotate-90"><Chevron /></span>
        </button>
      </div>
    </>
  );
}

/** The window, its pages clickable once the tour hands them to the reader. */
function DemoWindow() {
  const readerTurn = useDemoView((view) => view.readerTurn);
  return <StandaloneDemoWindow tabs={[{ name: "acorn", shown: true }, { name: "api" }]} aspect={ASPECT} minWidth={480} wall={RsiWall} playable={readerTurn} />;
}

function PinnedDemo() {
  const store = useDemoStore();
  const sectionRef = useRef<HTMLElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const unit = () => (innerHeight * UNIT_SVH) / 100;

  // Where the reader has scrolled to; the tour plays toward it.
  const target = useRef(0);
  const frame = useRef(0);
  const played = useRef(false);
  const show = (x: number) => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    store.update({ x });
    if (barRef.current) barRef.current.style.transform = `scaleX(${clamp01(x / TOUR_LENGTH)})`;
  };
  const play = (last: number) => (now: number) => {
    const step = (MAX_SPEED * Math.min(100, now - last)) / 1000;
    const { x } = store.get();
    const to = target.current;
    show(Math.abs(to - x) <= step ? to : x + Math.sign(to - x) * step);
    if (store.get().x !== to) frame.current = requestAnimationFrame(play(now));
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  useOnScroll(() => {
    const section = sectionRef.current;
    if (!section) return;
    let raw = -section.getBoundingClientRect().top / unit();
    const pinned = raw >= 0 && raw <= TOUR_LENGTH + TAIL;
    const { x } = store.get();
    if (played.current && pinned) {
      // Scrolled further than the tour can follow: the rest is wound back,
      // out of sight while the window is pinned. Once the tour is over, the
      // page scrolls on.
      const lead = Math.max(x - MAX_LEAD, x < TOUR_LENGTH ? Math.min(x + MAX_LEAD, raw) : raw);
      if (lead !== raw) {
        scrollTo({ top: scrollY + (lead - raw) * unit(), behavior: "instant" });
        raw = lead;
      }
    }
    // Past the tour, every place is the same place: the store stays quiet.
    target.current = Math.min(TOUR_LENGTH, Math.max(0, raw));
    // The page's first frame is wherever it opened; off the window, it jumps.
    if (!played.current || !pinned) {
      played.current = true;
      show(target.current);
    } else if (!frame.current) {
      frame.current = requestAnimationFrame(play(performance.now()));
    }
  });

  // A chapter, or with null the tour's end, is a jump, not a replay of
  // everything before it.
  const pick = (id: ChapterId | null) => {
    const section = sectionRef.current;
    if (!section) return;
    // A little into the chapter, so its first beat is on screen.
    const x = id ? CHAPTER_STARTS[id] + 0.05 : TOUR_LENGTH;
    target.current = x;
    show(x);
    scrollTo({ top: section.getBoundingClientRect().top + scrollY + x * unit(), behavior: "instant" });
  };

  // Straight past the window, which a jump off it is never held back from.
  const skip = () => {
    const section = sectionRef.current;
    if (section) scrollTo({ top: section.getBoundingClientRect().bottom + scrollY, behavior: "instant" });
  };

  return (
    <section ref={sectionRef} id="demo" className="relative" style={{ height: `${(TOUR_LENGTH + TAIL) * UNIT_SVH + 100}svh` }}>
      <div className="sticky top-0 flex h-[100svh] items-center pt-16 md:pt-20">
        <div className="mx-auto grid w-full max-w-7xl grid-cols-[minmax(0,1fr)] gap-8 px-4 md:px-6 lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] lg:items-center">
          <div className="hidden lg:block">
            <ChapterRail onPick={pick} />
          </div>
          {/* As wide as fits the window and what is under it on one screen. */}
          <div className="mx-auto flex w-full flex-col" style={{ maxWidth: `calc((100svh - 14rem) / ${ASPECT})` }}>
            <DemoWindow />
            <Progress barRef={barRef} onPick={pick} onSkip={skip} />
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * The /rsi page's demo: a picture of the standalone app around the real Wall
 * (`./RsiWall.tsx`), pinned while the reader scrolls through its tour, which
 * plays as far as they have scrolled and no further.
 */
export function RsiDemo() {
  return (
    <DemoStoreProvider>
      <PinnedDemo />
    </DemoStoreProvider>
  );
}
