#!/usr/bin/env node
/**
 * Bakes the product guide's screenshots, `vscode-ext/images/*.png`, from the
 * homepage's own demos, so the Marketplace listing shows what the homepage
 * shows. `SHOTS` is the whole delta: which demo, held in which pose, at what
 * size. Nothing here draws anything of its own.
 *
 *   pnpm dev:website                         # or `dor tool website`
 *   pnpm bake:guide                          # every shot, from localhost:5173
 *   pnpm bake:guide --only pocket            # one shot
 *   pnpm bake:guide --url https://dormouse.sh/
 *
 * Each image is baked at the width a README column shows it at, so the guide
 * references it as plain Markdown, with no `width` to set (`README_COLUMN`).
 *
 * Step 1 of `.claude/commands/rebake-vscode-page.md`, which owns the rest.
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const { chromium } = createRequire(join(root, 'lib', 'package.json'))('playwright-core');

const OUT_DIR = join(root, 'vscode-ext', 'images');
/** CSS pixels across the widest README column the guide is read in (GitHub,
 *  the Marketplace, Open VSX): every image is baked this wide or wider, at two
 *  device pixels or more per column pixel, so none needs a `width`. */
const README_COLUMN = 976;
/** Wide enough that the widest canvas fits either side of the homepage's left column. */
const VIEWPORT = { width: 1680, height: 1100 };
const SETTLE_MS = 1_500;
const POSE_TIMEOUT_MS = 60_000;

/** The window around one of the homepage's scenes (`website/src/components/vscode-demo/scenes.ts`). */
const demoWindow = (page, scene) => page.locator('[data-demo-window]', { has: page.locator(`[data-demo-scene="${scene}"]`) });

/**
 * Which of `texts` the reader can see inside `target`, each as an element's
 * whole text. Playwright's own visibility passes a faded-out element, and the
 * radial menu keeps every chip mounted, fading in the ones a gesture offers.
 */
const seen = (target, texts) => target.evaluate((element, wanted) => {
  const shown = new Set();
  for (const node of element.querySelectorAll('*')) {
    const text = node.textContent?.trim();
    if (!text || !wanted.includes(text) || shown.has(text)) continue;
    const box = node.getBoundingClientRect();
    if (box.width && box.height && node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) shown.add(text);
  }
  return [...shown];
}, texts);

/** Polls until the reader sees every one of `present` and none of `absent`. */
async function waitUntilSeen(page, target, present, absent = []) {
  const deadline = Date.now() + POSE_TIMEOUT_MS;
  for (;;) {
    const shown = await seen(target, [...present, ...absent]);
    if (present.every((text) => shown.includes(text)) && !absent.some((text) => shown.includes(text))) return;
    if (Date.now() > deadline) throw new Error(`never showed ${present.join(', ')}${absent.length ? ` without ${absent.join(', ')}` : ''}`);
    await page.waitForTimeout(40);
  }
}

/** The radial menu on the answer a second gesture offers: `y` and the two Enters, and not the first gesture's keys. */
const RADIAL_ANSWER = { present: ['y', '⬆︎Enter'], absent: ['Esc'] };

/**
 * One entry per image:
 *
 * - `target`: the homepage element the image shows.
 * - `scale`: device pixels per CSS pixel. A demo the homepage draws smaller
 *   than `README_COLUMN` takes more, so its image is still two per column pixel.
 * - `reducedMotion`: load the page as a reader who asked for reduced motion
 *   would, where that is the pose wanted: the ports tour opens its first
 *   context and stays.
 * - `pose`: resolves once the demo shows what the image should. `holds`, if
 *   given, must still be true after the capture, or the shot is retaken: a
 *   pose a running script only passes through.
 * - `canvas`: capture a `README_COLUMN`-wide box centered on the target rather
 *   than the target alone, for a demo narrower than the column.
 */
