import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalLocalDirectory, localRealpath, localRealpathIfExists, NonLocalPathError } from '../dist/local-path.js';
import { dir, fakeFs, file, isShare, link } from './fake-fs.mjs';

const win32 = path.win32;
const SHARES = ['\\\\host\\share\\x', '//host/share/x', '\\/host/share', '\\\\?\\C:\\x', '\\\\.\\pipe\\x', '//?/C:/x', '\\??\\UNC\\host\\share'];

test('refuses a share or device path before any filesystem call', async () => {
  for (const paths of [win32, path.posix]) {
    const fs = fakeFs({});
    for (const input of SHARES) {
      await assert.rejects(localRealpath(input, { fs, path: paths }), NonLocalPathError, input);
      assert.equal(await canonicalLocalDirectory(input, { fs, path: paths }), null, input);
    }
    assert.deepEqual(fs.reached, []);
  }
});

test('refuses a rooted Windows path that inherits a share from the working directory', async () => {
  const fs = fakeFs({});
  const path = { ...win32, resolve: (...parts) => win32.resolve('\\\\host\\share\\work', ...parts) };
  await assert.rejects(localRealpath('\\docs', { fs, path }), NonLocalPathError);
  assert.deepEqual(fs.reached, []);
});

test('refuses a relative path, which would resolve against an unknown cwd', async () => {
  const fs = fakeFs({});
  for (const input of ['x', 'C:x', '.\\x']) await assert.rejects(localRealpath(input, { fs, path: win32 }), NonLocalPathError, input);
  assert.deepEqual(fs.reached, []);
});

test('with Windows semantics, never follows a link to a share, wherever in the path it sits', async () => {
  const fs = fakeFs({
    'C:\\': dir,
    'C:\\work': dir,
    'C:\\work\\unc': link('\\\\host\\share'),
    'C:\\work\\slashes': link('//host/share/repo'),
    'C:\\work\\device': link('\\\\?\\UNC\\host\\share'),
    // How libuv reads back a link to a device path it does not rewrite to Win32.
    'C:\\work\\nt': link('\\??\\GLOBALROOT\\Device\\Mup\\host\\share'),
    'C:\\work\\to-unc': link('unc'),
  });
  for (const input of ['C:\\work\\unc', 'C:\\work\\unc\\deeper\\file.png', 'C:\\work\\slashes', 'C:\\work\\device', 'C:\\work\\nt', 'C:\\work\\to-unc\\x']) {
    await assert.rejects(localRealpath(input, { fs, path: win32 }), NonLocalPathError, input);
    await assert.rejects(localRealpathIfExists(input, { fs, path: win32 }), NonLocalPathError, input);
  }
  assert.equal(fs.reached.filter(isShare).length, 0);
});

test('refuses cross-drive and drive-relative links before touching the target, even through another link', async () => {
  for (const target of ['Z:\\docs', 'z:/docs', 'Z:\\', 'Z:docs', 'C:docs']) {
    const fs = fakeFs({
      'C:\\work': dir,
      'C:\\work\\first': link('second'),
      'C:\\work\\second': link(target),
      'Z:\\': dir,
      'Z:\\docs': dir,
    }, { 'Z:\\docs': '\\\\host\\share\\docs' });
    await assert.rejects(localRealpath('C:\\work\\first', { fs, path: win32 }), NonLocalPathError, target);
    assert.deepEqual(fs.reached.filter(p => !p.startsWith('C:\\work')), [], target);
  }
});

test('with Windows semantics, resolves relative and absolute links to the canonical path and its own stats', async () => {
  const fs = fakeFs({
    'C:\\': dir,
    'C:\\work': dir,
    'C:\\work\\real': dir,
    'C:\\work\\real\\doc.md': file('# doc'),
    'C:\\work\\relative': link('real'),
    'C:\\work\\absolute': link('c:/work/relative'),
    'C:\\docs': link('\\work\\real'),
  });
  const doc = await localRealpath('C:\\work\\absolute\\doc.md', { fs, path: win32 });
  assert.equal(doc.path, 'C:\\work\\real\\doc.md');
  assert.equal(doc.stats.isFile(), true);
  assert.equal((await localRealpath('C:\\docs\\..\\docs', { fs, path: win32 })).path, 'C:\\work\\real');
  assert.equal(await canonicalLocalDirectory('C:/work/relative', { fs, path: win32 }), 'C:\\work\\real');
  assert.equal(await canonicalLocalDirectory('C:\\work\\real\\doc.md', { fs, path: win32 }), null);
  assert.equal(await localRealpathIfExists('C:\\work\\missing\\x', { fs, path: win32 }), null);
});

