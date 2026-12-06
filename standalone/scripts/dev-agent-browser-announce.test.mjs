// The harness's OSC 367 announcement (docs/specs/dor-tool.md -> OSC 367).
// Pinned here rather than eyeballed: the sequence is invisible in a terminal,
// so a typo in the escape framing would fail silently — the harness would keep
// working and Dormouse would simply frame the wrong port, or none.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('./dev-agent-browser.mjs', import.meta.url)), 'utf-8');

test('the harness writes an OSC 367 serve naming its vite port, keyed, to its terminal', () => {
  // ESC ] 367 ; serve ; <json> ; <key> ESC \ — matched as source text, since
  // the write happens only when the harness boots a real vite.
  const emitted = source.match(/tellHost\(`serve;\$\{JSON\.stringify\((.*?)\)\}`\)/s);
  assert.ok(emitted, 'expected a `tellHost` of an OSC 367 serve payload');
  assert.match(source, /const key = process\.env\.DOR_TOOL_KEY;\s*if \(!key\) return;/);
  assert.match(source, /openSync\(process\.platform === 'win32' \? 'CONOUT\$' : '\/dev\/tty', 'w'\)/);
  assert.match(source, /writeSync\(terminal, `\\u001b\]367;\$\{message\};\$\{key\}\\u001b\\\\`\)/);

  const payload = JSON.parse(JSON.stringify(eval(`(${emitted[1].replace('vitePort', '1420')})`)));
  assert.equal(payload.port, 1420, 'must announce the vite port it chose');
  assert.equal(payload.v, 1, 'must carry the contract version');
  assert.match(source, /const vitePort = Number\(new URL\(viteOrigin\).port\)/);
  assert.ok(source.indexOf('await startVite();') < source.indexOf('const vitePort ='));
});
