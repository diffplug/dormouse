import type { LeaderGesture } from '../../../lib/dual-tap';
import type { WallKeyboardCtx } from './types';

/**
 * Exits passthrough when `leader` (from `dualTap`) completed the gesture.
 * Always consumes a press of either gesture key (returns true) so later
 * handlers don't misinterpret a bare modifier press as a navigation key.
 */
export function handleDualTap(
  e: KeyboardEvent,
  ctx: WallKeyboardCtx,
  leader: boolean,
  gesture: LeaderGesture,
): boolean {
  if (e.code !== gesture.first && e.code !== gesture.second) return false;
  if (leader && ctx.modeRef.current === 'passthrough') ctx.enterCommandMode();
  return true;
}
