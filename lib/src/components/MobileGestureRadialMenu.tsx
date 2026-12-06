import { useLayoutEffect, useRef, type CSSProperties } from 'react';
import { clsx } from 'clsx';
import { prefersReducedMotion } from '../lib/ui-geometry';
import {
  MOBILE_GESTURE_DIRECTION_VECTORS,
  MOBILE_GESTURE_GROUP_ORDER,
  MOBILE_GESTURE_GROUPS,
  MOBILE_GESTURE_OPTION_DIRECTIONS,
  MOBILE_GESTURE_QUIT_GROUP,
  RADIUS_LAYOUT,
  RADIUS_FADE_START,
  RADIUS_SELECT,
  translatedPoint,
  type MobileGestureConfirmation,
  type MobileGestureDirection,
  type MobileGestureOptionIndex,
  type MobileGesturePoint,
  type MobileGestureTrackingState,
} from '../lib/mobile-gesture-menu';

const QUIT_RADIUS = 78;
const GAP_CLUSTER = 2;
const ROOT_CHIP_HALF_HEIGHT = 9;
const ROOT_CHIP_HALF_WIDTH_ARROW = 11;
const ROOT_CLUSTER_AXIS_GAP = GAP_CLUSTER / 2;
const ROOT_SIDE_STACK_OFFSET = ROOT_CHIP_HALF_HEIGHT + ROOT_CLUSTER_AXIS_GAP;
const GAP_CARDINAL_RING = 12;
const ROOT_CARDINAL_X = RADIUS_SELECT + ROOT_CHIP_HALF_WIDTH_ARROW + GAP_CARDINAL_RING;
const ROOT_CARDINAL_Y = RADIUS_SELECT + ROOT_CHIP_HALF_HEIGHT + GAP_CARDINAL_RING;
const ROOT_LABEL_CENTER_X = 0;
const ROOT_LABEL_SIDE_CENTER_Y = 0;
const COMPLETE_SCALE = 2.4;
const SELECT_TICK_INSET = 5;
const SELECT_TICK_OUTSET = 6;
const ROOT_DIAGONAL_CORNER_RADIUS = RADIUS_SELECT + SELECT_TICK_OUTSET + GAP_CARDINAL_RING * Math.SQRT1_2;
const MIN_CIRCLE_SCALE = 0.3;
// Label offsets are laid out around their anchor.
const ANCHOR: MobileGesturePoint = { x: 0, y: 0 };
// The rose's one curve. Its tweens move only transform and opacity, and under
// reduced motion only the fades remain.
const ROSE_EASE = 'ease-[cubic-bezier(0.22,1,0.36,1)]';
const ROSE_TWEEN = `transition-[transform,opacity] ${ROSE_EASE} motion-reduce:transition-opacity`;

const ROOT_CARDINAL_ANCHORS: Partial<Record<MobileGestureDirection, MobileGesturePoint>> = {
  n: { x: ROOT_LABEL_CENTER_X, y: -ROOT_CARDINAL_Y },
  e: { x: ROOT_CARDINAL_X, y: ROOT_LABEL_SIDE_CENTER_Y },
  s: { x: ROOT_LABEL_CENTER_X, y: ROOT_CARDINAL_Y },
  w: { x: -ROOT_CARDINAL_X, y: ROOT_LABEL_SIDE_CENTER_Y },
};

type ChipPlacement =
  | 'center'
  | 'left'
  | 'right'
  | 'topLeft'
  | 'topRight'
  | 'bottomLeft'
  | 'bottomRight';

const ROOT_DIAGONAL_LAYOUT: Partial<Record<
  MobileGestureDirection,
  {
    centerPlacement: ChipPlacement;
    centerHalfWidth: number;
    secondarySideSign: 1 | -1;
  }
>> = {
  ne: {
    centerPlacement: 'bottomLeft',
    centerHalfWidth: 35,
    secondarySideSign: 1,
  },
  se: {
    centerPlacement: 'topLeft',
    centerHalfWidth: 23,
    secondarySideSign: 1,
  },
  sw: {
    centerPlacement: 'topRight',
    centerHalfWidth: 17,
    secondarySideSign: -1,
  },
  nw: {
    centerPlacement: 'bottomRight',
    centerHalfWidth: 17,
    secondarySideSign: -1,
  },
};

const SELECT_TICK_DIRECTIONS: MobileGestureDirection[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];

