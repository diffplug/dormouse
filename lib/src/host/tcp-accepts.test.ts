import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { tcpAccepts } from './tcp-accepts';

describe('tcpAccepts', () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((resolve) => server ? server.close(() => resolve()) : resolve()));

  async function listening(): Promise<number> {
    server = createServer();
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return (server.address() as { port: number }).port;
  }

  it('reports a port that accepts, even when the event loop stalled past the timeout meanwhile', async () => {
    const port = await listening();
    // Which stall lengths race the timeout varies with timer bookkeeping: try several.
    for (const stallMs of [120, 150, 200, 250, 300, 400]) {
      const accepts = tcpAccepts('127.0.0.1', port, 100);
      const end = Date.now() + stallMs;
      while (Date.now() < end) { /* a stalled event loop */ }
      expect(await accepts, `after a ${stallMs} ms stall`).toBe(true);
    }
  });

  it('reports a port nothing listens on', async () => {
    const port = await listening();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
    expect(await tcpAccepts('127.0.0.1', port, 500)).toBe(false);
  });
});
