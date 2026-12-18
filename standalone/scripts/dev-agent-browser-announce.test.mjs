// The harness's OSC 367 announcement (docs/specs/dor-tool.md -> OSC 367).
// Pinned here rather than eyeballed: the sequence is invisible in a terminal,
// so a typo in the escape framing would fail silently — the harness would keep
// working and Dormouse would simply frame the wrong port, or none.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('./dev-agent-browser.mjs', import.meta.url)), 'utf-8');

test('the harness tells its host an OSC 367 serve naming its vite port', () => {
  // Matched as source text, since the write happens only when the harness
  // boots a real vite; the scaffold's and the api's own tests pin the bytes.
  assert.match(source, /tellHost\(key => serveSequence\(\{ port: vitePort \}, key\)\);/);
  assert.match(source, /const vitePort = Number\(new URL\(viteOrigin\).port\)/);
  const start = source.indexOf('await startDevVite(');
  assert.ok(start >= 0 && start < source.indexOf('const vitePort ='));
});
