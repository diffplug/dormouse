// @vitest-environment node
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { OpenPort } from '../lib/platform/types';
import { requestToolSave } from './tool-save';

type Seen = { method?: string; url?: string; type?: string; host?: string; body: string };

let server: Server | null = null;
afterEach(async () => {
  const closing = server;
  server = null;
  closing?.closeAllConnections();
  await new Promise<void>((resolve) => (closing ? closing.close(() => resolve()) : resolve()));
});

/** A Tool's server on 127.0.0.1, answering each request with `answer`. */
async function tool(answer: (req: IncomingMessage, res: ServerResponse) => void) {
  const seen: Seen[] = [];
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, type: req.headers['content-type'], host: req.headers.host, body });
      answer(req, res);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { port, seen };
}

const listener = (port: number, address = '127.0.0.1', extra: Partial<OpenPort> = {}): OpenPort =>
  ({ protocol: 'tcp', family: address.includes(':') ? 'IPv6' : 'IPv4', address, port, pid: 1, ...extra });
function offering(port: number, path = '/save', kind = 'save') {
  const endpoint = { port, path };
  return (id: string, asked: string) => id === 's' && asked === kind ? endpoint : null;
}
/** The host's scan, owning exactly `ports` for Session `s`. */
const owning = (...ports: OpenPort[]) => ({
  getEndpoint: offering(ports[0].port),
  openPortsMany: async (ids: string[]) => Object.fromEntries(ids.filter(id => id === 's').map(id => [id, ports])),
});
const json = (status: number, body: unknown) => (_req: IncomingMessage, res: ServerResponse) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

