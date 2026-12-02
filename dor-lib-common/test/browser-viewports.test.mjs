import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultBrowserViewportConfig, matchingBrowserViewportPreset } from '../dist/browser-viewports.js';

test('a preset without a ratio names its size at whatever ratio the browser measured; one with a ratio needs it', () => {
  const config = defaultBrowserViewportConfig();
  config.viewports.retina = { width: 1280, height: 800, dpr: 2 };
  assert.equal(matchingBrowserViewportPreset(config, { mode: 'fixed', width: 1440, height: 900, dpr: 2 }), 'desktop');
  assert.equal(matchingBrowserViewportPreset(config, { mode: 'fixed', width: 1440, height: 900 }), 'desktop');
  // `laptop` shares the size; only `retina` sets the ratio, and it comes first only by its ratio.
  assert.equal(matchingBrowserViewportPreset(config, { mode: 'fixed', width: 1280, height: 800, dpr: 1 }), 'laptop');
  delete config.viewports.laptop;
  assert.equal(matchingBrowserViewportPreset(config, { mode: 'fixed', width: 1280, height: 800, dpr: 1 }), undefined);
  assert.equal(matchingBrowserViewportPreset(config, { mode: 'fixed', width: 1280, height: 800, dpr: 2 }), 'retina');
  assert.equal(matchingBrowserViewportPreset(config, { mode: 'pane-sync' }), undefined);
});
