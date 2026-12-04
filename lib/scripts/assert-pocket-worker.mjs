/**
 * Production assertions on the built Pocket app — the last step of
 * `build:pocket`, so an output that would fail on a phone fails here instead.
 * Two rules, each defending a claim made elsewhere that the bundler could break
 * silently:
 *
 * * **The worker** (`docs/specs/pocket-app.md` -> Installable web app).
 *   `registerPushServiceWorker` registers `/sw.js` classic, with no
 *   `type: 'module'`, from the scope root. A worker carrying module syntax, a
 *   dynamic-import loader, or a sibling chunk installs on nothing — and the
 *   failure is invisible from the desktop, because push is the one feature no
 *   developer machine exercises.
 * * **The shell** (`docs/specs/pocket-app.md` -> Deployment). The origin is
 *   served `script-src 'self'` with no nonce pipeline, which is only safe while
 *   the shell carries no inline script and loads nothing off-origin. Vite emits
 *   an inline module-preload polyfill for some builds, so this reads the real
 *   output rather than the source shell — and it lives here, in the build,
 *   because no test suite builds the app first.
 *
 * The shell rule also holds the one-time page (`docs/specs/one-time.md` ->
 * "Phone page"), whose policy is narrower still: scripts from its own
 * `/connect/assets/` alone. `--one-time` checks that shell and nothing else —
 * it has no worker — as the last step of `build:one-time`, and Hosted's
 * staging runs the same check on the copy it serves.
 *
 * Pure so `lib/src/remote/pocket-app/assert-pocket-worker.test.ts` can drive
 * both against fixtures; the CLI at the bottom is the build's entry point.
 */

import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The one name the registration hard-codes. */
export const WORKER_FILE = 'sw.js';

/**
 * A dynamic `import(...)`. Rollup emits one only when it kept a chunk boundary,
 * so this catches the loader and the split it implies in the same test.
 */
