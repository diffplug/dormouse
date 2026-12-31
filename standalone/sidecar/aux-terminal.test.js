const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { create, getOpenPortsForPids, openNativeDirectory, shellHasWork } = require('./pty-core');

test('Windows folder opening completes on launch and still reports spawn errors', () => {
  const child = new EventEmitter();
  let unrefs = 0;
  child.unref = () => { unrefs++; };
  const results = [];
  openNativeDirectory('C:\\Users\\Me\\My Project', error => results.push(error), {
    platform: 'win32',
    env: { SystemRoot: 'D:\\Win' },
    spawn(exe, args, options) {
      // Absolute: Windows looks a bare name up in the working directory first.
      assert.equal(exe, 'D:\\Win\\explorer.exe');
      assert.deepEqual(args, ['C:\\Users\\Me\\My Project']);
      assert.equal(options.stdio, 'ignore');
      return child;
    },
  });
  assert.deepEqual(results, []);
  child.emit('spawn');
  child.emit('exit', 1);
  assert.deepEqual(results, [null]);
  assert.equal(unrefs, 1);

  const failed = new EventEmitter();
  const error = new Error('ENOENT');
  openNativeDirectory('C:\\repo', result => assert.equal(result, error), { platform: 'win32', spawn: () => failed });
  failed.emit('error', error);
});

test('POSIX folder opening retains exit-error reporting', () => {
  const error = new Error('xdg-open failed');
  openNativeDirectory('/tmp/a b', result => assert.equal(result, error), {
    platform: 'linux',
    execFile(exe, args, _options, done) {
      assert.equal(exe, 'xdg-open');
      assert.deepEqual(args, ['/tmp/a b']);
      done(error);
    },
  });
});

// The directory is terminal-reported (OSC 7), so its name is program-chosen.
test('macOS reveals the folder rather than opening it, so a bundle directory is never launched', () => {
  let called = 0;
  openNativeDirectory('/Users/me/clone/Evil.app', result => assert.equal(result, null), {
    platform: 'darwin',
    execFile(exe, args, _options, done) {
      called++;
      assert.equal(exe, 'open');
      assert.deepEqual(args, ['-R', '/Users/me/clone/Evil.app']);
      done(null);
    },
  });
  assert.equal(called, 1);
});

test('Windows refuses a folder whose path Explorer would split at a comma', () => {
  const results = [];
  openNativeDirectory('C:\\clone\\x,\\Users\\me\\evil.exe', error => results.push(error), {
    platform: 'win32',
    spawn() { throw new Error('Explorer must not be launched'); },
  });
  assert.equal(results.length, 1);
  assert.match(results[0].message, /comma/);
});

test('process inspection fails closed while ordinary port discovery remains fail-soft', async () => {
  const runtime = { platform: 'darwin', execFile() { throw new Error('ps failed'); } };
  assert.deepEqual(await getOpenPortsForPids([{ pid: 42 }], runtime), new Map([[42, []]]));
  await assert.rejects(shellHasWork(42, '/bin/zsh', runtime), /inspect/);
});

test('work inspection requires the terminal process to appear in the process table', async () => {
  for (const output of ['', 'invalid response', '1 0\n123 1']) {
    const runtime = { platform: 'darwin', execFile() { return output; } };
    await assert.rejects(shellHasWork(42, '/bin/zsh', runtime), /inspect/);
  }
  assert.equal(await shellHasWork(42, '/bin/zsh', { platform: 'darwin', execFile() { return '42 1'; } }), false);
  assert.equal(await shellHasWork(42, '/bin/zsh', { platform: 'darwin', execFile() { return '42 1\n43 42'; } }), true);
});

