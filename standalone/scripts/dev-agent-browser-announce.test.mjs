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
  // boots a real vite; `tellDorHost`'s own test pins the bytes.
  const emitted = source.match(/tellDorHost\('serve', (\{.*?\})\);/s);
  assert.ok(emitted, 'expected a `tellDorHost` of an OSC 367 serve payload');

  const payload = eval(`(${emitted[1].replace('vitePort', '1420')})`);
  assert.equal(payload.port, 1420, 'must announce the vite port it chose');
  assert.equal(payload.v, 1, 'must carry the contract version');
  assert.match(source, /const vitePort = Number\(new URL\(viteOrigin\).port\)/);
  assert.ok(source.indexOf('await startVite();') < source.indexOf('const vitePort ='));
});
