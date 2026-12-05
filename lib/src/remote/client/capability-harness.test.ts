import { webcrypto } from 'node:crypto';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
// Public diagnostic module is intentionally standalone and browser-native.
// @ts-ignore JavaScript artifact has no separate type declaration.
import { commit, request, runCapabilities } from '../../../pocket/diagnostics/capabilities.js';

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('navigator', { userAgent: 'Node control (not iOS)' });
  for (const storage of ['localStorage', 'sessionStorage']) {
    const values = new Map();
    vi.stubGlobal(storage, {
      setItem: (key: string, value: string) => values.set(key, value),
      getItem: (key: string) => values.get(key) ?? null,
      removeItem: (key: string) => values.delete(key),
    });
  }
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// @ts-ignore Browser-native diagnostic module.
const restartModule = () => import('../../../pocket/diagnostics/restart.js');

it('retains an isolated checkpoint, rejects same-page verification, and recovers after module restart', async () => {
  vi.resetModules();
  const first = await restartModule();
  expect(await first.prepareRestart()).toMatchObject({ status: 'PREPARED' });
  expect(await first.verifyRestart()).toMatchObject({ status: 'FAIL', stage: 'check-new-page' });
  await expect(first.prepareRestart()).rejects.toThrow('already exists');
  vi.resetModules();
  const second = await restartModule();
  const report = await second.verifyRestart();
  expect(report).toMatchObject({
    version: '5', formats: ['aes-gcm-x25519-v1', 'native-hkdf', 'aes-gcm-hkdf-v1'], authenticatedContext: true,
    status: 'PASS', newPageInstance: true, retained: true,
  });
  expect(JSON.stringify(report)).not.toMatch(/ciphertext|peerPublic|expected|privateKey|salt|hkdfNative|hkdfEnvelope/);
  expect(await second.verifyRestart()).toMatchObject({ status: 'PASS' });
  expect(await indexedDB.databases()).toEqual([{ name: 'dormouse-capability-probe-restart-v1', version: 1 }]);
  await second.clearRestart();
  expect(await indexedDB.databases()).toEqual([]);
  expect(await second.verifyRestart()).toMatchObject({ status: 'FAIL', stage: 'read-checkpoint' });
  await second.clearRestart();
});

it('fails closed when a retained checkpoint ciphertext is corrupted', async () => {
  vi.resetModules();
  const first = await restartModule();
  await first.prepareRestart();
  const db: IDBDatabase = await request(indexedDB.open('dormouse-capability-probe-restart-v1'));
  const tx = db.transaction('inline', 'readwrite');
  const store = tx.objectStore('inline');
  const saved = await request(store.get('test'));
  await commit(tx, () => {
    new Uint8Array(saved.envelope.ciphertext)[0] ^= 1;
    store.put(saved);
  });
  db.close();
  vi.resetModules();
  const second = await restartModule();
  expect(await second.verifyRestart()).toMatchObject({ status: 'FAIL', stage: 'restore-production-key' });
  await second.clearRestart();
});

it('runs real crypto operations, including encrypted X25519, without touching Pocket state', async () => {
  const open = vi.spyOn(indexedDB, 'open');
  const report = await runCapabilities();
  expect(report.results).toHaveLength(29);
  expect(report.results.filter((row: { status: string }) => row.status !== 'PASS')).toEqual([]);
  expect(report.pairingStorage).toBe('native');
  expect(report.cleanupErrors).toEqual([]);
  // Its own disposable databases, and the pairing preflight's.
  expect(open.mock.calls.every(([name]) => /^dormouse-(?:capability|pocket-key)-probe-/.test(name))).toBe(true);
  // The preflight deletes its database without waiting on the deletion.
  await vi.waitFor(async () => expect(await indexedDB.databases()).toEqual([]));
});