describe('requestToolSave', () => {
  it('asks a state path only as the run announced it for state, and reads a dirty answer back', async () => {
    const { port, seen } = await tool(json(200, { v: 1, dirty: true }));
    const deps = { ...owning(listener(port)), getEndpoint: offering(port, '/tok/state', 'state') };
    expect(await requestToolSave({ id: 's', kind: 'state', port, path: '/tok/state' }, deps)).toEqual({ saved: false, error: expect.any(String), dirty: true });
    // The same path offered for the other kind is no offer.
    expect(await requestToolSave({ id: 's', kind: 'save', port, path: '/tok/state' }, deps)).toEqual({ saved: false, error: expect.stringMatching(/no longer offers/) });
    expect(seen.map(({ url, body }) => [url, body])).toEqual([['/tok/state', '{"v":1}']]);
  });

  it('gives a state ask its own short deadline', async () => {
    const { port } = await tool(() => {});
    const started = Date.now();
    expect(await requestToolSave({ id: 's', kind: 'state', port, path: '/state' }, { ...owning(listener(port)), getEndpoint: offering(port, '/state', 'state') }))
      .toEqual({ saved: false, error: expect.stringMatching(/in time/) });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('POSTs {"v":1} as JSON to the announced path on loopback, and a {"v":1,"dirty":false} reply is saved', async () => {
    const { port, seen } = await tool(json(200, { v: 1, dirty: false }));
    expect(await requestToolSave({ id: 's', kind: 'save' as const, port, path: '/tok3n/save?x=1' }, { ...owning(listener(port)), getEndpoint: offering(port, '/tok3n/save?x=1') })).toEqual({ saved: true });
    expect(seen).toEqual([{ method: 'POST', url: '/tok3n/save?x=1', type: 'application/json', host: `127.0.0.1:${port}`, body: '{"v":1}' }]);
  });

  it('encodes Unicode paths and queries without double-encoding existing escapes', async () => {
    const { port, seen } = await tool(json(200, { v: 1, dirty: false }));
    const path = '/保存/%2F?q=é#client';
    expect(await requestToolSave({ id: 's', kind: 'save' as const, port, path }, { ...owning(listener(port)), getEndpoint: offering(port, path) })).toEqual({ saved: true });
    expect(seen[0].url).toBe('/%E4%BF%9D%E5%AD%98/%2F?q=%C3%A9');
  });

  it('returns a failure when request construction throws', async () => {
    const { port, seen } = await tool(json(200, { v: 1, dirty: false }));
    expect(await requestToolSave({ id: 's', kind: 'save' as const, port, path: '/save' }, { ...owning(listener(port)), timeoutMs: -1 }))
      .toMatchObject({ saved: false });
    expect(seen).toEqual([]);
  });

  it('settles an upgrade as an HTTP failure', async () => {
    const { port } = await tool((_req, res) => {
      res.writeHead(101, { connection: 'Upgrade', upgrade: 'example' });
      res.end();
    });
    expect(await requestToolSave({ id: 's', kind: 'save' as const, port, path: '/save' }, owning(listener(port))))
      .toEqual({ saved: false, error: expect.stringContaining('101') });
  });

  it('is not saved when the Tool still reports dirty, and carries that dirty back', async () => {
    const { port } = await tool(json(200, { v: 1, dirty: true }));
    expect(await requestToolSave({ id: 's', kind: 'save' as const, port, path: '/save' }, owning(listener(port))))
      .toEqual({ saved: false, error: expect.any(String), dirty: true });
  });

  it('shows the Tool\'s own error text control-stripped and bounded', async () => {
    const { port } = await tool(json(200, { v: 1, dirty: false, error: `disk\x1b]0;pwn\x07 full${'!'.repeat(2000)}` }));
    const result = await requestToolSave({ id: 's', kind: 'save' as const, port, path: '/save' }, owning(listener(port)));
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
    expect(await requestToolSave({ id: 's', kind: 'save' as const, port, path: '/save' }, owning(listener(port)))).toEqual({ saved: false, error: expect.stringContaining('307') });
    expect(seen.map(({ url }) => url)).toEqual(['/save']);
  });

  it('fails a non-2xx status at once, without waiting for its saved-looking body', async () => {
    const { port } = await tool((_req, res) => { res.writeHead(503); res.write('{"v":1,"dirty":false'); });
    expect(await requestToolSave({ id: 's', kind: 'save' as const, port, path: '/save' }, { ...owning(listener(port)), timeoutMs: 2000 }))
      .toEqual({ saved: false, error: expect.stringContaining('503') });
  });

  it.each([
    ['never answers', () => {}],
    ['starts a reply whose body never ends', (_req: IncomingMessage, res: ServerResponse) => { res.writeHead(200); res.write('{"v":1,'); }],
  ])('times out a Tool that %s', async (_, answer) => {
    const { port } = await tool(answer);
    expect(await requestToolSave({ id: 's', kind: 'save' as const, port, path: '/save' }, { ...owning(listener(port)), timeoutMs: 100 }))
      .toEqual({ saved: false, error: expect.stringMatching(/in time/) });
  });

  it('reads no more than the reply limit', async () => {
    const { port } = await tool(json(200, JSON.stringify({ v: 1, dirty: false, pad: 'x'.repeat(10_000) })));
    expect(await requestToolSave({ id: 's', kind: 'save' as const, port, path: '/save' }, owning(listener(port)))).toEqual({ saved: false, error: expect.stringMatching(/length/) });
  });

  it('requires the exact live endpoint before and after the scan', async () => {
    const { port, seen } = await tool(json(200, { v: 1, dirty: false }));
    const deps = owning(listener(port));
    const request = { id: 's', kind: 'save' as const, port, path: '/save' };
    for (const stale of [{ ...request, path: '/other' }, { ...request, port: port + 1 }]) {
      expect(await requestToolSave(stale, deps)).toMatchObject({ saved: false });
    }
    let current = { port, path: '/save' };
    expect(await requestToolSave(request, {
      getEndpoint: () => current,
      openPortsMany: async ids => {
        current = { ...current }; // A replacement run at the same address.
        return deps.openPortsMany(ids);
      },
    })).toMatchObject({ saved: false });
    expect(seen).toEqual([]);
  });

  it('refuses a reply that is not a save reply', async () => {
    const { port } = await tool(json(200, { v: 2, dirty: false }));
    expect(await requestToolSave({ id: 's', kind: 'save' as const, port, path: '/save' }, owning(listener(port)))).toEqual({ saved: false, error: expect.stringMatching(/save reply/) });
  });

  it('reports a refused connection, on either loopback address', async () => {
    const { port } = await tool(json(200, { v: 1, dirty: false }));
    server!.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
    for (const address of ['127.0.0.1', '::1']) {
      expect(await requestToolSave({ id: 's', kind: 'save' as const, port, path: '/save' }, owning(listener(port, address)))).toEqual({ saved: false, error: expect.stringMatching(/reached/) });
    }
  });

  it('asks nothing of a port the Session\'s process tree does not listen on loopback, or of another Session\'s', async () => {
    const { port, seen } = await tool(json(200, { v: 1, dirty: false }));
    for (const scan of [
      owning(listener(port + 1)),
      owning(listener(port, '192.168.1.4')),
      // Another listener holds the wildcard's loopback: it is not this Tool's.
      owning(listener(port, '0.0.0.0', { connectAddress: null })),
      { openPortsMany: async () => { throw new Error('scan failed'); } },
    ]) {
      expect(await requestToolSave({ id: 's', kind: 'save' as const, port, path: '/save' }, { ...scan, getEndpoint: offering(port) })).toEqual({ saved: false, error: expect.stringMatching(/no longer serving/) });
    }
    expect(await requestToolSave({ id: 'other', kind: 'save' as const, port, path: '/save' }, owning(listener(port)))).toEqual({ saved: false, error: expect.stringMatching(/no longer offers/) });
    expect(seen).toEqual([]);
  });

  it('declines a WSL endpoint even when the same port is reachable on Windows', async () => {
    const { port, seen } = await tool(json(200, { v: 1, dirty: false }));
    const wsl = listener(port, '127.0.0.1', { wslDistro: 'Ubuntu' });
    for (const scan of [owning(wsl), owning(listener(port), wsl)]) {
      expect(await requestToolSave({ id: 's', kind: 'save' as const, port, path: '/save' }, scan)).toEqual({ saved: false, error: expect.stringContaining('WSL') });
    }
    expect(seen).toEqual([]);
  });

  it('asks nothing for a path the announcement rule refuses, or an unusable port or id', async () => {
    const { port, seen } = await tool(json(200, { v: 1, dirty: false }));
    for (const request of [{ id: 's', kind: 'save', port, path: '//evil.test/save' }, { id: 's', kind: 'save', port: String(port), path: '/save' }, { port, path: '/save' }, { id: 's', port, path: '/save' }, { id: 's', kind: 'delete', port, path: '/save' }, null]) {
      expect(await requestToolSave(request, owning(listener(port))), JSON.stringify(request)).toMatchObject({ saved: false });
    }
    expect(seen).toEqual([]);
  });
});
