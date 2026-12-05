/**
 * Pocket's IndexedDB: the one place the database name, its version, and its
 * object stores are written down (`docs/specs/pocket-app.md` → "What Pocket
 * stores"). Every store in this app opens through {@link openPocketDb}, so two
 * of them can never disagree about the version — a second `indexedDB.open` at
 * the old version fails outright once the first has upgraded.
 *
 * The records here are the end-to-end identities of
 * `docs/specs/remote-security-model.md`.
 */

import { constantTimeEqual, toBase64Url, type NoiseKeyPair } from 'remote-lib-common';
import {
  generatePocketKeyPair, importPocketPairingKeys, loadPocketPairingKey, loadPocketPrivateKey,
  storePocketPairingKey, storePocketPrivateKey,
  type PocketKeyStorageMode, type PocketPairingKeys, type StoredPocketPrivateKey,
} from './pocket-private-key';

export const POCKET_DB_NAME = 'dormouse-pocket';

/**
 * v1 was `device-key` alone; v2 added the two E2E stores beside it; v3 deletes
 * `device-key`, which nothing reads any more; v4 drops `known-hosts` (the
 * pre-rename store; its records are not migrated, so the phone re-pairs) and
 * empties `pending-deletions`, whose records both name a `hostId` nothing here
 * reads. A phone arriving from any earlier version lands in the same shape, and
 * each deletion is what stops a superseded Client identity from outliving the
 * protocol that used it.
 *
 * **The version only ever goes up.** Re-numbering the Burrow stores back to v1
 * would have every phone that already opened this database fail its next
 * `indexedDB.open` with a `VersionError`, permanently.
 */
export const POCKET_DB_VERSION = 4;

/** Deleted at v3; named only so the upgrade and its test can say what goes. */
export const DEVICE_KEY_STORE = 'device-key';
export const KNOWN_BURROWS_STORE = 'known-burrows';
export const PENDING_DELETIONS_STORE = 'pending-deletions';

export const POCKET_KEY_STORAGE_ERROR =
  'This browser could not save and reload the private key needed for pairing. '
  + 'Pairing has not started. No permission dialog is expected. '
  + 'Keep your existing passkey and website data. Run /diagnostics/index.html and report the results.';

/** One side of an X25519 agreement against `publicKey`; the probe's measurement of the static. */
function deriveShared(publicKey: CryptoKey, key: CryptoKey): Promise<ArrayBuffer> {
  return crypto.subtle.deriveBits({ name: 'X25519', public: publicKey }, key, 256);
}

/** The pairing subkey's one use in the handshake: HKDF, empty `info`, 768 bits (`noise.ts`). */
function derivePsk(key: CryptoKey): Promise<ArrayBuffer> {
  return crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: new Uint8Array(0) }, key, 768);
}

/**
 * Write inside `tx` and wait for it to commit, aborting on a throw so a failed
 * probe leaves no half-open transaction behind. `write` runs inside the try, so
 * a `DataCloneError` on the `put` itself takes the same path as a failed commit.
 */
async function commitOrAbort(tx: IDBTransaction, write: () => void): Promise<void> {
  const done = promisifyTransaction(tx);
  try {
    write();
    await done;
  } catch (error) {
    try { tx.abort(); } catch { /* It may have already finished. */ }
    await done.catch(() => {});
    throw error;
  }
}

function storageErrorName(error: unknown): string {
  // Fixed names only: browser error messages can contain private details.
  return error instanceof Error && [
    'DataError', 'DataCloneError', 'SecurityError', 'QuotaExceededError',
    'InvalidAccessError', 'InvalidStateError', 'NotSupportedError',
    'OperationError', 'AbortError', 'UnknownError', 'TypeError',
  ].includes(error.name) ? error.name : 'Error';
}

/**
 * Where Pocket keeps the Client static and the pairing subkeys, each native or
 * encrypted, in the order pairing tries them: the first whose probe passes is
 * the one it stores. The middle rung is WebKit's, which cannot store an X25519
 * key but can an HKDF one. Never a native static beside encrypted subkeys:
 * no browser is known to need it.
 */