function translateForPlacement(placement: ChipPlacement): string {
  switch (placement) {
    case 'left':
      return 'translate(-100%, -50%)';
    case 'right':
      return 'translate(0, -50%)';
    case 'topLeft':
      return 'translate(0, 0)';
    case 'topRight':
      return 'translate(-100%, 0)';
    case 'bottomLeft':
      return 'translate(0, -100%)';
    case 'bottomRight':
      return 'translate(-100%, -100%)';
    case 'center':
      return 'translate(-50%, -50%)';
  }
}

/** A label at `anchor`, which tracks the finger untweened (`translate` is not
 *  in `ROSE_TWEEN`), plus its eased offset, placement, and scale: one function
 *  list in every state, so each function interpolates on its own. */
function chipStyle(
  anchor: MobileGesturePoint,
  offset: MobileGesturePoint,
  scale: number,
  placement: ChipPlacement,
  opacity: number,
): CSSProperties {
  return {
    translate: `${anchor.x}px ${anchor.y}px`,
    transform: `translate(${offset.x}px, ${offset.y}px) ${translateForPlacement(placement)} scale(${scale})`,
    opacity,
  };
}

function offsetBy(point: MobileGesturePoint, from: MobileGesturePoint): MobileGesturePoint {
  return { x: point.x - from.x, y: point.y - from.y };
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function rootGroupOpacity(state: ActiveGestureState, direction: MobileGestureDirection): number {
  if (state.phase !== 'root') return 1;
  const dx = state.currentPoint.x - state.origin.x;
  const dy = state.currentPoint.y - state.origin.y;
  const dragDistance = Math.hypot(dx, dy);
  if (dragDistance <= RADIUS_FADE_START) return 1;
  const dragHat = {
    x: dx / RADIUS_SELECT,
    y: dy / RADIUS_SELECT,
  };
  const unitToGroup = MOBILE_GESTURE_DIRECTION_VECTORS[direction];
  const targetOpacity = clamp01(0.75 + dragHat.x * unitToGroup.x + dragHat.y * unitToGroup.y);
  const fadeProgress = clamp01((dragDistance - RADIUS_FADE_START) / (RADIUS_SELECT - RADIUS_FADE_START));
  return 1 + (targetOpacity - 1) * fadeProgress;
}

function centerFromPlacedCorner(
  corner: MobileGesturePoint,
  placement: ChipPlacement,
  halfWidth: number,
): MobileGesturePoint {
  switch (placement) {
    case 'topLeft':
      return { x: corner.x + halfWidth, y: corner.y + ROOT_CHIP_HALF_HEIGHT };
    case 'topRight':
      return { x: corner.x - halfWidth, y: corner.y + ROOT_CHIP_HALF_HEIGHT };
    case 'bottomLeft':
      return { x: corner.x + halfWidth, y: corner.y - ROOT_CHIP_HALF_HEIGHT };
    case 'bottomRight':
      return { x: corner.x - halfWidth, y: corner.y - ROOT_CHIP_HALF_HEIGHT };
    default:
      return corner;
  }
}

function directionPoint(
  direction: MobileGestureDirection,
  center: { x: number; y: number },
  radius: number,
): { x: number; y: number } {
  const vector = MOBILE_GESTURE_DIRECTION_VECTORS[direction];
  return {
    x: center.x + vector.x * radius,
    y: center.y + vector.y * radius,
  };
}

type ActiveGestureState = Exclude<MobileGestureTrackingState, { phase: 'idle' }>;

function activeRootDirection(state: ActiveGestureState): MobileGestureDirection | undefined {
  switch (state.phase) {
    case 'root': return state.highlightedDirection;
    case 'options':
    case 'complete': return state.selectedDirection;
    case 'quit': return state.parentDirection;
  }
}

function activeTickDirection(state: ActiveGestureState): MobileGestureDirection | undefined {
  switch (state.phase) {
    case 'root':
      return state.highlightedDirection;
    case 'options':
      return state.candidate?.direction
        ?? (state.highlightedOptionIndex !== undefined
          ? MOBILE_GESTURE_OPTION_DIRECTIONS[state.selectedDirection][state.highlightedOptionIndex]
          : undefined);
    case 'quit':
      return state.candidate?.direction
        ?? (state.highlightedOptionIndex !== undefined
          ? MOBILE_GESTURE_OPTION_DIRECTIONS[state.baseDirection][state.highlightedOptionIndex]
          : undefined);
    case 'complete':
      return state.candidate.direction;
  }
}

function OptionChip({
  label,
  active,
}: {
  label: string;
  active: boolean;
}) {
  return (
    <div
      className={clsx(
        'rounded px-2 py-1 font-mono text-[10px] leading-none transition-colors',
        active
          ? 'bg-header-active-bg text-header-active-fg shadow-[inset_0_0_0_1px_var(--color-focus-ring),0_8px_28px_rgba(0,0,0,0.35)]'
          : 'bg-header-inactive-bg text-header-inactive-fg shadow-[0_3px_12px_rgba(0,0,0,0.12)]',
      )}
    >
      {label}
    </div>
  );
}

/** Pack root chips as a square keypad. Cardinal centers sit one
 * `GAP_CARDINAL_RING` beyond the select circle. Each diagonal's first option
 * anchors its inward corner at that same horizontal/vertical gap: SE top-left,
 * NE bottom-left, SW top-right, NW bottom-right. Its secondaries are stacked
 * above/below at `GAP_CLUSTER` to the right for NE/SE and left for NW/SW.
 * `ROOT_DIAGONAL_CORNER_RADIUS` scales the diagonal gap, rather than treating
 * the root chips as exploded circular option anchors. The square pack is what
 * fits eight groups and their secondaries in a phone-width pane with room for
 * `Backspace`; anchoring them on the exploded-option circle overlaps the long
 * labels.
 */
function rootOptionLayout(
  direction: MobileGestureDirection,
  index: number,
  center: { x: number; y: number },
): { point: MobileGesturePoint; placement: ChipPlacement } {
  const optionIndex = index as MobileGestureOptionIndex;
  const cardinalAnchor = ROOT_CARDINAL_ANCHORS[direction];
  // A cardinal group has one option, its arrow, at the anchor.
  if (cardinalAnchor) {
    return { point: { x: center.x + cardinalAnchor.x, y: center.y + cardinalAnchor.y }, placement: 'center' };
  }
  const diagonalLayout = ROOT_DIAGONAL_LAYOUT[direction];
  const vector = MOBILE_GESTURE_DIRECTION_VECTORS[direction];
  const corner = {
    x: center.x + vector.x * ROOT_DIAGONAL_CORNER_RADIUS,
    y: center.y + vector.y * ROOT_DIAGONAL_CORNER_RADIUS,
  };
  if (!diagonalLayout || optionIndex === 0) {
    return { point: corner, placement: diagonalLayout?.centerPlacement ?? 'center' };
  }
  const centerPoint = centerFromPlacedCorner(
    corner,
    diagonalLayout.centerPlacement,
    diagonalLayout.centerHalfWidth,
  );
  return {
    point: {
      x: centerPoint.x + diagonalLayout.secondarySideSign * (diagonalLayout.centerHalfWidth + GAP_CLUSTER),
      y: centerPoint.y + (optionIndex === 1 ? -ROOT_SIDE_STACK_OFFSET : ROOT_SIDE_STACK_OFFSET),
    },
    placement: diagonalLayout.secondarySideSign === 1 ? 'right' : 'left',
  };
}

function circleTransform(
  state: ActiveGestureState,
  phaseDisplayOrigin: MobileGesturePoint,
): { scale: number; opacity: number; origin: MobileGesturePoint } {
  if (state.phase === 'complete') {
    // Collapse toward the chosen item.
    return {
      scale: 0,
      opacity: 0,
      origin: directionPoint(state.candidate.direction, phaseDisplayOrigin, RADIUS_SELECT),
    };
  }
  if (state.phase === 'options' || state.phase === 'quit') {
    // Collapsed while the drag keeps pushing in the opening direction (overshoot); once
    // it stops or turns toward an option, `expanded` latches and the compass stays full
    // size until the final selection.
    return {
      scale: state.expanded ? 1 : MIN_CIRCLE_SCALE,
      opacity: 1,
      origin: phaseDisplayOrigin,
    };
  }
  return { scale: 1, opacity: 1, origin: phaseDisplayOrigin };
}

/** Each gesture mounts its own rose (the host keys it), so the entrance plays
 *  per press and a new press never inherits the last one's exit. */
export function MobileGestureRadialMenu({ state }: { state: MobileGestureTrackingState }) {
  const roseRef = useRef<HTMLDivElement>(null);
  const shown = state.phase !== 'idle';
  // Enter as a transition from a start style resolved before the first paint,
  // so a flick that changes everything mid-entrance retargets it instead of
  // cutting it off. Not `@starting-style`: Pocket supports iOS 17, which gained
  // it only in 17.5.
  useLayoutEffect(() => {
    const rose = roseRef.current;
    if (!rose) return;
    rose.style.opacity = '0';
    rose.style.scale = '0.95';
    void rose.offsetWidth;
    rose.style.opacity = '';
    rose.style.scale = '';
  }, [shown]);
  if (state.phase === 'idle') return null;

  // Reduced motion: nothing scales, so a selection is a fade in place.
  const reduceMotion = prefersReducedMotion();
  const directRootComplete = state.phase === 'complete' && state.candidate.phase === 'root';
  const phaseOrigin = state.phase === 'root' || directRootComplete ? state.origin : state.optionOrigin;
  const phaseDisplayOrigin = state.phase === 'root' || directRootComplete ? state.displayOrigin : state.displayOptionOrigin;
  const currentDisplayPoint = translatedPoint(phaseDisplayOrigin, phaseOrigin, state.currentPoint);
  const circle = circleTransform(state, phaseDisplayOrigin);
  // Where this phase's options opened, from the rose's center. Overshoot moves
  // them on from there, and they follow it 1:1: only their own moves ease.
  const entryOffset = offsetBy(
    state.phase === 'root' ? state.displayOrigin : state.displayOptionEntry,
    state.displayOrigin,
  );
  const rootDirection = activeRootDirection(state);
  const tickDirection = activeTickDirection(state);
  const selectTicks = SELECT_TICK_DIRECTIONS.map((direction) => {
    const vector = MOBILE_GESTURE_DIRECTION_VECTORS[direction];
    const active = tickDirection === direction;
    return (
      <line
        key={direction}
        x1={phaseDisplayOrigin.x + vector.x * (RADIUS_SELECT - SELECT_TICK_INSET)}
        y1={phaseDisplayOrigin.y + vector.y * (RADIUS_SELECT - SELECT_TICK_INSET)}
        x2={phaseDisplayOrigin.x + vector.x * (RADIUS_SELECT + SELECT_TICK_OUTSET)}
        y2={phaseDisplayOrigin.y + vector.y * (RADIUS_SELECT + SELECT_TICK_OUTSET)}
        stroke="var(--color-focus-ring)"
        strokeOpacity="1"
        strokeWidth={active ? '2' : '1.25'}
        strokeLinecap="round"
      />
    );
  });
  const rootOptions = MOBILE_GESTURE_GROUP_ORDER.flatMap((direction) => {
    const group = MOBILE_GESTURE_GROUPS[direction];
    return group.options.map((option, index) => {
      const optionIndex = index as MobileGestureOptionIndex;
      const isCompletingRootOption = state.phase === 'complete'
        && state.selectedDirection === direction
        && state.candidate.optionIndex === optionIndex
        && (
          state.candidate.phase === 'root'
          || state.candidate.phase === 'options'
        );
      const isSelectedGroup = (
        state.phase === 'options'
        || (state.phase === 'complete' && state.candidate.phase === 'options')
      ) && state.selectedDirection === direction;
      const layout = isSelectedGroup
        ? {
            point: directionPoint(
              MOBILE_GESTURE_OPTION_DIRECTIONS[direction][optionIndex],
              entryOffset,
              RADIUS_LAYOUT,
            ),
            placement: 'center' as ChipPlacement,
          }
        : rootOptionLayout(direction, index, ANCHOR);
      const active = state.phase === 'root'
        ? rootDirection === direction
        : isCompletingRootOption || (isSelectedGroup && state.phase === 'options' && (
          state.highlightedOptionIndex === optionIndex
          || state.candidate?.optionIndex === optionIndex
        ));
      const faded = state.phase === 'quit'
        || (state.phase === 'options' && !isSelectedGroup)
        || state.phase === 'complete';
      const targetOpacity = faded ? 0 : rootGroupOpacity(state, direction);
      return (
        // One element per root label for the whole gesture: the chosen group's
        // labels tween from root to exploded positions, never fade out and get
        // replaced by newly spawned ones.
        <div
          key={`${direction}-${index}`}
          className={clsx('absolute left-0 top-0', ROSE_TWEEN, state.phase === 'complete' ? 'duration-200' : 'duration-150')}
          style={chipStyle(
            isSelectedGroup ? offsetBy(phaseDisplayOrigin, entryOffset) : state.displayOrigin,
            layout.point,
            isCompletingRootOption && !reduceMotion ? COMPLETE_SCALE : 1,
            layout.placement,
            targetOpacity,
          )}
        >
          <OptionChip label={option.label} active={active} />
        </div>
      );
    });
  });
  const quitOptions = (() => {
    if (state.phase !== 'quit' && !(state.phase === 'complete' && state.candidate.phase === 'quit')) return null;
    const directions = MOBILE_GESTURE_OPTION_DIRECTIONS[
      state.phase === 'quit' ? state.baseDirection : state.candidate.groupDirection
    ];
    const highlightedOptionIndex = state.phase === 'quit' ? state.highlightedOptionIndex : undefined;
    const candidateOptionIndex = state.phase === 'quit' ? state.candidate?.optionIndex : state.candidate.optionIndex;

    return MOBILE_GESTURE_QUIT_GROUP.options.map((option, index) => {
      const optionIndex = index as MobileGestureOptionIndex;
      const direction = directions[optionIndex];
      const isCompletingQuitOption = state.phase === 'complete'
        && state.candidate.phase === 'quit'
        && candidateOptionIndex === optionIndex;
      return (
        <div
          key={`${direction}-${option.label}`}
          className={clsx('absolute left-0 top-0', ROSE_TWEEN, state.phase === 'complete' ? 'duration-200' : 'duration-150')}
          style={chipStyle(
            phaseDisplayOrigin,
            directionPoint(direction, ANCHOR, QUIT_RADIUS),
            isCompletingQuitOption && !reduceMotion ? COMPLETE_SCALE : 1,
            'center',
            state.phase === 'complete' ? 0 : 1,
          )}
        >
          <OptionChip
            label={option.label}
            active={highlightedOptionIndex === optionIndex || candidateOptionIndex === optionIndex}
          />
        </div>
      );
    });
  })();

  return (
    <div
      ref={roseRef}
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 z-20 overflow-hidden transition-[opacity,scale] duration-150 ${ROSE_EASE} motion-reduce:transition-opacity`}
      style={{ transformOrigin: `${state.displayOrigin.x}px ${state.displayOrigin.y}px` }}
    >
      <svg className="absolute inset-0 h-full w-full">
        {/* The guide runs in the offset copy, from the display origin to the
            translated touch point — never under the thumb. */}
        <line
          x1={phaseDisplayOrigin.x}
          y1={phaseDisplayOrigin.y}
          x2={currentDisplayPoint.x}
          y2={currentDisplayPoint.y}
          stroke="var(--color-focus-ring)"
          strokeOpacity={state.phase === 'complete' ? 0 : 1}
          strokeWidth="2"
          strokeLinecap="round"
          className={`transition-[stroke-opacity] duration-200 ${ROSE_EASE}`}
        />
        <g
          className={clsx(ROSE_TWEEN, state.phase === 'complete' ? 'duration-200' : 'duration-150')}
          style={{
            transformBox: 'view-box',
            transformOrigin: `${circle.origin.x}px ${circle.origin.y}px`,
            transform: `scale(${reduceMotion ? 1 : circle.scale})`,
            opacity: circle.opacity,
          }}
        >
          <circle
            cx={phaseDisplayOrigin.x}
            cy={phaseDisplayOrigin.y}
            r={RADIUS_SELECT}
            fill="none"
            stroke="var(--color-focus-ring)"
            strokeOpacity="1"
            strokeWidth="1.5"
          />
          {selectTicks}
          <circle
            cx={phaseDisplayOrigin.x}
            cy={phaseDisplayOrigin.y}
            r="2.5"
            fill="var(--color-terminal-bg)"
            stroke="var(--color-focus-ring)"
            strokeWidth="1.5"
          />
        </g>
      </svg>

      {rootOptions}
      {quitOptions}
    </div>
  );
}

export function MobileGestureConfirmDialog({
  confirmation,
  onCancel,
  onConfirm,
}: {
  confirmation: MobileGestureConfirmation;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const copy = confirmation === 'ctrlC'
    ? {
        title: 'Send ⌃C?',
        body: 'Interrupt the running terminal app.',
        action: 'Send ⌃C',
      }
    : {
        title: 'Paste?',
        body: 'Read the clipboard and paste into this pane.',
        action: 'Paste',
      };

  return (
    // A press outside the panel cancels and does nothing else: the marker keeps
    // the host from also opening a rose under it.
    <div
      data-mobile-gesture-dialog
      className="absolute inset-0 z-30 grid place-items-center bg-app-bg/55 px-6"
      onPointerDown={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={copy.title}
        className="pointer-events-auto w-full max-w-64 rounded border border-border bg-surface-raised p-3 font-mono text-foreground shadow-[0_16px_48px_rgba(0,0,0,0.45)]"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="text-sm font-semibold">{copy.title}</div>
        <div className="mt-1 text-xs leading-snug text-muted">{copy.body}</div>
        <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
          <button
            type="button"
            onClick={onCancel}
            className="rounded border border-border px-2 py-1.5 text-muted transition-colors hover:bg-header-inactive-bg hover:text-foreground focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-ring"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded bg-header-active-bg px-2 py-1.5 text-header-active-fg transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-ring"
          >
            {copy.action}
          </button>
        </div>
      </div>
    </div>
  );
}
