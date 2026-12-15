import { useRef, useState, type CSSProperties } from "react";
import { between, easeInOut, lerp, pinnedProgress, useOnScroll } from "./scroll";

/**
 * The /rsi hero, in the site's monospace display face, where every glyph is
 * one `ch` wide and a position is a column and a line:
 *
 * 0. "RSI is here"
 * 1. a Y slides out of the I: "RSIY is here"
 * 2. the initials drop into a column, and each grows its word:
 *    Recursive / Self / Improve / Your Tools
 *
 * Each piece is placed absolutely by its column and line in each stage, and
 * the hero's scroll position is a stage, fractional between two: a piece sits
 * part way between its places in them. The hero pins while it plays.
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
  /** Where its move into stage 2 starts, as a fraction of that move: the
   *  words grow one after another. */
  delay2?: number;
}

const PIECES: Piece[] = [
  { text: "R", initial: true, at: [[0, 0], [0, 0], [0, 0]] },
  { text: "S", initial: true, at: [[1, 0], [1, 0], [0, 1]], delay2: 0.02 },
  { text: "I", initial: true, at: [[2, 0], [2, 0], [0, 2]], delay2: 0.05 },
  { text: "Y", initial: true, from: 1, at: [[2, 0], [3, 0], [0, 3]], delay2: 0.07 },
  { text: "is here", until: 2, at: [[4, 0], [5, 0], [5, 0]] },
  { text: "ecursive", grows: true, from: 2, at: [[1, 0], [1, 0], [1, 0]], delay2: 0.31 },
  { text: "elf", grows: true, from: 2, at: [[1, 1], [1, 1], [1, 1]], delay2: 0.37 },
  { text: "mprove", grows: true, from: 2, at: [[1, 2], [1, 2], [1, 2]], delay2: 0.42 },
  { text: "our", grows: true, from: 2, at: [[1, 3], [1, 3], [1, 3]], delay2: 0.48 },
  { text: "Tools", grows: true, from: 2, at: [[5, 3], [5, 3], [5, 3]], delay2: 0.62 },
];

/** The box each stage fills, in columns and lines. */
const BOX: Record<Stage, [cols: number, lines: number]> = { 0: [11, 1], 1: [12, 1], 2: [10, 4] };

/** A piece's place and look at stage `s`, from 0 to 2. */
function pieceStyle(piece: Piece, s: number): CSSProperties {
  const k: Stage = s < 1 ? 0 : 1;
  const u = s - k;
  const start = k === 1 ? piece.delay2 ?? 0 : 0;
  const move = easeInOut(k === 1 ? between(u, start, start + 0.36) : u);
  const [[c0, l0], [c1, l1]] = [piece.at[k], piece.at[k + 1]];
  const shown = (stage: Stage) => Number(stage >= (piece.from ?? 0) && stage < (piece.until ?? 3));
  // "is here" makes way before the initials pass it.
  const fade = piece.until === 2 ? between(u, 0, 0.12) : move;
  const opacity = lerp(shown(k), shown((k + 1) as Stage), fade);
  // The Y comes out from behind the I: narrow while it is still there.
  const scaleX = piece.text === "Y" && k === 0 ? lerp(0.35, 1, move) : 1;
  const grown = piece.grows ? opacity : 1;
  const caramel = piece.initial && k === 1 ? Math.round(between(u, start + 0.2, start + 0.45) * 100) : 0;
  return {
    transform: `translate(${lerp(c0, c1, move)}ch, ${lerp(l0, l1, move) * LINE}em) scaleX(${scaleX})`,
    opacity,
    clipPath: `inset(0 ${(1 - grown) * 100}% 0 0)`,
    color: caramel ? `color-mix(in srgb, var(--color-caramel) ${caramel}%, var(--color-text))` : undefined,
  };
}

/** The hero's scroll position as a stage, held a while at each end. */
const stageAt = (p: number) => between(p, 0.08, 0.3) + between(p, 0.4, 0.85);

export function RsiHero() {
  const ref = useRef<HTMLElement>(null);
  const [p, setP] = useState(0);
  useOnScroll(() => ref.current && setP(pinnedProgress(ref.current)));

  const s = stageAt(p);
  const k = s < 1 ? 0 : 1;
  const box = easeInOut(s - k);
  const cols = lerp(BOX[k as Stage][0], BOX[(k + 1) as Stage][0], box);
  const lines = lerp(BOX[k as Stage][1], BOX[(k + 1) as Stage][1], box);
  const subline = between(p, 0.82, 0.95);
  return (
    <section ref={ref} className="relative h-[260svh]">
      <div className="sticky top-0 flex h-[100svh] flex-col items-center justify-center overflow-hidden px-6 pt-20 pb-16">
        <h1 className="sr-only">RSI is here: Recursive Self Improve Your Tools</h1>
        <div
          aria-hidden="true"
          className="relative font-display text-[clamp(3rem,11vw,8.5rem)] leading-none text-[var(--color-text)]"
          style={{ width: `${cols}ch`, height: `${lines * LINE}em` }}
        >
          {PIECES.map((piece) => (
            <span
              key={piece.text}
              className="absolute left-0 top-0 whitespace-pre will-change-transform"
              style={{ ...pieceStyle(piece, s), transformOrigin: "left center", lineHeight: `${LINE}em` }}
            >
              {piece.text}
            </span>
          ))}
        </div>
        <p
          className="mt-12 max-w-xl text-center text-lg leading-relaxed text-[var(--color-text)]"
          style={{ opacity: subline * 0.7, translate: `0 ${(1 - subline) * 12}px` }}
        >
          Every tool you use, a little better each time you wish it were.
        </p>
        <ScrollCue />
      </div>
    </section>
  );
}

/** What says there is more below. */
function ScrollCue() {
  return (
    <div aria-hidden="true" className="absolute bottom-8 left-1/2 flex -translate-x-1/2 flex-col items-center gap-1 font-display text-sm uppercase tracking-[0.2em] text-[var(--color-text)]/45">
      scroll
      <Chevron />
    </div>
  );
}

/** A small down arrow: scroll on. */
export function Chevron() {
  return <svg width="14" height="8" viewBox="0 0 14 8" aria-hidden="true"><path d="M1 1l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>;
}