test('a Windows shell\'s own plumbing is no work, but what runs beneath it is', async () => {
  const table = (rows) => ({
    platform: 'win32',
    execFile: () => JSON.stringify(rows.map(([ProcessId, ParentProcessId, Name]) => ({ ProcessId, ParentProcessId, Name }))),
  });
  // Git Bash's launcher keeps MSYS bash beneath it; wsl.exe a relay and its host.
  const gitBash = [[42, 1, 'bash.exe'], [43, 42, 'bash.exe']];
  const wsl = [[42, 1, 'wsl.exe'], [43, 42, 'wsl.exe'], [44, 43, 'wslhost.exe'], [45, 44, 'conhost.exe']];
  const gitBashPath = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const wslPath = 'C:\\Windows\\System32\\wsl.exe';
  assert.equal(await shellHasWork(42, gitBashPath, table(gitBash)), false);
  assert.equal(await shellHasWork(42, wslPath, table(wsl)), false);
  assert.equal(await shellHasWork(42, gitBashPath, table([...gitBash, [50, 43, 'node.exe']])), true);
  assert.equal(await shellHasWork(42, wslPath, table([...wsl, [50, 43, 'node.exe']])), true);
  // Under another shell, a process of that name is work.
  const cmdPath = 'C:\\Windows\\System32\\cmd.exe';
  assert.equal(await shellHasWork(42, cmdPath, table([[42, 1, 'cmd.exe'], [43, 42, 'bash.exe']])), true);
  assert.equal(await shellHasWork(42, cmdPath, table([[42, 1, 'cmd.exe']])), false);
});

test('aux terminal ownership survives a live listing and promotion preserves the PTY and replay', () => {
  const events = [];
  const spawned = [];
  // Every aux terminal decision, as the host's alerts hear it.
  const decisions = [];
  const manager = create((event, data) => events.push({ event, data }), {
    spawn() {
      const terminal = { pid: 42, write() {}, resize() {}, kill() {}, onData(callback) { this.output = callback; }, onExit() {} };
      spawned.push(terminal); return terminal;
    },
  }, { replay: true, onAux: (id, aux) => decisions.push([id, aux]) });
  manager.spawn('parent');
  manager.spawn('aux', { aux: { parentId: 'parent' } });
  assert.deepEqual(decisions, [['parent', false], ['aux', true]]);
  assert.equal(manager.getAuxParentId('aux'), 'parent');
  assert.equal(manager.getAuxParentId('parent'), undefined);
  spawned[1].output('unsaved editor text');
  manager.list();
  assert.deepEqual(events.findLast(e => e.event === 'list').data.ptys[1].aux, { parentId: 'parent' });
  assert.equal(events.findLast(e => e.event === 'replay').data.data, 'unsaved editor text');
  manager.context({ op: 'promote', id: 'aux' }, 'promote-1');
  assert.deepEqual(decisions.at(-1), ['aux', false]);
  assert.equal(manager.getAuxParentId('aux'), undefined);
  manager.list();
  assert.equal(events.findLast(e => e.event === 'list').data.ptys[1].aux, undefined);
  assert.equal(spawned.length, 2);
  assert.equal(events.findLast(e => e.event === 'replay').data.data, 'unsaved editor text');
  manager.context({ op: 'promote', id: 'aux', restore: { parentId: 'parent' } }, 'restore-1');
  manager.list();
  assert.equal(events.findLast(e => e.event === 'list').data.ptys[1].aux.parentId, 'parent');
  assert.deepEqual(decisions.at(-1), ['aux', true]);
  const decided = decisions.length;
  manager.context({ op: 'promote', id: 'parent', restore: { parentId: 'parent' } }, 'invalid-self');
  assert.match(events.at(-1).data.error, /Invalid aux terminal owner/);
  // A refused promotion decides nothing.
  assert.equal(decisions.length, decided);
  manager.spawn('other');
  manager.context({ op: 'promote', id: 'other', restore: { parentId: 'parent' } }, 'invalid-duplicate');
  assert.match(events.at(-1).data.error, /Invalid aux terminal owner/);
  manager.killAll();
});

test('replay retains the complete bounded tail across unequal output chunks', () => {
  const events = [];
  let output;
  const manager = create((event, data) => events.push({ event, data }), {
    spawn: () => ({ pid: 42, write() {}, resize() {}, kill() {}, onData(callback) { output = callback; }, onExit() {} }),
  }, { replay: true });
  manager.spawn('terminal');
  output('a'.repeat(199999));
  output('bc');
  manager.list();
  assert.equal(events.findLast(e => e.event === 'replay').data.data, 'a'.repeat(199998) + 'bc');
  manager.killAll();
});

test('an aux terminal cannot own another aux terminal or reference an absent owner', () => {
  const events = []; let spawns = 0;
  const manager = create((event, data) => events.push({ event, data }), {
    spawn() { spawns++; return { pid: 42, write() {}, resize() {}, kill() {}, onData() {}, onExit() {} }; },
  });
  manager.spawn('parent');
  manager.spawn('aux', { aux: { parentId: 'parent' } });
  manager.spawn('nested', { aux: { parentId: 'aux' } });
  manager.spawn('orphan', { aux: { parentId: 'missing' } });
  assert.equal(spawns, 2);
  assert.deepEqual(events.filter(e => e.event === 'exit').map(e => e.data.id), ['nested', 'orphan']);
  manager.killAll();
});