test("leaves a link target's `..` from where the links before it lead, as the kernel does", async () => {
  const fs = fakeFs({
    'C:\\': dir,
    'C:\\outside': dir,
    'C:\\outside\\sub': dir,
    'C:\\work': dir,
    'C:\\work\\escape': link('C:\\outside\\sub'),
    'C:\\work\\trampoline': link('escape\\..'),
    'C:\\work\\rooted': link('C:/work/escape/../sub'),
  });
  assert.equal((await localRealpath('C:\\work\\trampoline', { fs, path: win32 })).path, 'C:\\outside');
  assert.equal((await localRealpath('C:\\work\\rooted', { fs, path: win32 })).path, 'C:\\outside\\sub');
});

// POSIX cannot make a link to a real share, so each share link here names a
// path that exists when read as POSIX would: only the refusal stops it.
test('on this machine, refuses a link to a share that POSIX would read as a local path', { skip: process.platform === 'win32' }, async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'local-path-')));
  try {
    mkdirSync(path.join(root, 'real'));
    writeFileSync(path.join(root, 'real', 'doc.md'), '');
    // `//<root>/real` is `<root>/real` to POSIX, and a share to Windows.
    symlinkSync(`/${path.join(root, 'real')}`, path.join(root, 'share'));
    symlinkSync(path.join(root, 'share', 'doc.md'), path.join(root, 'through-share'));
    symlinkSync('real/doc.md', path.join(root, 'local'));
    for (const name of ['share', 'share/doc.md', 'through-share']) {
      await assert.rejects(localRealpath(path.join(root, name)), NonLocalPathError, name);
    }
    assert.equal((await localRealpath(path.join(root, 'local'))).path, path.join(root, 'real', 'doc.md'));
    await assert.rejects(localRealpath(path.join(root, 'missing')), { code: 'ENOENT' });
    assert.equal(await localRealpathIfExists(path.join(root, 'missing')), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('on this machine, agrees with realpath on a link target whose `..` follows a link', { skip: process.platform === 'win32' }, async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'local-path-dotdot-')));
  try {
    mkdirSync(path.join(root, 'outside', 'sub'), { recursive: true });
    symlinkSync('outside/sub', path.join(root, 'escape'));
    symlinkSync('escape/..', path.join(root, 'trampoline'));
    assert.equal((await localRealpath(path.join(root, 'trampoline'))).path, path.join(root, 'outside'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('refuses a share or device path returned by native realpath', async () => {
  for (const stored of SHARES) {
    const fs = fakeFs({ 'Z:\\docs': dir }, { 'Z:\\docs': stored });
    await assert.rejects(localRealpath('Z:\\docs', { fs, path: win32 }), NonLocalPathError, stored);
  }
});

test('takes the stored case and long spelling from native realpath', async () => {
  const stored = { 'C:\\PROGRA~1': 'C:\\Program Files', 'C:\\NOTES': 'C:\\Notes' };
  const fs = fakeFs({ 'C:\\': dir, 'C:\\PROGRA~1': dir, 'C:\\NOTES': dir }, stored);
  assert.equal((await localRealpath('C:\\PROGRA~1', { fs, path: win32 })).path, 'C:\\Program Files');
  assert.equal((await localRealpath('C:\\NOTES', { fs, path: win32 })).path, 'C:\\Notes');
});

test('on a case-insensitive volume, answers the stored case as realpath does', async (t) => {
  // The native realpath, as `localRealpath` answers: on Windows the temp directory may be spelled
  // with an 8.3 name (`RUNNER~1`), which only the native call expands.
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'local-path-case-')));
  try {
    writeFileSync(path.join(root, 'Doc.md'), '');
    if (!existsSync(path.join(root, 'doc.md'))) return t.skip('case-sensitive volume');
    assert.equal((await localRealpath(path.join(root, 'doc.md'))).path, path.join(root, 'Doc.md'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('gives up on a link loop', async () => {
  const fs = fakeFs({ 'C:\\': dir, 'C:\\a': link('C:\\b'), 'C:\\b': link('C:\\a') });
  await assert.rejects(localRealpath('C:\\a', { fs, path: win32 }), { code: 'ELOOP' });
});
