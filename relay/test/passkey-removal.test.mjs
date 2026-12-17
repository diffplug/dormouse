import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  API_ROUTES,
  MALFORMED_PASSKEY_QUERY_ERROR,
  MAX_PASSKEY_QUERY_IDS,
  UNAUTHORIZED_ERROR,
  hashPasskeyPublicKey,
  toBase64Url,
  utf8Encode,
} from 'remote-lib-common';

import { enrollBurrow, freshApp, newAuthenticator, register } from './helpers.mjs';
import { recordingSocket } from './harness/memory-socket.mjs';

/**
 * `docs/specs/remote-security-model.md` -> "Relay-named revocation", this
 * Relay's half: `account.json` is the only record of what the account holds, a
 * hand edit is the only removal, and the sweep is driven directly, as
 * `burrow-revocation.test.mjs` drives its own.
 */

const NUDGE = { t: 'passkeys-changed' };

/** The public key `account.json` holds for `credentialId`. */
const keyOf = (credentialId) => toBase64Url(utf8Encode(`key of ${credentialId}`));

function accountFile(stateDir, ...credentialIds) {
  return writeFile(
    join(stateDir, 'account.json'),
    JSON.stringify({
      accountId: 'owner',
      createdAt: 1,
      passkeys: credentialIds.map((credentialId) => ({
        credentialId,
        publicKey: keyOf(credentialId),
        label: 'Phone',
        createdAt: 1,
      })),
    }),
  );
}