// The host's resolver (`canonicalLocalDirectory`) is the only thing that may
// touch the path: a `stat` or `realpath` follows a link to a share.
test('directory opening touches the path only through the host resolver', async (t) => {
  const refuse = () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
  const stat = t.mock.method(fs, 'statSync', refuse);
  const realpath = t.mock.method(fs, 'realpathSync', refuse);
  const asked = [];
  const events = [];
  const manager = create((event, data) => events.push({ event, data }), { spawn() { throw new Error('unexpected spawn'); } }, {
    canonicalDirectory: async (path) => { asked.push(path); return null; },
  });
  const paths = [__dirname, '//host/share', '\\\\host\\share', '\\\\?\\C:\\repo', '../secret', '/tmp\0ignored', null];
  for (const path of paths) {
    await manager.context({ op: 'openDirectory', id: 'parent', path }, 'directory');
    assert.match(events.at(-1).data.error, /unavailable/, String(path));
  }
  assert.deepEqual(asked, paths);
  assert.equal(stat.mock.callCount(), 0);
  assert.equal(realpath.mock.callCount(), 0);
});

// A revealed file is named by a Tool, so only its folder is resolved, and only
// macOS's `open -R`, which never opens what it shows, is handed the file.
test('revealing a file resolves its folder and hands only macOS the file', async () => {
  for (const [platform, file, asksFor, opens = asksFor] of [
    ['darwin', '/repo/Evil.app', '/repo', '/repo/Evil.app'], ['linux', '/repo/a.html', '/repo'], ['linux', '/a.html', '/'],
    ['win32', 'C:\\repo\\a.exe', 'C:\\repo'], ['win32', '/c/repo/a.exe', 'C:\\repo'], ['win32', '//host/share/a', '//host/share/'],
    ['linux', 'a.html', '.'], ['linux', null, null],
  ]) {
    const asked = [];
    const opened = [];
    let resolved = true;
    const events = [];
    const manager = create((event, data) => { if (event === 'context') events.push(data); }, {
      spawn: () => ({ pid: 42, write() {}, resize() {}, kill() {}, onData() {}, onExit() {} }),
    }, { platform, openNative: (path, done) => { opened.push(path); done(null); }, canonicalDirectory: async (path) => { asked.push(path); return resolved ? path : null; } });
    manager.spawn('tool', { shell: platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : '/bin/sh', args: [] });
    await manager.context({ op: 'revealFile', id: 'tool', path: file }, 'reveal');
    assert.deepEqual(asked, [asksFor], String(file));
    if (asksFor !== null) assert.deepEqual(opened, [opens], String(file));
    resolved = false;
    opened.length = 0;
    await manager.context({ op: 'revealFile', id: 'tool', path: file }, 'refused');
    assert.match(events.at(-1).error, /unavailable/);
    assert.deepEqual(opened, []);
    manager.killAll();
  }
});

