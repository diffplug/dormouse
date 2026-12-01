import { edgeAxis, type Edge, type Rect } from '../../lib/lath/model';
import { TERMINAL_CONTEXT_TEETH_PX } from '../design';

export type ContextSide = Edge;
/** `anchor`: the edge a panel shorter than `rect` keeps — the one touching the source
 *  beside it, or a covering panel's outer edge. */
export type ContextPlacement = { rect: Rect; side: ContextSide; available: ContextSide[]; anchor: 'top' | 'bottom';
  /** It covers a half of the source rather than sitting beside it. */
  covering?: true };
/** The sides a context may also take by covering that half of its source. */
const coversHalf = (side: ContextSide | undefined): side is 'top' | 'bottom' => side === 'top' || side === 'bottom';
/** The order sides are tried in, and offered in. */
const SIDES: ContextSide[] = ['right', 'left', 'top', 'bottom'];
/** Adjacent panels overlap the source only by their teeth, which the rect includes. */
const OVERLAP = TERMINAL_CONTEXT_TEETH_PX;
/** Above panels extend upward over peer headers rather than further over the source. */
const ABOVE_EXTENSION = 32;
// Compact source/directory/status chrome plus a useful terminal viewport.
const MIN_WIDTH = 280;
const MIN_HEIGHT = 240;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

/** Only an on-screen cursor is evidence about which half should stay visible. */
export function cursorHalfSide(buffer: { baseY: number; cursorY: number; viewportY: number } | undefined, rows: number): ContextSide {
  if (!buffer || rows <= 0) return 'top';
  const row = buffer.baseY + buffer.cursorY - buffer.viewportY;
  return row >= 0 && row < rows / 2 ? 'bottom' : 'top';
}

/** Bounds are in Wall coordinates. Overlays may cover peers, never resize them.
 *  `avoid` is never the automatic choice; `preferred` still takes it, and it stays available.
 *  `yields`: `preferred` is a covered half kept on its own, which gives way to a side beside
 *  the source once one fits. */
export function placeTerminalContext(wall: Rect, source: Rect, multiPane: boolean, preferred?: ContextSide, fallback: ContextSide = 'top', avoid?: ContextSide, yields = false): ContextPlacement {
  const right = wall.x + wall.width;
  const bottom = wall.y + wall.height;
  const candidates = !multiPane ? [] : SIDES.map(side => {
    const horizontal = edgeAxis(side) === 'row';
    const space = OVERLAP + (side === 'right' ? right - source.x - source.width
      : side === 'left' ? source.x - wall.x
      : side === 'bottom' ? bottom - source.y - source.height : source.y - wall.y);
    const width = Math.max(0, Math.min(source.width, horizontal ? space : wall.width));
    const desiredHeight = source.height + (side === 'top' ? ABOVE_EXTENSION + OVERLAP : 0);
    const height = Math.max(0, Math.min(desiredHeight, horizontal ? wall.height : space));
    return { side, rect: {
      x: side === 'right' ? source.x + source.width - OVERLAP : side === 'left' ? source.x + OVERLAP - width : clamp(source.x, wall.x, right - width),
      y: side === 'bottom' ? source.y + source.height - OVERLAP : side === 'top' ? source.y + OVERLAP - height : clamp(source.y, wall.y, bottom - height),
      width, height,
    } };
  }).filter(candidate => candidate.rect.width >= MIN_WIDTH && candidate.rect.height >= MIN_HEIGHT);
  // Above and below are always on offer: where no panel fits beside the source there, the
  // context covers that half of it, so every placement can be left the way it came.
  const available = SIDES.filter(side => coversHalf(side) || candidates.some(candidate => candidate.side === side));
  const best = candidates.reduce<typeof candidates[number] | undefined>((best, candidate) => candidate.side !== avoid && (!best || candidate.rect.width * candidate.rect.height > best.rect.width * best.rect.height) ? candidate : best, undefined);
  const chosen = (yields ? best : undefined) ?? candidates.find(candidate => candidate.side === preferred) ?? (coversHalf(preferred) ? undefined : best);
  if (chosen) return { ...chosen, available, anchor: chosen.side === 'top' ? 'bottom' : 'top' };

  // Cover the source's half on its own edges, as adjacent panels align with theirs.
  // Small sources may borrow Wall space for usable chrome.
  const side = coversHalf(preferred) ? preferred : fallback !== avoid ? fallback : fallback === 'top' ? 'bottom' : 'top';
  const width = Math.min(wall.width, Math.max(source.width, MIN_WIDTH));
  const height = Math.min(wall.height, Math.max(source.height / 2, MIN_HEIGHT));
  return { side, available, covering: true, anchor: side === 'bottom' ? 'bottom' : 'top', rect: {
    x: clamp(source.x, wall.x, right - width),
    y: clamp(side === 'bottom' ? source.y + source.height - height : source.y, wall.y, bottom - height),
    width, height,
  } };
}
