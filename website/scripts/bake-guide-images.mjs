#!/usr/bin/env node
/**
 * Bakes the product guide's screenshots and its GIF, `vscode-ext/images/`, from
 * the homepage's own demos, so the Marketplace listing shows what the homepage
 * shows. `SHOTS` is the whole delta: which demo, held in which pose or played
 * through which loop, at what size. Nothing here draws anything of its own.
 *
 *   pnpm dev:website                         # or `dor tool website`
 *   pnpm bake:guide                          # every shot, from localhost:5173
 *   pnpm bake:guide --only pocket            # one shot
 *   pnpm bake:guide --url https://dormouse.sh/
 *
 * Each image is baked at the width a README column shows it at, so the guide
 * references it as plain Markdown, with no `width` to set (`README_COLUMN`).
 * A GIF takes `ffmpeg` and `gifsicle` on the PATH.
 *
 * Step 1 of `.claude/commands/rebake-vscode-page.md`, which owns the rest.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
/** Two passes of the longest loop, and the wait for the first to start. */
const LOOP_TIMEOUT_MS = 120_000;
/** Frames a second in a baked GIF: what the capture itself keeps up with at two device pixels per CSS pixel. */
const GIF_FPS = 15;
/** A GIF pixel is either there or not: one this opaque, of 255, is kept. Set
 *  above the phone's soft shadow, which would otherwise harden into a black
 *  blot; the antialiased edge of the phone itself survives. */
const GIF_ALPHA_THRESHOLD = 200;

/** The window around one of the homepage's scenes (`website/src/components/vscode-demo/scenes.ts`). */
const demoWindow = (page, scene) => page.locator('[data-demo-window]', { has: page.locator(`[data-demo-scene="${scene}"]`) });

/**
 * One entry per image:
 *
 * - `target`: the homepage element the image shows.
 * - `approach`: brings a demo that mounts only once it is near into view, so
 *   `target` can find it.
 * - `scale`: device pixels per CSS pixel. A demo the homepage draws smaller
 *   than `README_COLUMN` takes more, so its image is still two per column pixel.
 * - `reducedMotion`: load the page as a reader who asked for reduced motion
 *   would, where that is the pose wanted: the ports tour opens its first
 *   context and stays.
 * - `pose`: resolves once the demo shows what the image should.
 * - `loop`: record a GIF instead of one still: one pass of a demo whose script
 *   repeats, from one time the element `loop.endsWhenGone` selects leaves the
 *   target to the next. The first pass is skipped, since a demo may start it
 *   differently.
 * - `canvas`: capture a `README_COLUMN`-wide box centered on the target rather
 *   than the target alone, for a demo narrower than the column.
 */