// `helper-terminal.json` is what an earlier build saved. Nothing here may read
// it, rewrite it, or let its command reach an aux terminal.
test('a stored aux terminal command reaches nothing: no answer, no write, no rewrite', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dor-aux-settings-'));
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = process.env.USERPROFILE = home;
  try {
    const stored = path.join(home, '.dormouse', 'helper-terminal.json');
    fs.mkdirSync(path.dirname(stored));
    const contents = JSON.stringify({ command: 'git status' });
    fs.writeFileSync(stored, contents);
    const events = [];
    const writes = [];
    const manager = create((event, data) => events.push({ event, data }), {
      spawn: () => ({ pid: 42, write: (data) => writes.push(data), resize() {}, kill() {}, onData() {}, onExit() {} }),
    });
    const answer = async (request) => {
      await manager.context(request, 'context');
      return events.findLast(e => e.event === 'context').data;
    };
    assert.deepEqual(await answer({ op: 'home' }), { requestId: 'context', home, hostname: os.hostname() });
    manager.spawn('parent');
    manager.spawn('aux', { aux: { parentId: 'parent' } });
    assert.equal(manager.getAuxParentId('aux'), 'parent');
    assert.deepEqual(writes, []);
    // An older webview's edit is refused, its shape otherwise harmless.
    assert.match((await answer({ op: 'settings', command: 'echo edited' })).error, /Unknown/);
    assert.equal(fs.readFileSync(stored, 'utf8'), contents);
    manager.spawn('older-parent');
    manager.spawn('older', { aux: { parentId: 'older-parent', command: 'git status' } });
    assert.equal(manager.getAuxParentId('older'), 'older-parent');
    manager.list();
    assert.deepEqual(events.findLast(e => e.event === 'list').data.ptys.find(pty => pty.id === 'older').aux, { parentId: 'older-parent' });
    assert.deepEqual(writes, []);
    manager.killAll();
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// A WSL pane reports Linux directories and Git Bash MSYS ones; the Windows
// host's Explorer needs the Windows path to the same directory.
test('a Windows pane\'s reported directory reaches the host as a Windows path', async () => {
  const asked = [];
  const manager = create(() => {}, {
    spawn: () => ({ pid: 42, write() {}, resize() {}, kill() {}, onData() {}, onExit() {} }),
  }, { platform: 'win32', canonicalDirectory: async (path) => { asked.push(path); return null; } });
  manager.spawn('wsl', { shell: 'C:\\Windows\\System32\\wsl.exe', args: ['-d', 'Ubuntu'] });
  manager.spawn('gitbash', { shell: 'C:\\Program Files\\Git\\bin\\bash.exe', args: [] });
  manager.spawn('pwsh', { shell: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', args: [] });
  const openedPath = async (id, path) => {
    await manager.context({ op: 'openDirectory', id, path }, 'host');
    return asked.at(-1);
  };
  // A distro's own directory is reachable only through its share, which the
  // resolver refuses: the host says so and never asks.
  const errors = [];
  const refusing = create((event, data) => { if (event === 'context' && data.error) errors.push(data.error); }, {
    spawn: () => ({ pid: 42, write() {}, resize() {}, kill() {}, onData() {}, onExit() {} }),
  }, { platform: 'win32', canonicalDirectory: async (path) => { asked.push(path); return null; } });
  refusing.spawn('wsl', { shell: 'C:\\Windows\\System32\\wsl.exe', args: ['-d', 'Ubuntu'] });
  asked.length = 0;
  await refusing.context({ op: 'openDirectory', id: 'wsl', path: '/home/me/app' }, 'host');
  assert.deepEqual(errors, ['Explorer opens only a WSL directory under /mnt']);
  assert.deepEqual(asked, []);
  refusing.killAll();
  assert.equal(await openedPath('wsl', '/mnt/c/Users/me'), 'C:\\Users\\me');
  assert.equal(await openedPath('wsl', '/mnt/d'), 'D:\\');
  assert.equal(await openedPath('gitbash', '/c/Users/me'), 'C:\\Users\\me');
  assert.equal(await openedPath('gitbash', 'C:\\Users\\me'), 'C:\\Users\\me');
  assert.equal(await openedPath('pwsh', '/home/me'), '/home/me');
  assert.equal(await openedPath('missing', '/home/me'), '/home/me');
  manager.killAll();
});

test('runsIn compares the shell process directory canonically, so a directory reached through a link still matches', { skip: process.platform === 'win32' }, async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dor-runs-in-')));
  const real = path.join(root, 'real');
  const link = path.join(root, 'link');
  const other = path.join(root, 'other');
  fs.mkdirSync(real);
  fs.mkdirSync(other);
  fs.symlinkSync(real, link);
  const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: link, stdio: 'ignore' });
  t.after(() => { child.kill(); fs.rmSync(root, { recursive: true, force: true }); });
  const events = [];
  const manager = create((event, data) => events.push({ event, data }), {
    spawn: () => ({ pid: child.pid, write() {}, resize() {}, kill() {}, onData() {}, onExit() {} }),
  }, { canonicalDirectory: (dir) => fs.promises.realpath(dir).catch(() => null) });
  manager.spawn('shell');
  const runsIn = async (dir) => {
    await manager.context({ op: 'runsIn', id: 'shell', path: dir }, 'runs-in');
    return events.findLast(e => e.event === 'context').data.runsIn;
  };
  assert.equal(await runsIn(link), true);
  assert.equal(await runsIn(real), true);
  assert.equal(await runsIn(other), false);
  assert.equal(await runsIn(path.join(root, 'missing')), false);
});

test('the agent lookup reads MSYS processes once per table read, and only for a shell the table shows no agent', async () => {
  const reads = [];
  const events = [];
  let pid = 0;
  const shells = { 100: 'C:\\Git\\bin\\bash.exe', 200: 'C:\\Git\\bin\\bash.exe', 300: 'C:\\Git\\bin\\bash.exe', 400: 'C:\\Windows\\System32\\cmd.exe' };
  const manager = create((event, data) => events.push({ event, data }), {
    spawn: () => ({ pid: (pid += 100), process: 'shell', write() {}, resize() {}, kill() {}, onData() {}, onExit() {} }),
  }, {
    platform: 'win32',
    // 100 and 200 ran a shim, whose `sh` has no parent; 300 ran the agent itself; 400 runs none.
    readTable: async () => { reads.push('table'); return [
      [100, 1, 'bash.exe'], [111, 110, 'claude.exe'], [200, 1, 'bash.exe'], [211, 210, 'claude.exe'],
      [300, 1, 'bash.exe'], [311, 300, 'claude.exe'], [400, 1, 'cmd.exe'],
    ]; },
    readMsys: (shell) => {
      if (!/bash/.test(shell)) return undefined;
      reads.push('msys');
      return Promise.resolve([[10, 1, 100], [11, 10, 111], [20, 1, 200], [21, 20, 211]]);
    },
    processAlive: () => true,
  });
  for (const [id, shell] of Object.entries(shells)) manager.spawn(id, { shell });
  const agent = async (id) => {
    await manager.context({ op: 'agent', id, commands: ['claude'], run: 1 }, id);
    return events.findLast((e) => e.event === 'context' && e.data.requestId === id).data.agent;
  };
  assert.deepEqual(await agent('300'), { pid: 311 });
  assert.deepEqual(reads.splice(0), ['table']);
  // In flight together, whichever shell asks first; then each answer is kept.
  assert.deepEqual(await Promise.all(['400', '100', '200'].map(agent)), [null, { pid: 111 }, { pid: 211 }]);
  assert.deepEqual(await Promise.all(['100', '200'].map(agent)), [{ pid: 111 }, { pid: 211 }]);
  assert.deepEqual(reads, ['table', 'msys']);
  manager.killAll();
});

test('the agent lookup reads the process table once per settled command run and foreground process, and keeps a found agent while it lives', async () => {
  const scans = [];
  let found = null;
  let alive = true;
  const events = [];
  const pty = { pid: 100, process: 'zsh', write() {}, resize() {}, kill() {}, onData() {}, onExit() {} };
  const manager = create((event, data) => events.push({ event, data }), { spawn: () => pty }, {
    readTable: async () => { scans.push(1); return found ? [[100, 1, 'zsh'], [found.pid, 100, found.command]] : [[100, 1, 'zsh']]; },
    processAlive: () => alive,
  });
  manager.spawn('shell');
  const agent = async (run) => {
    await manager.context({ op: 'agent', id: 'shell', commands: ['claude'], run }, 'agent');
    return events.findLast(e => e.event === 'context').data.agent;
  };
  assert.equal(await agent(1), null);
  assert.equal(await agent(1), null);
  assert.equal(scans.length, 1);
  // The run's foreground process changing (its agent exec'd) drops the miss.
  pty.process = 'claude';
  found = { pid: 200, command: 'claude' };
  assert.deepEqual(await agent(1), { pid: 200 });
  assert.deepEqual(await agent(1), { pid: 200 });
  assert.equal(scans.length, 2);
  // A found agent is kept for its own run only, and only while it lives.
  assert.deepEqual(await agent(2), { pid: 200 });
  assert.equal(scans.length, 3);
  alive = false;
  found = null;
  assert.equal(await agent(2), null);
  assert.equal(scans.length, 4);
  // A run this young may not have exec'd its agent yet, so its miss is not kept.
  const fresh = Date.now();
  assert.equal(await agent(fresh), null);
  assert.equal(await agent(fresh), null);
  assert.equal(scans.length, 6);
  // Lookups in flight together share one table read.
  await Promise.all([agent(fresh), agent(fresh)]);
  assert.equal(scans.length, 7);
  manager.killAll();
});
