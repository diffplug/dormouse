import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { prefersReducedMotion } from "dormouse-lib/lib/ui-geometry";

/**
 * The /rsi hero, in the site's monospace display face, where every glyph is
 * one `ch` wide and a position is a column and a line:
 *
 * 0. "RSI is here"
 * 1. a Y slides out of the I: "RSIY is here"
 * 2. the initials drop into a column, and each grows its word:
 *    Recursive / Self / Improve / Your Tools
 *
 * Each piece is placed absolutely by its column and line in each stage, so a
 * stage change is one transition per piece. Reduced motion shows stage 2.
 */

type Stage = 0 | 1 | 2;

/** Line height, in em. */
const LINE = 1.08;

interface Piece {
  text: string;
  /** Column and line in each stage; a stage it is absent from hides it. */
  at: [col: number, line: number][];
  /** Shown from this stage on. */
  from?: Stage;
  /** Hidden from this stage on. */
  until?: Stage;
  /** Revealed left to right as it appears, as a word grows out of its initial. */
  grows?: boolean;
  initial?: boolean;
  /** Its transition's delay into stage 2, in ms: the words grow one after another. */
  delay2?: number;
}

const PIECES: Piece[] = [
  { text: "R", initial: true, at: [[0, 0], [0, 0], [0, 0]] },
  { text: "S", initial: true, at: [[1, 0], [1, 0], [0, 1]], delay2: 60 },
  { text: "I", initial: true, at: [[2, 0], [2, 0], [0, 2]], delay2: 120 },
  { text: "Y", initial: true, from: 1, at: [[2, 0], [3, 0], [0, 3]], delay2: 180 },
  { text: "is here", until: 2, at: [[4, 0], [5, 0], [5, 0]] },
  { text: "ecursive", grows: true, from: 2, at: [[1, 0], [1, 0], [1, 0]], delay2: 800 },
  { text: "elf", grows: true, from: 2, at: [[1, 1], [1, 1], [1, 1]], delay2: 950 },
  { text: "mprove", grows: true, from: 2, at: [[1, 2], [1, 2], [1, 2]], delay2: 1100 },
  { text: "our", grows: true, from: 2, at: [[1, 3], [1, 3], [1, 3]], delay2: 1250 },
  { text: "Tools", grows: true, from: 2, at: [[5, 3], [5, 3], [5, 3]], delay2: 1600 },
];

/** The box each stage fills, in columns and lines. */
const BOX: Record<Stage, [cols: number, lines: number]> = { 0: [11, 1], 1: [12, 1], 2: [10, 4] };

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

function pieceStyle(piece: Piece, stage: Stage, instant: boolean): CSSProperties {
  const [col, line] = piece.at[stage];
  const shown = stage >= (piece.from ?? 0) && stage < (piece.until ?? 3);
  const delay = stage === 2 ? piece.delay2 ?? 0 : 0;
  // The Y comes out from behind the I: narrow and faint while it is still there.
  const emerging = piece.text === "Y" && stage === 0;
  return {
    transform: `translate(${col}ch, ${line * LINE}em)${emerging ? " scaleX(0.35)" : ""}`,
    opacity: shown ? 1 : 0,
    clipPath: piece.grows ? (shown ? "inset(0 0 0 0)" : "inset(0 100% 0 0)") : undefined,
    color: piece.initial && stage === 2 ? "var(--color-caramel)" : undefined,
    transition: instant ? "none" : [
      `transform ${stage === 2 ? 900 : 700}ms ${EASE} ${delay}ms`,
      `opacity ${piece.until === 2 ? 250 : 500}ms ease ${delay}ms`,
      `clip-path 650ms ${EASE} ${delay}ms`,
      `color 600ms ease ${delay + 500}ms`,
    ].join(", "),
  };
}

/** Each stage's start, in ms from the hero's mount. */
const SCHEDULE: [Stage, number][] = [[1, 1500], [2, 3300]];
/** When the line under the words appears. */
const SUBLINE_MS = 5600;

export function RsiHero() {
  const [stage, setStage] = useState<Stage>(0);
  const [instant, setInstant] = useState(false);
  const [subline, setSubline] = useState(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const play = useCallback(() => {
    timers.current.forEach(clearTimeout);
    if (prefersReducedMotion()) {
      setInstant(true);
      setStage(2);
      setSubline(true);
      return;
    }
    setInstant(true);
    setStage(0);
    setSubline(false);
    // One frame at stage 0 with no transition, then animate from there.
    requestAnimationFrame(() => requestAnimationFrame(() => setInstant(false)));
    timers.current = [
      ...SCHEDULE.map(([next, ms]) => setTimeout(() => setStage(next), ms)),
      setTimeout(() => setSubline(true), SUBLINE_MS),
    ];
  }, []);

  useEffect(() => {
    play();
    const own = timers.current;
    return () => own.forEach(clearTimeout);
  }, [play]);

  const [cols, lines] = BOX[stage];
  return (
    <section className="relative flex min-h-[100svh] flex-col items-center justify-center overflow-hidden px-6 pt-20 pb-16">
      <h1 className="sr-only">RSI is here: Recursive Self Improve Your Tools</h1>
      <button
        type="button"
        onClick={play}
        aria-label="Play the headline again"
        className="relative cursor-pointer font-display text-[clamp(3rem,11vw,8.5rem)] leading-none text-[var(--color-text)]"
        style={{
          width: `${cols}ch`,
          height: `${lines * LINE}em`,
          transition: instant ? "none" : `width 900ms ${EASE}, height 900ms ${EASE}`,
        }}
      >
        {PIECES.map((piece) => (
          <span
            key={piece.text}
            aria-hidden="true"
            className="absolute left-0 top-0 whitespace-pre will-change-transform"
            style={{ ...pieceStyle(piece, stage, instant), transformOrigin: "left center", lineHeight: `${LINE}em` }}
          >
            {piece.text}
          </span>
        ))}
      </button>
      <p
        className="mt-12 max-w-xl text-center text-lg leading-relaxed text-[var(--color-text)] transition-opacity duration-700"
        style={{ opacity: subline ? 0.7 : 0 }}
      >
        Every tool you use, a little better each time you wish it were.
      </p>
      <div
        aria-hidden="true"
        className="absolute bottom-8 left-1/2 -translate-x-1/2 font-display text-sm uppercase tracking-[0.2em] text-[var(--color-text)] transition-opacity duration-700"
        style={{ opacity: subline ? 0.45 : 0 }}
      >
        scroll
      </div>
    </section>
  );
}
