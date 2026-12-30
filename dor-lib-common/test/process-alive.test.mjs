import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { ownProcessAlive, processExists } from '../dist/index.js';

test('a running process of this user exists and is ours; an exited one is neither', () => {
  assert.equal(processExists(process.pid), true);
  assert.equal(ownProcessAlive(process.pid), true);
  const { pid } = spawnSync(process.execPath, ['-e', '']);
  assert.equal(processExists(pid), false);
  assert.equal(ownProcessAlive(pid), false);
});

// pid 1 is init or launchd, owned by root, so signalling it is EPERM.
test('another user\'s process exists but is not ours', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  assert.equal(processExists(1), true);
  assert.equal(ownProcessAlive(1), false);
});
