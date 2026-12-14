import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  TERMINAL_BORDER_RADIUS_PX,
  TERMINAL_TOP_RADIUS_CLASS,
  TERMINAL_BOTTOM_RADIUS_CLASS,
  TERMINAL_SELECTION_BORDER_RADIUS,
  PANE_GUTTER_PX,
  SELECTION_RING_INFLATE_PX,
  PANE_SELECTION_RING_RADIUS_PX,
  FOCUS_MOTION_MS,
  MOTION_EASE,
  MOTION_MS,
  MODAL_OVERLAY_INSET,
  OVERLAY_MAX_HEIGHT,
  OVERLAY_MAX_HEIGHT_CSS,
  OVERLAY_MAX_HEIGHT_VAR,
} from './design';
import { OVERLAY_VIEWPORT_MARGIN_PX } from '../lib/ui-geometry';
import { cubicBezier, LATH_EASING } from '../lib/lath/animator';
import { PREVIEW_REVEAL_MS } from '../lib/preview-transition-store';

// The terminal radius is consumed by SVG path math (px), Tailwind classes,
// and inline border-radius styles. They are all derived from one source —
// these checks fail loudly if a future edit decouples them.
describe('terminal radius constants', () => {
  it('px and rem agree (1rem = 16px)', () => {
    const remFromString = parseFloat(TERMINAL_SELECTION_BORDER_RADIUS);
    expect(TERMINAL_BORDER_RADIUS_PX).toBe(remFromString * 16);
  });

  it('top/bottom Tailwind classes use the same radius step', () => {
    const topStep = TERMINAL_TOP_RADIUS_CLASS.replace('rounded-t-', '');
    const bottomStep = TERMINAL_BOTTOM_RADIUS_CLASS.replace('rounded-b-', '');
    expect(topStep).toBe(bottomStep);
  });

  // Concentric-corners rule: the pane focus ring draws SELECTION_RING_INFLATE_PX
  // outside the pane edge, so its radius must be the pane radius plus that
  // offset — nested corners share a center; the inner radius never tightens.
  it('pane focus ring radius is concentric with the pane corner', () => {
    expect(PANE_SELECTION_RING_RADIUS_PX).toBe(TERMINAL_BORDER_RADIUS_PX + SELECTION_RING_INFLATE_PX);
  });

  // The 1px passthrough border draws just inside the inflated rect, spanning
  // [INFLATE-1, INFLATE] from the pane edge. Centering it in the gutter needs
  // its middle (INFLATE - 0.5) on the gutter's centerline — which only lands
  // on whole pixels because the gutter is odd.
  it('pane focus ring is centered in the gutter, on whole pixels', () => {
    expect(SELECTION_RING_INFLATE_PX - 0.5).toBe(PANE_GUTTER_PX / 2);
    expect(PANE_GUTTER_PX % 2).toBe(1);
    expect(Number.isInteger(SELECTION_RING_INFLATE_PX)).toBe(true);
  });
});

// Tailwind scans source statically, so the viewport caps
// are hand-written literals. These tie them back to the constants they are
// derived from — `clampOverlayPosition`'s margin, and the modal overlay's own
// inset — so a change to either can't silently leave the cap behind.
describe('viewport-bounded overlay caps', () => {
  it('the popover cap matches clampOverlayPosition\'s viewport margin', () => {
    expect(OVERLAY_VIEWPORT_MARGIN_PX).toBe(12);
    expect(OVERLAY_MAX_HEIGHT.popover).toContain(`calc(100dvh-${OVERLAY_VIEWPORT_MARGIN_PX * 2}px)`);
  });

  it('the inline popover cap says the same thing as the class', () => {
    // Two spellings of one cap: Tailwind needs a whole literal, an inline style
    // does not. Only the class is hand-written, so pin it against the assembled
    // value rather than re-spelling the assembly.
    expect(OVERLAY_MAX_HEIGHT.popover).toBe(
      `max-h-[${OVERLAY_MAX_HEIGHT_CSS.popover.replaceAll(' ', '')}]`,
    );
  });

  it('the modal cap matches the overlay inset it sits inside', () => {
    // `py-6` is 1.5rem a side, so the surface gives up 3rem of viewport.
    expect(MODAL_OVERLAY_INSET).toContain('py-6');
    expect(OVERLAY_MAX_HEIGHT.modal).toContain('calc(100dvh-3rem)');
  });

  it('each cap is overridable through its own custom property', () => {
    // The escape hatch stories use to snapshot the short-viewport layout. One
    // property per kind: the popover renders *inside* the modal surface in the
    // Settings dialog, and custom properties inherit, so a shared knob would
    // cap the dialog whenever a caller narrowed the dropdown.
    expect(OVERLAY_MAX_HEIGHT.modal).toContain(`var(${OVERLAY_MAX_HEIGHT_VAR.modal},`);
    expect(OVERLAY_MAX_HEIGHT.popover).toContain(`var(${OVERLAY_MAX_HEIGHT_VAR.popover},`);
    expect(OVERLAY_MAX_HEIGHT_VAR.modal).not.toBe(OVERLAY_MAX_HEIGHT_VAR.popover);
  });
});

// The motion tokens are spelled four times: `--motion-*` in wall.css (plain CSS
// for hosts without Tailwind), Tailwind's transition defaults in theme.css and
// site.css, and MOTION_MS / LATH_EASING for JS. These hold them to one another.
describe('motion tokens', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const wall = read('../wall.css');
  const theme = read('../theme.css');
  const site = read('../site/site.css');
  const value = (css: string, prop: string) => css.match(new RegExp(`${prop}: ([^;]+);`))?.[1];

  it('MOTION_MS is wall.css\'s duration scale and the default transition duration', () => {
    const durations = Object.fromEntries([...wall.matchAll(/--motion-(\w+): (\d+)ms;/g)].map(([, k, ms]) => [k, Number(ms)]));
    expect(durations).toEqual(MOTION_MS);
    expect(value(theme, '--default-transition-duration')).toBe(`${MOTION_MS.fast}ms`);
    expect(FOCUS_MOTION_MS).toBe(MOTION_MS.fast);
    expect(PREVIEW_REVEAL_MS).toBe(MOTION_MS.fast);
  });

  it('one ease-out curve in CSS and JS', () => {
    const curve = value(wall, '--motion-ease-out');
    expect(value(theme, '--ease-out')).toBe(curve);
    expect(value(theme, '--default-transition-timing-function')).toBe(curve);
    expect(value(site, '--default-transition-timing-function')).toBe(curve);
    const [x1, y1, x2, y2] = curve!.match(/[\d.]+/g)!.map(Number);
    const css = cubicBezier(x1, y1, x2, y2);
    for (const t of [0.1, 0.3, 0.5, 0.8]) expect(LATH_EASING(t)).toBeCloseTo(css(t), 6);
  });

  it('theme.css and MOTION_EASE curves are wall.css\'s', () => {
    const curves = [...wall.matchAll(/--motion-ease-[\w-]+: ([^;]+);/g)].map(([, curve]) => curve);
    expect(MOTION_EASE).toEqual({ out: value(wall, '--motion-ease-out'), in: value(wall, '--motion-ease-in') });
    for (const [curve] of theme.matchAll(/cubic-bezier\([^)]*\)/g)) expect(curves).toContain(curve);
  });
});