const DYNAMIC_IMPORT = /\bimport\s*\(/;

/**
 * A top-level `import` statement — the bare specifier form (`import 'x'`), the
 * namespace and named forms, and a default binding. Anchored on a statement
 * boundary, and a default binding needs whitespace after the keyword, so an
 * identifier that merely starts with `import` (a minified `async importKeys(`)
 * cannot match.
 */
const STATIC_IMPORT = /(?:^|[;}\s])import(?:\s*[*{'"]|\s+[A-Za-z_$])/;

/** A top-level `export` statement, in any of the forms Rollup emits. */
const STATIC_EXPORT = /(?:^|[;}\s])export\s*(?:[*{]|default\b|(?:var|let|const|function|class|async)\b)/;

/**
 * Check the built worker in `outDir`, throwing on the first violation.
 *
 * Returns the worker's byte length, so the build step can say what it approved.
 *
 * @param {string} outDir
 * @returns {number}
 */
export function assertPocketWorker(outDir) {
  let entries;
  try {
    entries = readdirSync(outDir, { withFileTypes: true });
  } catch {
    throw new Error(`${outDir} does not exist — run the Pocket app build first.`);
  }

  // Vite content-hashes everything it emits into `assets/`, so a script at the
  // root is either the worker or a chunk that escaped `inlineDynamicImports`.
  const rootScripts = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name)
    .sort();
  if (rootScripts.length !== 1 || rootScripts[0] !== WORKER_FILE) {
    throw new Error(
      `expected exactly one root script, ${WORKER_FILE}, in ${outDir}; found ` +
        `${rootScripts.length === 0 ? 'none' : rootScripts.join(', ')}. A second file here is ` +
        'a worker chunk, and a classic worker cannot load one.',
    );
  }

  const source = readFileSync(join(outDir, WORKER_FILE), 'utf8');
  for (const [pattern, what] of [
    [DYNAMIC_IMPORT, 'a dynamic import() loader'],
    [STATIC_IMPORT, 'a top-level import statement'],
    [STATIC_EXPORT, 'a top-level export statement'],
  ]) {
    const match = pattern.exec(source);
    if (match) {
      throw new Error(
        `${WORKER_FILE} contains ${what} (…${source.slice(Math.max(0, match.index - 40), match.index + 40)}…). ` +
          'It is registered as a classic worker, so module syntax would fail to install.',
      );
    }
  }
  return source.length;
}

/** The shell a build serves at a directory's root. */
export const SHELL_FILE = 'index.html';

/** Every `<script …>…</script>`, with its attributes and its body. */
const SCRIPT_TAG = /<script\b([^>]*)>([\s\S]*?)<\/script>/g;
/** The `src`/`href` of a tag, single- or double-quoted. */
const SRC_ATTRIBUTE = /\ssrc=["']([^"']*)["']/;
/** Every `<link …href="…">` — the stylesheet, the manifest, the icons. */
const LINK_HREF = /<link\b[^>]*\shref=["']([^"']*)["']/g;

/**
 * Whether a reference stays on the app's own origin.
 *
 * The bundle mounts at the origin root (Deployment), so a same-origin
 * reference is root-relative — **except** when a second slash follows, which
 * makes it authority-relative and resolves to another host entirely. A `base`
 * pointing at a CDN is the one input that makes this guard fire at all, and
 * that is the shape it takes.
 *
 * **A backslash is a slash here.** WHATWG folds `\` into `/` for special
 * schemes, so `/\cdn.example.com/x.js` resolves exactly where
 * `//cdn.example.com/x.js` does. Matching on the shape rather than on either
 * spelling is what closes both, and bare `/` still passes — the lookahead is
 * satisfied at end of input.
 */
function isSameOriginRef(value) {
  return /^\/(?![/\\])/.test(value);
}

/**
 * The path Hosted serves the one-time page under, a copy of
 * `ONE_TIME_PAGE_PATH` (this script runs with no build step to reach the
 * TypeScript source); `assert-pocket-worker.test.ts` pins the two equal.
 */
export const ONE_TIME_BASE = '/connect/';

/** Where the one-time page's policy lets scripts come from, and where everything else may. */
export const ONE_TIME_SHELL = { base: ONE_TIME_BASE, scriptBase: `${ONE_TIME_BASE}assets/` };

/**
 * Check the built shell in `outDir` against its origin's `script-src`,
 * throwing on the first violation. Returns how many scripts it approved.
 *
 * {@link isSameOriginRef} is the whole test at the root: anything else is
 * inline or off-origin, and the policy blocks both with no console error the
 * build would otherwise see. A page mounted under a path narrows it: every
 * script under `scriptBase`, every link under `base` — {@link ONE_TIME_SHELL}.
 *
 * @param {string} outDir
 * @param {{ base?: string, scriptBase?: string }} [bases]
 * @returns {number}
 */
export function assertPocketShell(outDir, { base = '/', scriptBase = base } = {}) {
  let html;
  try {
    html = readFileSync(join(outDir, SHELL_FILE), 'utf8');
  } catch {
    throw new Error(`${join(outDir, SHELL_FILE)} does not exist — run the Pocket app build first.`);
  }

  let scripts = 0;
  for (const [, attributes, body] of html.matchAll(SCRIPT_TAG)) {
    if (body.trim() !== '') {
      throw new Error(
        `${SHELL_FILE} carries an inline script (…${body.trim().slice(0, 60)}…). The Pocket ` +
          "origin is served `script-src 'self'` with no nonce, so it would never run.",
      );
    }
    const src = SRC_ATTRIBUTE.exec(attributes)?.[1];
    if (!src || !isSameOriginRef(src)) {
      throw new Error(
        `${SHELL_FILE} has a script that is not same-origin (<script${attributes}>). ` +
          "The Pocket origin is served `script-src 'self'`.",
      );
    }
    if (!src.startsWith(scriptBase)) {
      throw new Error(
        `${SHELL_FILE} has a script outside ${scriptBase} (${src}), where the page's ` +
          '`script-src` would refuse it.',
      );
    }
    scripts += 1;
  }
  for (const [, href] of html.matchAll(LINK_HREF)) {
    if (!isSameOriginRef(href)) {
      throw new Error(
        `${SHELL_FILE} links an off-origin resource (${href}). The Pocket origin is served ` +
          "`default-src 'self'`.",
      );
    }
    if (!href.startsWith(base)) {
      throw new Error(`${SHELL_FILE} links a resource outside ${base} (${href}).`);
    }
  }
  return scripts;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === '--one-time') {
  const outDir = process.argv[3] ?? fileURLToPath(new URL('../dist-one-time', import.meta.url));
  try {
    const scripts = assertPocketShell(outDir, ONE_TIME_SHELL);
    if (scripts === 0) throw new Error('the one-time shell has no executable entry');
    console.log(`one-time shell ok: ${scripts} script(s), all under ${ONE_TIME_SHELL.scriptBase}`);
  } catch (error) {
    console.error(`one-time build check failed: ${error.message}`);
    process.exit(1);
  }
} else if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outDir = process.argv[2] ?? fileURLToPath(new URL('../dist-pocket', import.meta.url));
  try {
    const bytes = assertPocketWorker(outDir);
    console.log(`pocket worker ok: ${WORKER_FILE}, ${bytes} bytes, classic and self-contained`);
    const scripts = assertPocketShell(outDir);
    console.log(`pocket shell ok: ${SHELL_FILE}, ${scripts} script(s), all same-origin and external`);
    const diagnosticScripts = assertPocketShell(join(outDir, 'diagnostics'));
    if (diagnosticScripts === 0) throw new Error('the diagnostic shell has no executable entry');
    console.log(`diagnostic shell ok: ${diagnosticScripts} script(s), all same-origin and external`);
    if (assertPocketShell(join(outDir, 'open')) === 0) throw new Error('the open page has no executable entry');
    console.log('open page shell ok');
  } catch (error) {
    console.error(`pocket build check failed: ${error.message}`);
    process.exit(1);
  }
}