export const POCKET_KEY_STORAGE = [
  { name: 'native', clientStatic: 'native', subkeys: 'native' },
  { name: 'encrypted-static', clientStatic: 'encrypted', subkeys: 'native' },
  { name: 'encrypted', clientStatic: 'encrypted', subkeys: 'encrypted' },
] as const satisfies readonly { name: string; clientStatic: PocketKeyStorageMode; subkeys: PocketKeyStorageMode }[];
export type PocketKeyStorage = (typeof POCKET_KEY_STORAGE)[number];

/**
 * WebKit checks inline keys on a clone, so a failed embedded-key clone can
 * appear to be a missing burrowId. Reopen and use the key, not just write it:
 * the X25519 static and an HKDF pairing subkey, each in the record shape
 * Pocket stores it in. The disposable database never opens or resets the
 * user's pairing records.
 */
export async function probePocketKeyStorage(storage: PocketKeyStorage = POCKET_KEY_STORAGE[0]): Promise<void> {
  let db: IDBDatabase | undefined;
  let name: string | undefined;
  let stage = 'generate-key';
  let pair: CryptoKeyPair | undefined;
  const open = (databaseName: string) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(KNOWN_BURROWS_STORE, { keyPath: 'burrowId' });
    };
    return promisifyRequest(request);
  };
  try {
    pair = await generatePocketKeyPair(storage.clientStatic, 'probe');
    const publicKeyRaw = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
    stage = 'import-pairing-key';
    const secret = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const pairingKeys = await importPocketPairingKeys(storage.subkeys, 'probe', publicKeyRaw, secret);
    stage = 'use-original-key';
    const expected = new Uint8Array(await deriveShared(pair.publicKey, pair.privateKey));
    // Its own stage: a browser whose HKDF cannot derive this has no storage that pairs.
    stage = 'use-original-pairing-key';
    const expectedPsk = new Uint8Array(await derivePsk(pairingKeys.handshake));
    stage = 'open-database';
    name = `dormouse-pocket-key-probe-${crypto.randomUUID()}`;
    db = await open(name);
    stage = 'write-record';
    const tx = db.transaction(KNOWN_BURROWS_STORE, 'readwrite');
    await commitOrAbort(tx, () => {
      tx.objectStore(KNOWN_BURROWS_STORE).put({
        burrowId: 'probe', clientStaticKeyPair: {
          privateKey: storePocketPrivateKey(pair!.privateKey), publicKeyRaw,
        },
        pairingKeys: storedPairingKeys(pairingKeys),
      });
      stage = 'commit-record';
    });
    db.close();
    stage = 'reopen-database';
    db = await open(name);
    stage = 'read-record';
    const saved = await promisifyRequest(db.transaction(KNOWN_BURROWS_STORE)
      .objectStore(KNOWN_BURROWS_STORE).get('probe'));
    stage = 'validate-record';
    const key = saved?.clientStaticKeyPair?.privateKey
      ? await loadPocketPrivateKey(saved.clientStaticKeyPair.privateKey, 'probe', publicKeyRaw)
      : undefined;
    if (saved?.burrowId !== 'probe' || key?.type !== 'private' || key.extractable !== false) {
      throw new Error('stored key did not survive');
    }
    stage = 'validate-pairing-key';
    const psk = saved.pairingKeys?.handshake
      ? await loadPocketPairingKey(saved.pairingKeys.handshake, 'probe', publicKeyRaw, 'handshake')
      : undefined;
    if (psk?.type !== 'secret' || psk.extractable !== false) throw new Error('stored pairing key did not survive');
    stage = 'use-reloaded-key';
    const actual = new Uint8Array(await deriveShared(pair.publicKey, key));
    stage = 'use-reloaded-pairing-key';
    const actualPsk = new Uint8Array(await derivePsk(psk));
    stage = 'compare-key-agreement';
    if (!constantTimeEqual(actual, expected)) throw new Error('stored key changed');
    stage = 'compare-pairing-key';
    if (!constantTimeEqual(actualPsk, expectedPsk)) throw new Error('stored pairing key changed');
  } catch (error) {
    const failure = `${stage} / ${storageErrorName(error)}`;
    throw new Error(`Diagnostic: ${failure}.`);
  } finally {
    db?.close();
    if (name) {
      // Cleanup must not mask the diagnostic or strand the UI.
      try { indexedDB.deleteDatabase(name); } catch { /* Best effort. */ }
    }
  }
}

