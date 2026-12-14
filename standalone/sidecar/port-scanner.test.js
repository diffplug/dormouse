const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { createPortScanner } = require('./port-scanner');
const { getOpenPortsForPids } = require('./pty-core');

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('requests in one microtask share one scan budgeted for the smallest request', async () => {
  const calls = [];
  const scanner = createPortScanner((roots, count) => {
    calls.push({ pids: roots.map((r) => r.pid), count });
    return Promise.resolve(new Map([[10, ['port']]]));
  });
  const a = scanner([{ pid: 10 }]);
  const b = scanner([{ pid: 10 }, { pid: 20 }]);
  assert.deepEqual(await a, await b);
  assert.deepEqual(calls, [{ pids: [10, 20], count: 1 }]);
});

test('a request during a scan starts its own rather than queueing behind it', async () => {
  const calls = [];
  const first = deferred();
  const scanner = createPortScanner((roots) => {
    calls.push(roots.map((r) => r.pid));
    return calls.length === 1 ? first.promise : Promise.resolve(new Map([[30, []]]));
  });
  const a = scanner([{ pid: 10 }]);
  await new Promise(setImmediate);
  assert.deepEqual(await scanner([{ pid: 30 }]), new Map([[30, []]]));
  assert.deepEqual(calls, [[10], [30]]);
  first.resolve(new Map());
  await a;
});

test('a failed scan answers empty', async () => {
  const scanner = createPortScanner(() => Promise.reject(new Error('scan failed')));
  assert.deepEqual(await scanner([{ pid: 10 }]), new Map());
});

test('empty requests never scan', async () => {
  const scanner = createPortScanner(() => assert.fail('unexpected scan'));
  assert.deepEqual(await scanner([]), new Map());
});

test('a real scan discovers a listener, yielding to the event loop where it spawns', async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    let ticked = false;
    const timer = setTimeout(() => { ticked = true; }, 0);
    const ports = await createPortScanner((roots) => getOpenPortsForPids(roots))([{ pid: process.pid }]);
    clearTimeout(timer);
    // Linux reads /proc synchronously (no subprocess), so only spawning scans yield.
    if (process.platform !== 'linux') assert.equal(ticked, true);
    assert.ok(ports.get(process.pid)?.some((p) => p.port === server.address().port));
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

// macOS permits an IPv6 loopback listener beside a dual-stack wildcard on
// the same port. Reproduce the actual routing, not just synthetic lsof rows.
test('a wildcard destination reaches its server when IPv6 localhost is shadowed', { skip: process.platform !== 'darwin' }, async () => {
  const specific = net.createServer((socket) => socket.end('competitor'));
  const wildcard = net.createServer((socket) => socket.end('intended'));
  const listen = (server, host, port) => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host, port }, resolve);
  });
  try {
    // The wildcard picks: a port free on `::1` alone can be another process's.
    await listen(wildcard, '::', 0);
    const port = wildcard.address().port;
    await listen(specific, '::1', port);
    const ports = (await getOpenPortsForPids([{ pid: process.pid }])).get(process.pid);
    const destination = ports.find((entry) => entry.port === port && entry.address === '::');
    assert.equal(destination?.connectAddress, '127.0.0.1');
    const received = await new Promise((resolve, reject) => {
      const socket = net.connect({ host: destination.connectAddress, port });
      let data = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk) => { data += chunk; });
      socket.on('end', () => resolve(data));
      socket.on('error', reject);
      socket.setTimeout(2000, () => socket.destroy(new Error('connection timed out')));
    });
    assert.equal(received, 'intended');
  } finally {
    await Promise.all([specific, wildcard].map((server) => new Promise((resolve) => server.close(resolve))));
  }
});
