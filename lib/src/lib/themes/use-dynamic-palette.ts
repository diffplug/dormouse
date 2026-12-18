import { useEffect } from 'react';
import { computeDynamicPalette, type DynamicPaletteVars } from './dynamic-palette';
import { createRefCount } from '../ref-count';

const PUBLISHED_VARS: ReadonlyArray<keyof DynamicPaletteVars> = [
  '--color-door-bg',
  '--color-door-fg',
  '--color-focus-ring',
  '--color-alarm-vs-header-active',
  '--color-alarm-vs-header-inactive',
  '--color-alarm-vs-door',
  '--color-alarm-vs-terminal',
];

/**
 * Publish the derived palette onto `document.body` and keep it in step with the
 * theme.
 *
 * One publisher per DOCUMENT, not per caller: the observers and the CSS
 * variables are document-level, so N mounted Walls would each run their own
 * MutationObserver over the same body and the first teardown would remove the
 * variables the survivors still need. Reference counted, so the first caller
 * starts it and the last one removes the variables.
 */
function start(): () => void {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return () => {};

  const update = () => {
    const dynamicPalette = computeDynamicPalette(getComputedStyle(document.body), ctx);
    for (const [name, value] of Object.entries(dynamicPalette)) {
      // Compare with the live style, not a cache: hydration or another
      // publisher can remove a value we already wrote.
      if (document.body.style.getPropertyValue(name) !== value) document.body.style.setProperty(name, value);
    }
  };

  update();
  const mo = new MutationObserver(update);
  mo.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
  return () => {
    mo.disconnect();
    for (const name of PUBLISHED_VARS) document.body.style.removeProperty(name);
  };
}

const acquire = createRefCount({ onFirst: start });

export function useDynamicPalette(): void {
  useEffect(acquire, []);
}