/**
 * The one probe this page runs, shared by every caller that arrives while it is
 * in flight. Memory only and per page: a success is evidence about this runtime
 * now, not something to carry across an app restart, and a failure is never
 * retained at all — the next attempt re-probes.
 */
let storageProbe: Promise<PocketKeyStorage> | undefined;

/** A storage/key failure invalidates compatibility evidence for this page. */
export function invalidatePocketKeyStorage(): void {
  storageProbe = undefined;
}

function selectedKeyStorage(): Promise<PocketKeyStorage> {
  if (storageProbe) return storageProbe;
  const pending = selectKeyStorage();
  storageProbe = pending;
  // Attach the rejection handler immediately; do not retain failed evidence.
  void pending.catch(() => {
    if (storageProbe === pending) invalidatePocketKeyStorage();
  });
  return pending;
}

/** Select only a format that actually survives reopen and key agreement. */
export async function requirePocketKeyStorage(): Promise<void> {
  const pending = selectedKeyStorage();
  await pending;
  if (storageProbe !== pending) throw new Error(POCKET_KEY_STORAGE_ERROR);
}

/**
 * The first of {@link POCKET_KEY_STORAGE} to pass: the encrypted formats exist
 * for WebKit's broken X25519 key storage, not as a preference. Each attempt
 * probes on fresh disposable keys in Pocket's own record shape, so a format is
 * selected only once it has survived a reopen and identical key agreement; all
 * failing leaves the caller with a compatibility error and the pairing records
 * untouched. Storing the key separately (an explicit-key store) is a
 * diagnostic experiment only (`lib/pocket/diagnostics/capabilities.js`): it
 * never selects a production format, so it stays out of this preflight.
 */
async function selectKeyStorage(): Promise<PocketKeyStorage> {
  const failures: string[] = [];
  for (const storage of POCKET_KEY_STORAGE) {
    try {
      await probePocketKeyStorage(storage);
      return storage;
    } catch (error) {
      // Each probe error contains only fixed diagnostics, never browser messages.
      failures.push(`${storage.name}: ${(error as Error).message}`);
    }
  }
  throw new Error(`${POCKET_KEY_STORAGE_ERROR} ${failures.join(' ')}`);
}

/**
 * What {@link KNOWN_BURROWS_STORE} was called before the Burrow rename. Dropped
 * at v4 rather than re-keyed: every record in it names a `hostId` this build has
 * no reader for, and the Relay forgot the pairing it describes, so the phone has
 * to pair again either way.
 */
export const RETIRED_KNOWN_HOSTS_STORE = 'known-hosts';

/** How this Client stands with one Burrow, once a pairing has answered. */
export type KnownBurrowAuthorization =
  | {
      readonly state: 'paired';
      /** The capability the Burrow minted for push delivery to this Client. */
      readonly deliveryId: string;
      readonly approvedAt: number;
    }
  /**
   * Authorization is gone, the pin is not. Re-pairing against a Burrow whose
   * static changed is a security error rather than a fresh start, so the
   * record survives losing its authorization.
   */
  | { readonly state: 'pairing-required' };

/**
 * One Burrow this Client has paired with, keyed by `burrowId`.
 *
 * The Client static is per Burrow and never shared between them, and its private
 * half is nonextractable at runtime. The store owns its at-rest encoding.
 */
export interface KnownBurrowV1 {
  readonly burrowId: string;
  readonly accountId: string;
  /**
   * What to call this machine. The Burrow's own label, as it arrived inside the
   * encrypted pairing outcome, never one a Relay names: the self-host Relay
   * keeps none (`docs/specs/relay.md` -> "State files"), and Hosted's is for
   * its account page.
   */
  readonly label: string;
  /** The pinned Burrow Noise static, base64url. A change is a terminal error. */
  readonly burrowStaticPublicKey: string;
  /** This Client's static for this Burrow; only the private half is a key object. */
  readonly clientStaticKeyPair: {
    readonly privateKey: CryptoKey;
    /** The raw 32-byte public half, base64url — what the ACL records. */
    readonly publicKeyRaw: string;
  };
  /** The sole `allowCredentials` entry for this Burrow. */
  readonly passkeyCredentialId: string;
  readonly passkeyPublicKeyHash: string;
  readonly authorization: KnownBurrowAuthorization;
  /**
   * The pairing secret's two subkeys, where the pairing outcome carried one;
   * a connection runs the PSK suite exactly when they are here
   * (`docs/specs/pocket-app.md` -> "What Pocket stores").
   */
  readonly pairingKeys?: PocketPairingKeys;
}

