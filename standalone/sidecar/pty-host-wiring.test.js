const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { create } = require('./pty-core');

/** VS Code's pty host on a fake `node-pty`: its `process.on` handlers. */
function loadPtyHost(pty, send) {
  const handlers = {};
  const path = require.resolve('../../vscode-ext/src/pty-host.js');
  runInNewContext(readFileSync(path, 'utf8'), {
    __dirname: require('node:path').dirname(path),
    require(id) {
      if (id === 'path') return require('node:path');
      if (id.endsWith('node-pty')) return pty;
      if (id.endsWith('pty-core.js')) return { create };
      if (id.endsWith('dor-control-server.js')) return { createDorControlServer: () => null };
      if (id.endsWith('local-directory')) return { canonicalLocalDirectory: async () => null, resolveBinaryPath: () => undefined };
      // Without it every OSC 367 reaches the extension host's buffers as output.
      if (id === '../../lib/src/lib/tool-message-splitter') return { createToolMessageSplitter: () => (read) => [read.slice(0, 1), { tool: read.slice(1) }] };
      throw new Error(`Unexpected module: ${id}`);
    },
    process: { env: {}, on(event, fn) { handlers[event] = fn; }, send },
  });
  return handlers;
}

test('VS Code gracefulKill dispatches named PTYs to the shared core and acknowledges exit', async () => {
  const messages = [];
  const killed = [];
  let doneResolve;
  const done = new Promise(resolve => { doneResolve = resolve; });
  const pty = { spawn() {
    let exit;
    return {
      pid: 7, onData() {}, onExit(fn) { exit = fn; },
      kill(signal) { killed.push(signal); setImmediate(() => exit({ exitCode: 0 })); },
    };
  } };
  const handlers = loadPtyHost(pty, (message) => { messages.push(message); if (message.type === 'gracefulKillDone') doneResolve(); });
  handlers.message({ type: 'spawn', id: 'one' });
  handlers.message({ type: 'spawn', id: 'two' });
  handlers.message({ type: 'gracefulKill', ids: ['one'], timeout: 1_000, requestId: 'deactivate' });
  await done;
  assert.equal(killed.length, 1);
  assert.deepEqual(messages.filter(message => message.type === 'exit').map(message => message.id), ['one']);
  assert.equal(messages.at(-1).type, 'gracefulKillDone');
  assert.equal(messages.at(-1).requestId, 'deactivate');
});

test('VS Code\'s pty host takes Tool messages out of the output with the shared splitter', () => {
  const messages = [];
  let output;
  const pty = { spawn() { return { pid: 7, onData(fn) { output = fn; }, onExit() {}, kill() {} }; } };
  const handlers = loadPtyHost(pty, (message) => messages.push(message));
  handlers.message({ type: 'spawn', id: 'one' });
  output('ab');
  // Copied out of the vm's realm, whose objects have their own prototypes.
  assert.deepEqual(JSON.parse(JSON.stringify(messages.filter(message => message.type === 'data' || message.type === 'tool'))), [
    { type: 'data', id: 'one', data: 'a' },
    { type: 'tool', id: 'one', body: 'b' },
  ]);
});
