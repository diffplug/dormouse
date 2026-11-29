// @vitest-environment node
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { OpenPort } from '../lib/platform/types';
import { loopbackAddressFor, readToolSaveRequest, requestToolSave } from './tool-save';

type Seen = { method?: string; url?: string; type?: string; host?: string; body: string };

let server: Server | null = null;
afterEach(async () => {
  const closing = server;
  server = null;
  closing?.closeAllConnections();
  await new Promise<void>((resolve) => (closing ? closing.close(() => resolve()) : resolve()));
});

/** A Tool's server on 127.0.0.1, answering each request with `answer`. */
async function tool(answer: (req: IncomingMessage, res: ServerResponse) => void, host = '127.0.0.1') {
  const seen: Seen[] = [];
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, type: req.headers['content-type'], host: req.headers.host, body });
      answer(req, res);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, host, resolve));
  const { port } = server.address() as AddressInfo;
  return { port, seen };
}

const listener = (port: number, address = '127.0.0.1', extra: Partial<OpenPort> = {}): OpenPort =>
  ({ protocol: 'tcp', family: address.includes(':') ? 'IPv6' : 'IPv4', address, port, pid: 1, ...extra });
/** The host's scan, owning exactly `ports` for Session `s`. */
const owning = (...ports: OpenPort[]) => ({ listening: async (id: string) => (id === 's' ? ports : []) });
const json = (status: number, body: unknown) => (_req: IncomingMessage, res: ServerResponse) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