/** Display/push/removal metadata; never includes a key or its encoding. */
export type KnownBurrowSummary = Omit<KnownBurrowV1, 'clientStaticKeyPair' | 'pairingKeys'>;

export function summarizeKnownBurrow(
  record: KnownBurrowSummary & { readonly clientStaticKeyPair: unknown; readonly pairingKeys?: unknown },
): KnownBurrowSummary {
  const { clientStaticKeyPair: _key, pairingKeys: _pairing, ...summary } = record;
  return summary;
}

function storedPairingKeys(keys: PocketPairingKeys) {
  return { handshake: storePocketPairingKey(keys.handshake), push: storePocketPairingKey(keys.push) };
}

/**
 * A delivery mapping this Client owes the Relay a deletion for, written
 * *before* the `KnownBurrowV1` forgets the id — the id is the only handle that
 * can delete the row, so losing it before the deletion lands strands it.
 */
export interface PendingDeliveryDeletionV1 {
  readonly burrowId: string;
  /**
   * The account whose session can delete the row: the record's `accountId`.
   * The Relay's deletion is scoped to the caller's account and answers 204
   * either way, so only a drain under this account proves the row is gone.
   * Absent on a tombstone queued before tombstones carried it.
   */
  readonly accountId?: string;
  readonly deliveryId: string;
  readonly queuedAt: number;
}

/** Where {@link KnownBurrowV1} records live; faked in tests. */
export interface KnownBurrowStore {
  /** Production stores generate a key in a verified, persistable format. */
  generateKey(burrowId: string): Promise<NoiseKeyPair>;
  /** A pairing secret's subkeys, imported in the format the storage probe chose for them. */
  importPairingKeys(burrowId: string, publicKeyRaw: string, secret: string): Promise<PocketPairingKeys>;
  get(burrowId: string): Promise<KnownBurrowV1 | null>;
  getSummary(burrowId: string): Promise<KnownBurrowSummary | null>;
  listSummaries(): Promise<KnownBurrowSummary[]>;
  put(record: KnownBurrowV1): Promise<void>;
  delete(burrowId: string): Promise<void>;
}

/** Where {@link PendingDeliveryDeletionV1} tombstones live; faked in tests. */
export interface PendingDeletionStore {
  put(record: PendingDeliveryDeletionV1): Promise<void>;
  delete(burrowId: string, deliveryId: string): Promise<void>;
  list(): Promise<PendingDeliveryDeletionV1[]>;
}

/**
 * The key one tombstone is filed under. A pair rather than the `burrowId` alone,
 * because a Burrow that has been re-paired can owe deletions for more than one
 * delivery id at a time.
 *
 * **Neither half may contain `:`**, or two different pairs could file under one
 * key. Both are base64url today — a `burrowId` is `toBase64Url(randomBytes(16))`
 * from the Relay — so the separator is unambiguous; a component that stops
 * being base64url needs a framed key, not a longer separator.
 */
export function pendingDeletionKey(burrowId: string, deliveryId: string): string {
  return `${burrowId}:${deliveryId}`;
}

/**
 * Open the database, creating whatever stores this version is missing and
 * deleting the ones it has retired.
 *
 * The upgrade is written as "drop what is gone, create what is absent" rather
 * than as a chain of per-version steps: a browser arriving from v1, v2, v3, or
 * with no database at all lands in exactly the same shape.
 */