it.each(['legacy', 'context', 'public-key', 'pairing-key-context'])('rejects a %s checkpoint without replacing it', async change => {
  vi.resetModules();
  const first = await restartModule();
  await first.prepareRestart();
  const db: IDBDatabase = await request(indexedDB.open('dormouse-capability-probe-restart-v1'));
  const tx = db.transaction('inline', 'readwrite');
  const store = tx.objectStore('inline');
  const saved = await request(store.get('test'));
  if (change === 'legacy') saved.schema = 2;
  if (change === 'pairing-key-context') saved.hkdfEnvelope.context = 'wrong context';
  if (change === 'context') saved.envelope.context = 'wrong context';
  if (change === 'public-key') saved.publicKeyRaw = 'wrong public key';
  await commit(tx, () => store.put(saved));
  db.close();
  vi.resetModules();
  const second = await restartModule();
  const report = await second.verifyRestart();
  expect(report).toMatchObject({
    status: 'FAIL',
    stage: { legacy: 'read-checkpoint', 'pairing-key-context': 'restore-aes-gcm-hkdf-v1' }[change] ?? 'restore-production-key',
  });
  if (change === 'legacy') expect('error' in report && report.error).toContain('prepare a new production-format test');
  await expect(second.prepareRestart()).rejects.toThrow('already exists');
  await second.clearRestart();
});

it('continues after simulated WebKit X25519 failures and distinguishes missing readback', async () => {
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
    // An inline record holding a native X25519 key: the harness's row, or the preflight's.
    if ((value?.key ?? value?.clientStaticKeyPair?.privateKey)?.algorithm?.name === 'X25519') {
      throw new DOMException('clone failed', 'DataError');
    }
    if (value?.algorithm?.name === 'X25519') return put.call(this, null, key);
    return put.call(this, value, key);
  });
  const report = await runCapabilities();
  const byId = (id: string) => report.results.find((row: { id: string }) => row.id === id);
  expect(byId('X25519-inline')).toMatchObject({ status: 'FAIL', stage: 'write' });
  expect(byId('X25519-explicit')).toMatchObject({ status: 'FAIL', stage: 'validate' });
  expect(byId('encrypted-x25519')).toMatchObject({ status: 'PASS' });
  // An iPhone's outcome: the static encrypted, the pairing subkeys native.
  expect(byId('pairing-native')).toMatchObject({ error: expect.stringContaining('write-record / DataError') });
  expect(report.pairingStorage).toBe('encrypted-static');
  await vi.waitFor(async () => expect(await indexedDB.databases()).toEqual([]));
});

it('tells a phone whose HKDF keys do not persist natively from one whose HKDF cannot derive', async () => {
  type Row = { id: string; status: string; stage?: string; error?: string };
  const row = (report: { results: unknown[] }, id: string) => (report.results as Row[]).find((each) => each.id === id);
  // Native HKDF storage fails: only the all-encrypted storage pairs.
  const put = IDBObjectStore.prototype.put;
  const clone = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
    if (value?.pairingKeys?.handshake?.algorithm?.name === 'HKDF') throw new DOMException('clone failed', 'DataCloneError');
    return put.call(this, value, key);
  });
  const persistence = await runCapabilities();
  for (const id of ['pairing-native', 'pairing-encrypted-static']) {
    expect(row(persistence, id)?.error).toContain('write-record / DataCloneError');
  }
  expect(persistence.pairingStorage).toBe('encrypted');
  clone.mockRestore();

  // The handshake's 768-bit derive fails: nothing pairs, and the rows say why.
  const deriveBits = crypto.subtle.deriveBits.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, 'deriveBits').mockImplementation((algorithm, key, length) =>
    (algorithm as { name: string }).name === 'HKDF' && length === 768
      ? Promise.reject(new DOMException('unsupported', 'OperationError'))
      : deriveBits(algorithm, key, length));
  const derive = await runCapabilities();
  expect(row(derive, 'HKDF-memory')).toMatchObject({ status: 'FAIL', stage: 'use-key' });
  for (const id of ['pairing-native', 'pairing-encrypted-static', 'pairing-encrypted']) {
    expect(row(derive, id)?.error).toContain('use-original-pairing-key / OperationError');
  }
  expect(derive.pairingStorage).toBe('none');
});