async function ask(app, burrowToken, passkeys) {
  const res = await app.request(API_ROUTES.burrowPasskeysRemoved, {
    method: 'POST',
    headers: { authorization: `Bearer ${burrowToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ passkeys }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** Each id as a Burrow asks about it, under the key `account.json` holds for it unless `keys` names another. */
const query = (ids, keys = {}) =>
  Promise.all(
    ids.map(async (credentialId) => ({
      credentialId,
      passkeyPublicKeyHash: await hashPasskeyPublicKey(keys[credentialId] ?? keyOf(credentialId)),
    })),
  );

async function enrolled() {
  const created = await freshApp();
  const { body: burrow } = await enrollBurrow(created.app);
  return {
    ...created,
    burrow,
    asks: async (ids, keys) => ask(created.app, burrow.burrowToken, await query(ids, keys)),
  };
}

test('names only the asked ids the account no longer holds', async () => {
  const { stateDir, asks } = await enrolled();
  await accountFile(stateDir, 'kept', 'unasked');

  assert.deepEqual(await asks(['kept', 'gone', 'gone']), { status: 200, body: { removed: ['gone'] } });

  // A hand edit is the removal, with nothing left behind to read.
  await accountFile(stateDir, 'unasked');
  assert.deepEqual((await asks(['kept'])).body, { removed: ['kept'] });
});

test('names a held id asked with a key the account never held for it', async () => {
  const { stateDir, asks } = await enrolled();
  await accountFile(stateDir, 'kept');

  const otherKey = toBase64Url(utf8Encode('a key the account never held'));
  assert.deepEqual((await asks(['kept'], { kept: otherKey })).body, { removed: ['kept'] });
  assert.deepEqual((await asks(['kept'])).body, { removed: [] });
});

test('an account file that is absent or will not parse names nothing', async () => {
  const { stateDir, asks } = await enrolled();

  // No account yet, or the file moved aside mid-edit: not "every passkey went".
  await rm(join(stateDir, 'account.json'), { force: true });
  assert.deepEqual(await asks(['phone']), { status: 200, body: { removed: [] } });

  await writeFile(join(stateDir, 'account.json'), '{ half a file');
  const refused = await asks(['phone']);
  assert.equal(refused.status, 500);
  assert.equal(refused.body?.removed, undefined);
});

test('only a Burrow token asks, and only a well-formed question', async () => {
  const { app, stateDir, burrow } = await enrolled();
  await accountFile(stateDir, 'kept');

  const stranger = await ask(app, 'a'.repeat(43), await query(['kept']));
  assert.deepEqual(stranger, { status: 401, body: { error: UNAUTHORIZED_ERROR } });

  const tooMany = await query(Array.from({ length: MAX_PASSKEY_QUERY_IDS + 1 }, (_, i) => `id-${i}`));
  const [kept] = await query(['kept']);
  for (const bad of [
    undefined,
    'kept',
    [1],
    ['kept'],
    [{ ...kept, credentialId: 'x'.repeat(1025) }],
    [{ credentialId: 'kept' }],
    [{ ...kept, passkeyPublicKeyHash: 'short' }],
    tooMany,
  ]) {
    assert.deepEqual(await ask(app, burrow.burrowToken, bad), { status: 400, body: { error: MALFORMED_PASSKEY_QUERY_ERROR } });
  }
  assert.equal((await ask(app, burrow.burrowToken, tooMany.slice(1))).status, 200);
});

test('the sweep nudges every connected Burrow once a passkey leaves the file, and otherwise stays quiet', async () => {
  const { hub, stateDir, burrow, app, sweepRemovedPasskeys } = await enrolled();
  const { body: second } = await enrollBurrow(app);
  const sockets = [recordingSocket(), recordingSocket()];
  hub.registerBurrow(burrow.burrowId, sockets[0]);
  hub.registerBurrow(second.burrowId, sockets[1]);
  await accountFile(stateDir, 'phone', 'tablet');
  const clear = () => sockets.forEach((socket) => (socket.sent.length = 0));

  // The first read has nothing to compare with, and an edit may have landed
  // between a Burrow's first ask and it.
  assert.equal(await sweepRemovedPasskeys(), 2);
  assert.deepEqual(sockets.map((socket) => socket.sent), [[NUDGE], [NUDGE]]);
  clear();

  // Nothing changed, then only an addition: no passkey went.
  assert.equal(await sweepRemovedPasskeys(), 0);
  await accountFile(stateDir, 'phone', 'tablet', 'laptop');
  assert.equal(await sweepRemovedPasskeys(), 0);
  assert.deepEqual(sockets.map((socket) => socket.sent), [[], []]);

  await accountFile(stateDir, 'tablet', 'laptop');
  assert.equal(await sweepRemovedPasskeys(), 2);
  assert.deepEqual(sockets.map((socket) => socket.sent), [[NUDGE], [NUDGE]]);
  clear();

  // The same removal is told once.
  assert.equal(await sweepRemovedPasskeys(), 0);
  assert.deepEqual(sockets[0].sent, []);
});

test('a file the sweep cannot read keeps what it last read, so the removal is still told after', async () => {
  const { hub, stateDir, burrow, sweepRemovedPasskeys } = await enrolled();
  const socket = recordingSocket();
  hub.registerBurrow(burrow.burrowId, socket);
  await accountFile(stateDir, 'phone', 'tablet');
  await sweepRemovedPasskeys();
  socket.sent.length = 0;

  await rm(join(stateDir, 'account.json'));
  assert.equal(await sweepRemovedPasskeys(), 0);
  await writeFile(join(stateDir, 'account.json'), '{ half a file');
  await assert.rejects(sweepRemovedPasskeys());
  assert.deepEqual(socket.sent, []);

  await accountFile(stateDir, 'tablet');
  assert.equal(await sweepRemovedPasskeys(), 1);
  assert.deepEqual(socket.sent, [NUDGE]);
});

test('a passkey registered and removed between two sweeps is still told', async () => {
  const { app, hub, burrow, stateDir, sweepRemovedPasskeys } = await enrolled();
  const socket = recordingSocket();
  hub.registerBurrow(burrow.burrowId, socket);
  await accountFile(stateDir, 'phone');
  await sweepRemovedPasskeys();
  socket.sent.length = 0;

  const added = await newAuthenticator();
  assert.equal((await register(app, added)).status, 200);
  await accountFile(stateDir, 'phone');

  assert.equal(await sweepRemovedPasskeys(), 1);
  assert.deepEqual(socket.sent, [NUDGE]);
});

test('a row a hand edit left half-deleted reads as removed rather than failing the question', async () => {
  // `account.json` is hand-edited to revoke: a `publicKey` line deleted instead
  // of its whole object, or a row left `null`, still answers, and the half-gone
  // row is gone.
  const { hub, stateDir, burrow, asks, sweepRemovedPasskeys } = await enrolled();
  const socket = recordingSocket();
  hub.registerBurrow(burrow.burrowId, socket);
  await accountFile(stateDir, 'kept', 'half');
  await sweepRemovedPasskeys();
  socket.sent.length = 0;

  await writeFile(
    join(stateDir, 'account.json'),
    JSON.stringify({
      accountId: 'owner',
      createdAt: 1,
      passkeys: [
        { credentialId: 'kept', publicKey: keyOf('kept'), label: 'Phone', createdAt: 1 },
        { credentialId: 'half', label: 'Phone', createdAt: 1 },
        null,
      ],
    }),
  );
  assert.deepEqual(await asks(['kept', 'half']), { status: 200, body: { removed: ['half'] } });
  assert.equal(await sweepRemovedPasskeys(), 1);
  assert.deepEqual(socket.sent, [NUDGE]);
});

test('a row whose publicKey a hand edit left undecodable reads as removed rather than failing the question', async () => {
  // A revocation by mangling the value rather than deleting the row: `publicKey`
  // is still a string, but not base64url, so hashing it threw and 500'd every
  // question, the other passkeys' included.
  const { stateDir, asks } = await enrolled();
  await writeFile(
    join(stateDir, 'account.json'),
    JSON.stringify({
      accountId: 'owner',
      createdAt: 1,
      passkeys: [
        { credentialId: 'kept', publicKey: keyOf('kept'), label: 'Phone', createdAt: 1 },
        { credentialId: 'mangled', publicKey: 'revoked!', label: 'Phone', createdAt: 1 },
      ],
    }),
  );
  assert.deepEqual(await asks(['kept', 'mangled']), { status: 200, body: { removed: ['mangled'] } });
});
