import assert from 'node:assert/strict';
import { request } from 'node:http';
import { posix, win32 } from 'node:path';
import { test } from 'node:test';
import { parseToolAnnounce } from '@dor-tools/api/osc';
import { announceTool, HttpError, reply, resolveInside, startToolServer } from '@dor-tools/scaffold/server';
import { toolAnnouncement } from '@dor-tools/scaffold/shared';

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('a minimal Tool announces its page, which only its capability URL reaches, from no foreign origin', async () => {
  // The README's example Tool.
  const tool = await startToolServer({
    csp: "default-src 'none'",
    unavailable: 'Page unavailable',
    route: async (req, res, prefix) => {
      if (req.url !== prefix) throw new HttpError(404);
      reply(res, 200, '<h1>Hello</h1>', 'text/html; charset=utf-8');
    },
  });
  try {
    const output = announceTool({ ...tool, path: tool.prefix }, 'Hello');
    assert.ok(output.startsWith('\x1b]2;Hello\x07'), JSON.stringify(output));
    const { port, path } = parseToolAnnounce(/\x1b\]367;(serve;[^\x07]*)\x07/.exec(output)[1]);
    assert.equal(port, tool.port);
    assert.deepEqual(await get(port, path), { status: 200, body: '<h1>Hello</h1>' });
    assert.equal((await get(port, `${path}other`)).status, 404);
    assert.equal((await get(port, '/')).status, 403);
    assert.equal((await get(port, path, { Origin: 'https://elsewhere.test' })).status, 403);
  } finally { await tool.close(); }
});

test('an announcement drops controls from its title, and has none without one', () => {
  const tool = { port: 1, path: '/x/' };
  // C0 (BEL, ESC), DEL, and C1 (NEL, CSI, ST) could end or open a sequence.
  assert.ok(toolAnnouncement(tool, 'a\x07\x1b]2;x\x7f\u0085\u009b\u009cb').startsWith('\x1b]2;a]2;xb\x07\x1b]367;serve;'));
  assert.ok(toolAnnouncement(tool).startsWith('\x1b]367;serve;'));
});

test('an image path resolves under its folder, and on Windows never through a drive or stream colon', () => {
  assert.equal(resolveInside('/docs', ['img', 'a:b.png'], posix), '/docs/img/a:b.png');
  assert.equal(resolveInside('C:\\docs', ['img', 'a.png'], win32), 'C:\\docs\\img\\a.png');
  assert.equal(resolveInside('C:\\docs', ['D:a.png'], win32), null);
  assert.equal(resolveInside('C:\\docs', ['img', 'a.png:hidden'], win32), null);
});
