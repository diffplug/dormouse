#!/usr/bin/env node
// Wraps the Tauri CLI. `tauri dev` stages the sidecar bundles as a dev build
// first; `tauri build` leaves staging to `beforeBuildCommand` (`pnpm build`), a
// release build. Which builds may bake what: docs/specs/relay.md → "Relay
// origin". The webview's CSP in tauri.conf.json has no relay sources at all.
//
// cross-spawn (matches the other scripts here): resolves the local `tauri`
// bin and behaves on Windows where a bare spawn('pnpm', …) can't.
import { spawn, spawnSync } from 'cross-spawn';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { resolveRelayOrigin } from '../../scripts/relay-origin.mjs';

/**
 * What a self-host `tauri build` overlays on tauri.conf.json: no updater
 * endpoint, so the binary cannot reach dormouse.sh, and no updater artifacts,
 * which only the release signing key can sign (docs/specs/standalone.md →
 * "Build and development").
 */
const SELF_HOST_BUILD_CONFIG = {
  bundle: { createUpdaterArtifacts: false },
  plugins: { updater: { endpoints: [] } },
};

/**
 * Whether a `tauri build` with these arguments writes updater artifacts. Tauri
 * signs them with `TAURI_SIGNING_PRIVATE_KEY` only once everything else is
 * built, so a missing key otherwise fails minutes in. A `--config` (inline
 * JSON or a JSON file) that sets `bundle.createUpdaterArtifacts: false`, or
 * `--no-bundle`, writes none; arguments after `--` belong to Cargo.
 */
function writesUpdaterArtifacts(args) {
  for (let i = 0; i < args.length && args[i] !== '--'; i++) {
    if (args[i] === '--no-bundle') return false;
    let value;
    if (args[i] === '--config' || args[i] === '-c') value = args[++i];
    else if (args[i].startsWith('--config=')) value = args[i].slice('--config='.length);
    else continue;
    let config;
    try { config = JSON.parse(value); } catch {
      try { config = JSON.parse(readFileSync(value, 'utf8')); } catch { continue; }
    }
    if (config?.bundle?.createUpdaterArtifacts === false) return false;
  }
  return true;
}

const [subcommand, ...rest] = process.argv.slice(2);

// Keep pnpm's selected runtime first for native CLI/Cargo lookups. Do not
// synthesize an explicit binary override: build.rs requires one for cross builds.
process.env.PATH = `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}`;

if (subcommand === 'dev') {
  const staged = spawnSync('pnpm', ['run', 'stage:dev'], { stdio: 'inherit' });
  if (staged.error) {
    console.error(staged.error);
    process.exit(1);
  }
  if (staged.status !== 0) process.exit(staged.status ?? 1);
  const { runDev } = await import('./dev-standalone.mjs');
  await runDev(rest);
} else {
  const args = process.argv.slice(2);
  // Resolved here as well as by the build it runs, which bakes the same pair.
  if (subcommand === 'build' && resolveRelayOrigin(process.env, 'tauri').mode === 'self-host') {
    args.splice(1, 0, '--config', JSON.stringify(SELF_HOST_BUILD_CONFIG));
  } else if (subcommand === 'build' && !process.env.TAURI_SIGNING_PRIVATE_KEY && writesUpdaterArtifacts(rest)) {
    console.error(
      'tauri build: TAURI_SIGNING_PRIVATE_KEY is not set, and this build signs updater artifacts once it has compiled everything.\n'
      + 'Set it, or build without them: --config \'{"bundle":{"createUpdaterArtifacts":false}}\'',
    );
    process.exit(1);
  }
  const child = spawn('pnpm', ['exec', 'tauri', ...args], { stdio: 'inherit' });
  child.on('error', err => { console.error(err); process.exit(1); });
  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 1);
  });
}