const SHOTS = [
  {
    file: 'window.png',
    scale: 2,
    target: (page) => demoWindow(page, 'video'),
    pose: async (page, target) => {
      await target.getByText('Worked for', { exact: false }).filter({ visible: true }).first().waitFor({ timeout: POSE_TIMEOUT_MS });
      // The video pane's poster is YouTube's own page, fetched from the network: wait for it, and go on without it offline.
      const video = await target.locator('iframe').first().elementHandle({ timeout: POSE_TIMEOUT_MS }).then((frame) => frame.contentFrame());
      await video?.waitForLoadState('networkidle', { timeout: 20_000 })
        .catch(() => console.warn('window.png: the video pane did not finish loading; check its poster'));
    },
  },
  {
    file: 'ports.png',
    scale: 3.5,
    reducedMotion: true,
    target: (page) => demoWindow(page, 'ports'),
    pose: (page, target) => target.getByText('system browser').filter({ visible: true }).first().waitFor({ timeout: POSE_TIMEOUT_MS }),
  },
  {
    file: 'pocket.png',
    scale: 2,
    canvas: true,
    target: (page) => page.locator('[role="img"][aria-label^="Dormouse Pocket on a phone"]'),
    // The demo's script holds this for under a second, on its way to answering.
    pose: (page, target) => waitUntilSeen(page, target, RADIAL_ANSWER.present, RADIAL_ANSWER.absent),
    holds: async (page, target) => (await seen(target, RADIAL_ANSWER.present)).length === RADIAL_ANSWER.present.length,
  },
];

/**
 * Leaves `element` alone on a transparent page: every sibling up the tree is
 * hidden, in place so nothing reflows, and every ancestor's background cleared.
 * The homepage's black then never reaches a README read on white.
 */
function isolate(element) {
  for (let node = element; node && node !== document.documentElement; node = node.parentElement) {
    for (const sibling of node.parentElement?.children ?? []) {
      if (sibling !== node && sibling instanceof HTMLElement) sibling.style.visibility = 'hidden';
    }
    if (node !== element) node.style.background = 'transparent';
  }
  document.documentElement.style.background = 'transparent';
}

async function bake(browser, url, shot) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: shot.scale,
    reducedMotion: shot.reducedMotion ? 'reduce' : 'no-preference',
    colorScheme: 'dark',
  });
  // Terminals fall back to xterm's DOM renderer, which draws text as text: the
  // GPU path's canvas is at the mercy of the headless driver.
  await context.addInitScript(() => { delete window.WebGL2RenderingContext; });
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error(`${shot.file}: page error: ${error.message}`));
  try {
    await page.goto(url, { waitUntil: 'networkidle' });
    const target = shot.target(page);
    await target.waitFor({ state: 'attached', timeout: POSE_TIMEOUT_MS });
    const center = () => target.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await center();
    // The homepage lays itself out again as it scrolls: let that land before anything is measured.
    await page.waitForTimeout(SETTLE_MS);
    await target.evaluate(isolate);
    await page.evaluate(() => document.fonts.ready);
    for (let attempt = 1; ; attempt += 1) {
      await shot.pose(page, target);
      if (!shot.holds) await page.waitForTimeout(SETTLE_MS);
      const box = await target.boundingBox();
      if (!box) throw new Error('the target has no box');
      const clip = shot.canvas
        ? { x: box.x + box.width / 2 - README_COLUMN / 2, y: box.y - 16, width: README_COLUMN, height: box.height + 72 }
        : box;
      const path = join(OUT_DIR, shot.file);
      await page.screenshot({ path, clip, omitBackground: true });
      if (!shot.holds || await shot.holds(page, target)) {
        console.log(`${shot.file}: ${Math.round(clip.width * shot.scale)}×${Math.round(clip.height * shot.scale)}`);
        return;
      }
      if (attempt === 8) throw new Error('never caught its pose');
    }
  } finally {
    await context.close();
  }
}

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const url = flag('--url') ?? 'http://localhost:5173/';
const only = flag('--only')?.split(',').map((name) => (name.endsWith('.png') ? name : `${name}.png`));
const shots = only ? SHOTS.filter((shot) => only.includes(shot.file)) : SHOTS;
if (only && shots.length !== only.length) {
  console.error(`--only names ${only.join(', ')}; the shots are ${SHOTS.map((shot) => shot.file).join(', ')}`);
  process.exit(2);
}

mkdirSync(OUT_DIR, { recursive: true });
const browser = await chromium.launch();
let failed = 0;
try {
  for (const shot of shots) {
    await bake(browser, url, shot).catch((error) => {
      failed += 1;
      console.error(`${shot.file}: ${error.message}`);
    });
  }
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