const SHOTS = [
  {
    file: 'window.png',
    scale: 2,
    target: (page) => demoWindow(page, 'video'),
    pose: async (page, target) => {
      // The VS Code window shares its place with the standalone one, which a
      // carousel turns to; picking it shows it and stops the turning. The tab
      // is outside the target, so isolating the target has hidden it.
      await page.getByRole('tab', { name: 'VS Code', includeHidden: true }).dispatchEvent('click');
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
    approach: (page) => page.getByRole('heading', { name: 'Terminals that know their ports' }).scrollIntoViewIfNeeded(),
    target: (page) => demoWindow(page, 'ports'),
    pose: (page, target) => target.getByText('system browser').filter({ visible: true }).first().waitFor({ timeout: POSE_TIMEOUT_MS }),
  },
  {
    file: 'pocket.gif',
    scale: 2,
    canvas: true,
    target: (page) => page.locator('[role="img"][aria-label^="Dormouse Pocket on a phone"]'),
    // The script's last act is leaving the README it opened, for the agent's empty prompt.
    loop: { endsWhenGone: '[aria-label="A cheese wedge, turning"]' },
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

/** Runs one of the tools a GIF takes, saying what to install when it is missing. */
function tool(name, args) {
  try {
    return execFileSync(name, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`a GIF takes ${name} on the PATH (brew install ffmpeg gifsicle)`);
    throw new Error(`${name} failed: ${error.stderr?.toString().trim() || error.message}`);
  }
}

/**
 * Records one pass of `shot.loop` as `frames`, each `{ at, data }`: when it was
 * taken, on the wall clock, and its PNG in base64. Returns them with `until`,
 * when the pass ended.
 */
async function record(page, target, shot, clip) {
  // Each time the loop's sign leaves the target, on the wall clock the capture below also reads.
  const ends = [];
  await page.exposeFunction('bakeLoopEnded', (at) => { ends.push(at); });
  await target.evaluate((element, selector) => {
    let shown = false;
    const watch = () => {
      const now = element.querySelector(selector) !== null;
      if (shown && !now) window.bakeLoopEnded(performance.timeOrigin + performance.now());
      shown = now;
      requestAnimationFrame(watch);
    };
    watch();
  }, shot.loop.endsWhenGone);

  // Chrome's own capture, asked for speed: Playwright's screenshot keeps up with two thirds as many frames.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
  const region = { x: clip.x + scroll.x, y: clip.y + scroll.y, width: clip.width, height: clip.height, scale: shot.scale };
  const frames = [];
  const deadline = Date.now() + LOOP_TIMEOUT_MS;
  while (ends.length < 2) {
    if (Date.now() > deadline) throw new Error(`never played its loop twice: ${shot.loop.endsWhenGone} left ${ends.length} times`);
    const asked = Date.now();
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: region, optimizeForSpeed: true });
    frames.push({ at: (asked + Date.now()) / 2, data });
    // Until the first pass ends, only its last moments can belong to the second.
    if (!ends.length && frames.length > GIF_FPS * 2) frames.shift();
  }
  const [from, until] = ends;
  return { frames: frames.filter((frame) => frame.at >= from && frame.at < until), until };
}

/** Writes `frames` to `path` as a looping GIF, each shown for as long as it was on screen. */
function encodeGif({ frames, until }, path) {
  const dir = mkdtempSync(join(tmpdir(), 'bake-guide-'));
  try {
    const list = frames.map((frame, index) => {
      const file = join(dir, `${String(index).padStart(5, '0')}.png`);
      writeFileSync(file, Buffer.from(frame.data, 'base64'));
      const seconds = ((frames[index + 1]?.at ?? until) - frame.at) / 1_000;
      return `file '${file}'\nduration ${seconds.toFixed(4)}\n`;
    });
    const listFile = join(dir, 'frames.txt');
    writeFileSync(listFile, list.join(''));
    // One palette for the whole loop, and no dither: the demo is flat color, which dither only speckles.
    const filter = `fps=${GIF_FPS},split[a][b];[a]palettegen=reserve_transparent=1:stats_mode=full[p];[b][p]paletteuse=dither=none:alpha_threshold=${GIF_ALPHA_THRESHOLD}`;
    const raw = join(dir, 'raw.gif');
    tool('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-vf', filter, '-loop', '0', raw]);
    // ffmpeg writes every frame whole; gifsicle keeps only what changed between them, a file a tenth the size.
    tool('gifsicle', ['--no-warnings', '-O3', raw, '-o', path]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function bake(browser, url, shot) {
  if (shot.loop) for (const name of ['ffmpeg', 'gifsicle']) tool(name, [name === 'ffmpeg' ? '-version' : '--version']);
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
    await shot.approach?.(page);
    const target = shot.target(page);
    await target.waitFor({ state: 'attached', timeout: POSE_TIMEOUT_MS });
    await target.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    // The homepage lays itself out again as it scrolls: let that land before anything is measured.
    await page.waitForTimeout(SETTLE_MS);
    await target.evaluate(isolate);
    await page.evaluate(() => document.fonts.ready);
    if (shot.pose) {
      await shot.pose(page, target);
      await page.waitForTimeout(SETTLE_MS);
    }
    const box = await target.boundingBox();
    if (!box) throw new Error('the target has no box');
    const clip = shot.canvas
      ? { x: box.x + box.width / 2 - README_COLUMN / 2, y: box.y - 16, width: README_COLUMN, height: box.height + 72 }
      : box;
    const path = join(OUT_DIR, shot.file);
    const size = `${Math.round(clip.width * shot.scale)}×${Math.round(clip.height * shot.scale)}`;
    if (!shot.loop) {
      await page.screenshot({ path, clip, omitBackground: true });
      console.log(`${shot.file}: ${size}`);
      return;
    }
    const pass = await record(page, target, shot, clip);
    const width = Buffer.from(pass.frames[0]?.data ?? '', 'base64').readUInt32BE(16);
    if (width !== Math.round(clip.width * shot.scale)) throw new Error(`its frames are ${width} wide, not ${size}`);
    encodeGif(pass, path);
    const seconds = (pass.until - pass.frames[0].at) / 1_000;
    console.log(`${shot.file}: ${size}, ${seconds.toFixed(1)}s, ${pass.frames.length} frames captured, ${(statSync(path).size / 1e6).toFixed(1)} MB`);
  } finally {
    await context.close();
  }
}

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const url = flag('--url') ?? 'http://localhost:5173/';
const only = flag('--only')?.split(',');
const shots = only ? SHOTS.filter((shot) => only.includes(shot.file) || only.includes(shot.file.replace(/\.\w+$/, ''))) : SHOTS;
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
