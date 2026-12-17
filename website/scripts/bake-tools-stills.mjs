#!/usr/bin/env node
/**
 * Bakes the /tools demo's stills, `website/src/assets/tools-stills/b<k>.webp`
 * and `b<k>-phone.webp`: the live window at each chapter boundary, which the
 * frames it is not on show (`website/src/components/rsi-demo/RsiDemo.tsx`), as
 * a desktop lays it out and as a phone does, so each frame's still matches the
 * window that takes its place. Nothing here poses the
 * demo: as a reader who asked for reduced motion, for whom a chapter jumps to
 * its end once its frame starts rising, it scrolls the page so frame k-1 has
 * risen and frame k has not, and waits for the window to arrive at boundary k.
 * No b0: the first frame's start is never shown.
 *
 *   pnpm dev:website                         # or `dor tool website`
 *   pnpm bake:tools                          # every still, from localhost:5173
 *   pnpm bake:tools --url https://dormouse.sh/tools
 *
 * Rebake whenever the tour (`rsi-tour.ts`), its chapters, or what the Wall
 * draws changes.
 */
import { createRequire } from 'node:module';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const { chromium } = createRequire(join(root, 'lib', 'package.json'))('playwright-core');

const OUT_DIR = join(root, 'website', 'src', 'assets', 'tools-stills');
/** Each layout the stills are baked at: a desktop wide enough for the
 *  frames' widest window, and a phone, on which the window lays out at its
 *  narrowest and scales down. */
const SIZES = [
  { suffix: '', viewport: { width: 1600, height: 1250 }, scale: 2 },
  { suffix: '-phone', viewport: { width: 390, height: 844 }, scale: 3 },
];
const QUALITY = 0.8;
const SETTLE_MS = 1_500;
const TIMEOUT_MS = 60_000;

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const url = flag('--url') ?? 'http://localhost:5173/tools';

async function bake(browser, { suffix, viewport, scale }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: scale, reducedMotion: 'reduce', colorScheme: 'dark' });
  // Terminals fall back to xterm's DOM renderer, as in `bake-guide-images.mjs`.
  await context.addInitScript(() => { delete window.WebGL2RenderingContext; });
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error(`page error: ${error.message}`));
  await page.goto(url, { waitUntil: 'networkidle' });
  const frames = await page.locator('#demo > section').count();
  for (let k = 1; k <= frames; k++) {
    // Frame k-1's window in the middle of the screen, the next one's still
    // below it; then a frame for the page to see it.
    await page.evaluate(async (k) => {
      const box = document.querySelectorAll('#demo > section > div:last-child')[k - 1].getBoundingClientRect();
      scrollTo({ top: box.top + box.height / 2 + scrollY - innerHeight / 2, behavior: 'instant' });
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    }, k);
    await page.waitForSelector(`[data-rsi-live][data-rsi-at="${k}"]:not(.invisible) [data-rsi-wall]:not([data-rsi-busy])`, { timeout: TIMEOUT_MS });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(SETTLE_MS);
    const box = await page.locator('[data-rsi-live] [data-demo-window]').boundingBox();
    if (!box) throw new Error(`b${k}: the window has no box`);
    // As WebP, which the page's own browser encodes, as the site's other stills are.
    const png = await page.screenshot({ clip: box });
    const webp = await page.evaluate(async ([data, quality]) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const canvas = new OffscreenCanvas(image.width, image.height);
      canvas.getContext('2d').drawImage(image, 0, 0);
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/webp', quality })).arrayBuffer());
      let text = '';
      for (const byte of bytes) text += String.fromCharCode(byte);
      return btoa(text);
    }, [png.toString('base64'), QUALITY]);
    const file = `b${k}${suffix}.webp`;
    writeFileSync(join(OUT_DIR, file), Buffer.from(webp, 'base64'));
    console.log(`${file}: ${Math.round(box.width * scale)}×${Math.round(box.height * scale)}, ${Math.round(statSync(join(OUT_DIR, file)).size / 1e3)} kB`);
  }
  await context.close();
}

mkdirSync(OUT_DIR, { recursive: true });
const browser = await chromium.launch();
try {
  for (const size of SIZES) await bake(browser, size);
} finally {
  await browser.close();
}