export function openPocketDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(POCKET_DB_NAME, POCKET_DB_VERSION);
    /**
     * Whether `blocked` already rejected. It is not a terminal state: the other
     * tab can still close, and the open then *succeeds* — handing back a
     * connection nobody is holding a reference to, which is exactly what blocks
     * the next upgrade. So a late success is closed rather than resolved.
     */
    let rejected = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      // The idiom holds only while no upgrade transforms *data*: the first one
      // that re-keys records or backfills an index has to branch on
      // `event.oldVersion` instead.
      for (const retired of [DEVICE_KEY_STORE, RETIRED_KNOWN_HOSTS_STORE]) {
        if (db.objectStoreNames.contains(retired)) db.deleteObjectStore(retired);
      }
      if (!db.objectStoreNames.contains(KNOWN_BURROWS_STORE)) {
        db.createObjectStore(KNOWN_BURROWS_STORE, { keyPath: 'burrowId' });
      }
      // Kept its name but not its record shape — every row names a `hostId` —
      // so v4 empties it by dropping and remaking. Explicit keys: the key is a
      // pair of fields, not one of them. Correct only for upgrades from below
      // v4: the next version bump must gate this on `event.oldVersion < 4`, or
      // it discards owed deletions.
      if (db.objectStoreNames.contains(PENDING_DELETIONS_STORE)) {
        db.deleteObjectStore(PENDING_DELETIONS_STORE);
      }
      db.createObjectStore(PENDING_DELETIONS_STORE);
    };
    // A connection on a build older than the one that added the
    // `versionchange` handler below can hold the upgrade off; neither `success`
    // nor `error` follows while it does. Naming the failure beats an unbounded
    // wait — the caller can tell the user to close the other tab, which nothing
    // can do from a hang.
    request.onblocked = () => {
      rejected = true;
      reject(new Error('another tab is holding the Pocket database at an older version'));
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab asking for a newer version is blocked for as long as this
      // connection is open, and the block has no timeout. Closing on the
      // `versionchange` notice is what lets the next version land while this
      // tab is up; every operation here already closes its own handle, so the
      // only reader this can interrupt is one that never released it.
      db.onversionchange = () => db.close();
      if (rejected) {
        db.close();
        return;
      }
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error('failed to open IndexedDB'));
  });
}

export function promisifyRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

export function promisifyTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Ask the browser to keep this origin's storage, best-effort.
 *
 * **Never throws; a refusal never prevents a write.** The keys here are recoverable by
 * re-pairing (`docs/specs/remote-security-model.md` → Client static loss), so a
 * browser that refuses, or has no `navigator.storage` at all — Safari answers
 * nothing here — gets the ordinary eviction-prone storage rather than an
 * error. Feature-detected rather than window-detected, because the service
 * worker imports this module too and has no `StorageManager.persist`.
 */
export async function persistStorage(): Promise<boolean> {
  try {
    const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
    if (typeof storage?.persist !== 'function') return false;
    return await storage.persist();
  } catch {
    return false;
  }
}

let persistRequested = false;

/**
 * Asked once per page life, before the first record is written. The answer
 * does not change between writes, and a permission that can prompt is worse
 * for being asked twice.
 */
async function requestPersistenceOnce(): Promise<void> {
  if (persistRequested) return;
  persistRequested = true;
  await persistStorage();
}

/**
 * Run one transaction against one store, closing the connection on every path.
 * A leaked handle blocks the next version upgrade, so no caller opens the
 * database itself.
 */
export async function withPocketStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Promise<T>,
): Promise<T> {
  const db = await openPocketDb().catch(error => {
    invalidatePocketKeyStorage();
    throw error;
  });
  try {
    return await run(db.transaction(storeName, mode).objectStore(storeName));
  } catch (error) {
    invalidatePocketKeyStorage();
    throw error;
  } finally {
    db.close();
  }
}

