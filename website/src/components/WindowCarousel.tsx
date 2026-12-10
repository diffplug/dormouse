import { useEffect, useRef, useState, type ReactNode } from "react";
import { prefersReducedMotion } from "dormouse-lib/lib/ui-geometry";
import { pauseYoutube } from "../lib/youtube";

/** How long the first window shows before the carousel first turns. */
const FIRST_SLIDE_MS = 3_000;
/** How long each window shows after that. */
const SLIDE_MS = 5_000;

export interface CarouselSlide {
  label: string;
  content: ReactNode;
}

/**
 * Demo windows that take turns in one place, named by a row of labels above
 * them. While it is on screen it moves to the next, first after
 * `FIRST_SLIDE_MS` and then every `SLIDE_MS`, the
 * shown label's rule filling as it waits; a pointer over it holds the turn,
 * and a reader who picks a label or presses inside a window stops it for
 * good. Reduced motion never turns it. Every slide stays mounted, stacked in
 * one cell, so its Walls keep their state; the hidden ones are inert, and a
 * video playing in one pauses when it is hidden.
 */
export function WindowCarousel({ slides, className = "" }: { slides: readonly CarouselSlide[]; className?: string }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(0);
  // How many times it has turned: the first turn comes sooner.
  const [turns, setTurns] = useState(0);
  // Whether it turns at all: off for reduced motion (read after hydration,
  // since the prerender cannot know) and once the reader takes over.
  const [playing, setPlaying] = useState(false);
  const [visible, setVisible] = useState(false);
  const [hovered, setHovered] = useState(false);

  useEffect(() => setPlaying(!prefersReducedMotion()), []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.intersectionRatio >= 0.5), { threshold: [0, 0.5] });
    observer.observe(root);
    // A press in a page (the video) moves focus into its frame, which the
    // page sees only as its own window losing focus.
    const onBlur = () => setTimeout(() => {
      if (root.contains(document.activeElement)) setPlaying(false);
    });
    window.addEventListener("blur", onBlur);
    return () => {
      observer.disconnect();
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  // A hidden slide's video stops rather than playing on unseen.
  useEffect(() => {
    rootRef.current?.querySelectorAll<HTMLElement>("[data-carousel-slide]").forEach((slide, i) => {
      if (i !== shown) slide.querySelectorAll("iframe").forEach(pauseYoutube);
    });
  }, [shown]);

  const turning = playing && visible && !hovered;
  const next = () => {
    setShown((i) => (i + 1) % slides.length);
    setTurns((n) => n + 1);
  };

  return (
    <div
      ref={rootRef}
      className={className}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <div role="tablist" aria-label="Where Dormouse runs" className="mb-4 flex gap-6 text-sm">
        {slides.map((slide, i) => (
          <button
            key={slide.label}
            type="button"
            role="tab"
            aria-selected={i === shown}
            className={`relative pb-1.5 font-display text-[var(--color-text)] transition-opacity ${i === shown ? "" : "opacity-55 hover:opacity-100"}`}
            onClick={() => {
              setPlaying(false);
              setShown(i);
            }}
          >
            {slide.label}
            <span className="absolute inset-x-0 bottom-0 h-px bg-current opacity-20" />
            {i === shown ? (
              <span
                // Restarted for each turn; its end is the turn's end.
                key={playing ? `turn-${turns}` : "still"}
                className="absolute bottom-0 left-0 h-px w-full origin-left bg-[var(--color-caramel)]"
                style={playing ? {
                  animationName: "carousel-rule",
                  animationDuration: `${turns === 0 ? FIRST_SLIDE_MS : SLIDE_MS}ms`,
                  animationTimingFunction: "linear",
                  animationFillMode: "forwards",
                  animationPlayState: turning ? "running" : "paused",
                } : undefined}
                onAnimationEnd={playing ? next : undefined}
              />
            ) : null}
          </button>
        ))}
      </div>
      <div className="grid" onPointerDownCapture={() => setPlaying(false)}>
        {slides.map((slide, i) => (
          <div
            key={slide.label}
            data-carousel-slide
            role="tabpanel"
            aria-label={slide.label}
            className="min-w-0 transition-opacity duration-500 [grid-area:1/1]"
            style={{ opacity: i === shown ? 1 : 0 }}
            {...(i === shown ? {} : { inert: true, "aria-hidden": true })}
          >
            {slide.content}
          </div>
        ))}
      </div>
    </div>
  );
}