describe('requestToolSave', () => {
  it('POSTs {"v":1} as JSON to the announced path on loopback, and a {"v":1,"dirty":false} reply is saved', async () => {
    const { port, seen } = await tool(json(200, { v: 1, dirty: false }));
    expect(await requestToolSave({ id: 's', port, path: '/tok3n/save?x=1' }, owning(listener(port)))).toEqual({ saved: true });
    expect(seen).toEqual([{ method: 'POST', url: '/tok3n/save?x=1', type: 'application/json', host: `127.0.0.1:${port}`, body: '{"v":1}' }]);
  });

  it('is not saved when the Tool still reports dirty, and carries that dirty back', async () => {
    const { port } = await tool(json(200, { v: 1, dirty: true }));
    expect(await requestToolSave({ id: 's', port, path: '/save' }, owning(listener(port))))
      .toEqual({ saved: false, error: expect.any(String), dirty: true });
  });

  it('shows the Tool\'s own error text control-stripped and bounded', async () => {
    const { port } = await tool(json(200, { v: 1, dirty: false, error: `disk\x1b]0;pwn\x07 full${'!'.repeat(2000)}` }));
    const result = await requestToolSave({ id: 's', port, path: '/save' }, owning(listener(port)));
    expect(result).toMatchObject({ saved: false, dirty: false });
    const { error } = result as { error: string };
    expect(error.startsWith('disk ]0;pwn full!')).toBe(true);
    expect(error).toHaveLength(1000);
    expect(error).not.toMatch(/[\x00-\x1f\x7f-\x9f]/);
  });

  it('never follows a redirect: a 3xx is a failure and its target is never asked', async () => {
    const { port, seen } = await tool((req, res) => {
      if (req.url === '/elsewhere') { json(200, { v: 1, dirty: false })(req, res); return; }
      res.writeHead(307, { location: '/elsewhere' }); res.end();
    });
    expect(await requestToolSave({ id: 's', port, path: '/save' }, owning(listener(port)))).toEqual({ saved: false, error: expect.stringContaining('307') });
    expect(seen.map(({ url }) => url)).toEqual(['/save']);
  });

  it('fails on a non-2xx status even with a saved body', async () => {
    const { port } = await tool(json(500, { v: 1, dirty: false }));
    expect(await requestToolSave({ id: 's', port, path: '/save' }, owning(listener(port)))).toEqual({ saved: false, error: expect.stringContaining('500') });
  });

  it('fails a non-2xx status at once, without waiting for its body', async () => {
    const { port } = await tool((_req, res) => { res.writeHead(503); res.write('{"v":1,'); });
    expect(await requestToolSave({ id: 's', port, path: '/save' }, { ...owning(listener(port)), timeoutMs: 2000 }))
      .toEqual({ saved: false, error: expect.stringContaining('503') });
  });

  it('times out a Tool that never answers', async () => {
    const { port } = await tool(() => {});
    const started = Date.now();
    expect(await requestToolSave({ id: 's', port, path: '/save' }, { ...owning(listener(port)), timeoutMs: 100 }))
      .toEqual({ saved: false, error: expect.stringMatching(/in time/) });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('times out a reply whose body never ends', async () => {
    const { port } = await tool((_req, res) => { res.writeHead(200); res.write('{"v":1,'); });
    expect(await requestToolSave({ id: 's', port, path: '/save' }, { ...owning(listener(port)), timeoutMs: 100 }))
      .toEqual({ saved: false, error: expect.stringMatching(/in time/) });
  });

  it('reads no more than the reply limit', async () => {
    const { port } = await tool(json(200, JSON.stringify({ v: 1, dirty: false, pad: 'x'.repeat(10_000) })));
    expect(await requestToolSave({ id: 's', port, path: '/save' }, owning(listener(port)))).toEqual({ saved: false, error: expect.stringMatching(/length/) });
  });

  it('refuses malformed JSON and another version', async () => {
    for (const body of ['{"v":1,', '{"v":2,"dirty":false}', '{"dirty":false}']) {
      const { port } = await tool(json(200, body));
      expect(await requestToolSave({ id: 's', port, path: '/save' }, owning(listener(port))), body).toEqual({ saved: false, error: expect.any(String) });
      server!.closeAllConnections();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  it('reports a refused connection', async () => {
    const { port } = await tool(json(200, { v: 1, dirty: false }));
    server!.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
    expect(await requestToolSave({ id: 's', port, path: '/save' }, owning(listener(port)))).toEqual({ saved: false, error: expect.stringMatching(/reached/) });
  });

  it('asks nothing of a port the Session\'s process tree does not listen on, or of another Session\'s', async () => {
    const { port, seen } = await tool(json(200, { v: 1, dirty: false }));
    expect(await requestToolSave({ id: 's', port, path: '/save' }, owning(listener(port + 1)))).toMatchObject({ saved: false });
    expect(await requestToolSave({ id: 'other', port, path: '/save' }, owning(listener(port)))).toMatchObject({ saved: false });
    expect(await requestToolSave({ id: 's', port, path: '/save' }, { listening: async () => { throw new Error('scan failed'); } })).toMatchObject({ saved: false });
    expect(seen).toEqual([]);
  });

  it('asks nothing for a path the announcement rule refuses, or an unusable port or id', async () => {
    const { port, seen } = await tool(json(200, { v: 1, dirty: false }));
    for (const request of [
      { id: 's', port, path: '//evil.test/save' }, { id: 's', port, path: 'http://evil.test/' }, { id: 's', port, path: '/a b' },
      { id: 's', port, path: '/\\evil' }, { id: 's', port: 0, path: '/save' }, { id: 's', port: '1', path: '/save' }, { id: '', port, path: '/save' }, null,
    ]) {
      expect(await requestToolSave(request, owning(listener(port))), JSON.stringify(request)).toMatchObject({ saved: false });
    }
    expect(seen).toEqual([]);
  });
});

describe('readToolSaveRequest', () => {
  it('keeps exactly id, port, and path', () => {
    expect(readToolSaveRequest({ id: 's', port: 80, path: '/save', host: 'evil.test' })).toEqual({ id: 's', port: 80, path: '/save' });
  });
});

describe('loopbackAddressFor', () => {
  it('answers the listener\'s own loopback address, IPv4 first, and never off loopback', () => {
    expect(loopbackAddressFor([listener(5, '::1'), listener(5)], 5)).toBe('127.0.0.1');
    expect(loopbackAddressFor([listener(5, '::1')], 5)).toBe('::1');
    expect(loopbackAddressFor([listener(5, '0.0.0.0', { connectAddress: '127.0.0.1' })], 5)).toBe('127.0.0.1');
    expect(loopbackAddressFor([listener(5, '0.0.0.0')], 5)).toBe('127.0.0.1');
    // Another listener holds the wildcard's loopback: it is not this Tool's.
    expect(loopbackAddressFor([listener(5, '0.0.0.0', { connectAddress: null })], 5)).toBeNull();
    expect(loopbackAddressFor([listener(5, '192.168.1.4')], 5)).toBeNull();
    expect(loopbackAddressFor([listener(6)], 5)).toBeNull();
  });
});