/** The IndexedDB-backed {@link KnownBurrowStore}. */
export function indexedDbKnownBurrowStore(): KnownBurrowStore {
  type StoredRecord = Omit<KnownBurrowV1, 'clientStaticKeyPair' | 'pairingKeys'> & {
    clientStaticKeyPair: { privateKey: StoredPocketPrivateKey; publicKeyRaw: string };
    pairingKeys?: Record<keyof PocketPairingKeys, StoredPocketPrivateKey>;
  };
  const restore = async ({ pairingKeys, ...value }: StoredRecord): Promise<KnownBurrowV1> => {
    const { burrowId, clientStaticKeyPair: { publicKeyRaw } } = value;
    return {
      ...value,
      clientStaticKeyPair: {
        ...value.clientStaticKeyPair,
        privateKey: await loadPocketPrivateKey(value.clientStaticKeyPair.privateKey, burrowId, publicKeyRaw),
      },
      ...(pairingKeys
        ? {
            pairingKeys: {
              handshake: await loadPocketPairingKey(pairingKeys.handshake, burrowId, publicKeyRaw, 'handshake'),
              push: await loadPocketPairingKey(pairingKeys.push, burrowId, publicKeyRaw, 'push'),
            },
          }
        : {}),
    };
  };
  /** The storage this page's probe chose; a failure voids the evidence. */
  const storageMode = async () => {
    const pending = selectedKeyStorage();
    const mode = await pending;
    if (storageProbe !== pending) throw new Error(POCKET_KEY_STORAGE_ERROR);
    return mode;
  };
  return {
    async importPairingKeys(burrowId, publicKeyRaw, secret) {
      try {
        return await importPocketPairingKeys((await storageMode()).subkeys, burrowId, publicKeyRaw, secret);
      } catch (error) {
        invalidatePocketKeyStorage();
        throw error;
      }
    },
    async generateKey(burrowId) {
      try {
        const pair = await generatePocketKeyPair((await storageMode()).clientStatic, burrowId);
        return {
          privateKey: pair.privateKey,
          publicKey: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)),
        };
      } catch (error) {
        invalidatePocketKeyStorage();
        throw error;
      }
    },
    getSummary: (burrowId) =>
      withPocketStore(KNOWN_BURROWS_STORE, 'readonly', async store => {
        const value = await promisifyRequest<StoredRecord | undefined>(store.get(burrowId));
        return value ? summarizeKnownBurrow(value) : null;
      }),
    listSummaries: () =>
      withPocketStore(KNOWN_BURROWS_STORE, 'readonly', async store =>
        (await promisifyRequest<StoredRecord[]>(store.getAll())).map(summarizeKnownBurrow)),
    get: (burrowId) =>
      withPocketStore(KNOWN_BURROWS_STORE, 'readonly', async (store) => {
        const value = await promisifyRequest<StoredRecord | undefined>(store.get(burrowId));
        return value ? restore(value) : null;
      }),
    async put(record) {
      // Before the first write, per the storage-durability rule.
      await requestPersistenceOnce();
      await withPocketStore(KNOWN_BURROWS_STORE, 'readwrite', (store) => {
        store.put({
          ...record,
          clientStaticKeyPair: {
            ...record.clientStaticKeyPair,
            privateKey: storePocketPrivateKey(record.clientStaticKeyPair.privateKey),
          },
          ...(record.pairingKeys ? { pairingKeys: storedPairingKeys(record.pairingKeys) } : {}),
        });
        return promisifyTransaction(store.transaction);
      });
    },
    delete: (burrowId) =>
      withPocketStore(KNOWN_BURROWS_STORE, 'readwrite', (store) => {
        store.delete(burrowId);
        return promisifyTransaction(store.transaction);
      }),
  };
}

/** The IndexedDB-backed {@link PendingDeletionStore}. */
export function indexedDbPendingDeletionStore(): PendingDeletionStore {
  return {
    async put(record) {
      await requestPersistenceOnce();
      await withPocketStore(PENDING_DELETIONS_STORE, 'readwrite', (store) => {
        store.put(record, pendingDeletionKey(record.burrowId, record.deliveryId));
        return promisifyTransaction(store.transaction);
      });
    },
    delete: (burrowId, deliveryId) =>
      withPocketStore(PENDING_DELETIONS_STORE, 'readwrite', (store) => {
        store.delete(pendingDeletionKey(burrowId, deliveryId));
        return promisifyTransaction(store.transaction);
      }),
    list: () =>
      withPocketStore(PENDING_DELETIONS_STORE, 'readonly', (store) =>
        promisifyRequest<PendingDeliveryDeletionV1[]>(store.getAll()),
      ),
  };
}
