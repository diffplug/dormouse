import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { runCli } from '../dist/cli.js';
import { NODE_HOST } from '../dist/node-host.js';
import { nodeChats } from '../dist/chat.js';
import { nodeT3, T3ToolError } from '../dist/t3.js';

const lines = (...entries) => entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';

/** A T3 server, as its MCP tools answer: one project, a thread and its fork, and a subagent. */
function fakeT3({ items = [] } = {}) {
  const calls = [];
  let open = 0;
  const thread = (threadId, updatedAt, extra = {}) => ({ threadId, projectId: 'p1', title: `Thread ${threadId}`, updatedAt, parentThreadId: null, relationshipToParent: null, ...extra });
  const threads = [
    thread('mcp:new', '2026-12-17T12:05:00.000Z'),
    thread('sub', '2026-12-17T12:04:00.000Z', { parentThreadId: 'mcp:new', relationshipToParent: 'subagent' }),
    thread('import:codex:old', '2026-12-17T12:00:00.000Z'),
  ];
  const tools = {
    t3_project_list: () => ({ projects: [{ id: 'p1', workspaceRoot: '/repo' }], nextCursor: null }),
    // Two pages, so a listing follows the cursor.
    t3_thread_list: (args) => ({ threads: (args.includeSubagents ? threads : threads.filter((row) => row.relationshipToParent !== 'subagent')).slice(args.cursor ?? 0, (args.cursor ?? 0) + 1), nextCursor: (args.cursor ?? 0) + 1 < threads.length ? (args.cursor ?? 0) + 1 : null }),
    t3_thread_read: (args) => {
      const found = threads.find((row) => row.threadId === args.threadId);
      if (!found) throw new T3ToolError('thread_not_found', 'no such thread');
      // Newest first, as T3 pages without afterPosition: two items, oldest first, and where the earlier ones end.
      const older = items.filter((item) => item.position < (args.beforePosition ?? Infinity));
      const page = older.slice(-2);
      return { thread: found, items: page, hasMore: false, nextPosition: null, ...(older.length > page.length ? { earlierPosition: page[0].position } : {}) };
    },
    t3_environment_read: () => ({ environmentId: 'env-1' }),
    t3_thread_transfer: (args) => ({ sequence: 1, targetThreadId: `fork-of-${args.threadId}` }),
  };
  const connect = async (env, operate) => {
    if (env.T3_DOWN) return null;
    open++;
    return {
      async call(tool, args) {
        calls.push([tool, operate, args]);
        return tools[tool](args);
      },
      async close() { open--; },
    };
  };
  return { connect, calls, open: () => open };
}

/** A Claude store with one chat between T3's threads in time. */
async function withClaude(run) {
  const dir = await mkdtemp(join(tmpdir(), 'dor-chat-t3-'));
  try {
    const project = join(dir, 'projects', '-repo');
    await mkdir(project, { recursive: true });
    const file = join(project, 'c1.jsonl');
    await writeFile(file, lines({ cwd: '/repo', entrypoint: 'cli', type: 'user', message: { content: 'ask' } }));
    const at = new Date(Date.UTC(2026, 11, 17, 12, 2));
    await utimes(file, at, at);
    await run({ CLAUDE_CONFIG_DIR: dir, CODEX_HOME: join(dir, 'codex'), T3CODE_HOME: join(dir, 't3'), PWD: '/' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function recordingClient(surfaces = [], tools = [{ name: 'ttt' }]) {
  const calls = [];
  return {
    calls,
    async toolList() { return { project: null, user: { path: '/u/dormouse.yml', found: true }, tools, warnings: [] }; },
    async listSurfaces() { return { surfaces, workspaceId: 'workspace:1', windowRef: 'window:main' }; },
    async readSurface(request) { return { workspaceId: 'workspace:1', surfaceId: request.surface, text: 'screen' }; },
    async setSurface(request) {
      calls.push(['set', request]);
      return { workspaceId: 'workspace:1', surfaces: request.surfaces.map((surfaceId) => ({ surfaceId })) };
    },
    async toolSurface(request) {
      calls.push(['tool', request]);
      return { status: 'created', commandState: 'unconfirmed', surfaceId: 'surface:9', command: 'ttt', cwd: request.cwd, minimized: false, key: null };
    },
  };
}

const toolRow = (id, chat) => ({ id, kind: 'tool', title: 'ttt', view: 'paned', cwd: null, toolName: 'ttt', ...(chat ? { chat } : {}) });

test('T3 threads list among every owner\'s chats by when each changed, and alone with --owner t3', async () => {
  await withClaude(async (env) => {
    const t3 = fakeT3();
    const host = { ...NODE_HOST, isDirectory: () => true, chats: nodeChats(undefined, t3.connect) };
    const client = recordingClient([toolRow('surface:5', 'chat:t3_mcp:new'), toolRow('surface:6', 'chat:t3_bad/id'), toolRow('surface:7', 'chat:pi_x')]);
    const list = async (...flags) => JSON.parse((await runCli(['chat', 'list', ...flags, '--json'], { host, env, client })).stdout).chats;

    assert.deepEqual((await list()).map((chat) => [chat.chat, chat.cwd, chat.surfaces]), [
      ['chat:t3_mcp:new', '/repo', ['surface:5']],
      ['chat:claude_c1', '/repo', []],
      ['chat:t3_import:codex:old', '/repo', []],
    ]);
    assert.deepEqual((await list('--all', '--owner', 't3')).map((chat) => [chat.chat, chat.user, chat.parent, chat.transcript]), [
      ['chat:t3_mcp:new', true, null, null],
      ['chat:t3_sub', false, 'chat:t3_mcp:new', null],
      ['chat:t3_import:codex:old', true, null, null],
    ]);
    assert.deepEqual((await list('--live')).map((chat) => chat.chat), ['chat:t3_mcp:new']);
    // Only a Tool row's valid handle, of a known owner, survives a listing.
    const rows = JSON.parse((await runCli(['list', '--json'], { host, env, client })).stdout).surfaces;
    assert.deepEqual(rows.map((row) => row.chat), ['chat:t3_mcp:new', null, null]);
    assert.equal(t3.open(), 0);
  });
});

test('read gives a thread\'s messages, a recap, and one line per tool call, across pages', async () => {
  const t3 = fakeT3({ items: [
    { position: 0, type: 'user_message', text: 'ask' },
    { position: 1, type: 'reasoning', text: 'hidden' },
    { position: 2, type: 'command_execution', title: null, commandInput: 'git status\n--short', text: '$ git status' },
    { position: 3, type: 'assistant_message', text: 'long answer', textTruncated: true },
    { position: 4, type: 'compaction', text: 'what came before' },
    { position: 5, type: 'file_change', title: 'Edited a.ts', text: 'a.ts\n+1 -0' },
    { position: 6, type: 'some_future_item', text: 'skipped' },
  ] });
  const host = { ...NODE_HOST, chats: nodeChats(undefined, t3.connect) };
  const read = JSON.parse((await runCli(['chat', 'read', 'chat:t3_mcp:new', '--full', '--json'], { host, env: { PWD: '/' }, client: recordingClient() })).stdout);
  assert.deepEqual(read.messages, [
    { role: 'user', text: 'ask' },
    { role: 'tool', text: 'git status' },
    { role: 'assistant', text: 'long answer…' },
    { role: 'summary', text: 'what came before' },
    { role: 'tool', text: 'Edited a.ts' },
  ]);
  assert.equal(read.chat.transcript, null);
  assert.deepEqual(t3.calls.filter(([tool, , args]) => tool === 't3_thread_read' && args.maxCharsPerItem !== undefined).map(([, , args]) => args.beforePosition ?? 'newest'), ['newest', 5, 3, 1]);
});

test('open reveals a Tool showing a T3 chat, else opens the thread Tool; fork has T3 branch it', async () => {
  const t3 = fakeT3();
  const host = { ...NODE_HOST, isDirectory: () => true, chats: nodeChats(undefined, t3.connect) };
  const run = async (client, ...args) => JSON.parse((await runCli([...args, '--json'], { host, env: { PWD: '/' }, client })).stdout);

  const showing = recordingClient([toolRow('surface:5', 'chat:t3_mcp:new')]);
  assert.deepEqual(await run(showing, 'chat', 'open', 'chat:t3_mcp:new'), { status: 'revealed', surface_id: 'surface:5', chat: 'chat:t3_mcp:new' });
  // A Tool's chat is a Surface target too.
  await runCli(['read', 'chat:t3_mcp:new'], { host, env: { PWD: '/' }, client: showing });

  const none = recordingClient([]);
  assert.deepEqual(await run(none, 'chat', 'open', 'chat:t3_mcp:new'), { status: 'opened', command_state: 'unconfirmed', surface_id: 'surface:9', chat: 'chat:t3_mcp:new' });
  assert.deepEqual(none.calls.pop(), ['tool', { name: 'ttt', args: ['env-1', 'mcp:new'], global: true, fresh: false, minimized: false, focus: true, cwd: '/repo' }]);

  assert.deepEqual(await run(showing, 'chat', 'fork', 'surface:5'), { status: 'forked', command_state: 'unconfirmed', surface_id: 'surface:9', source_chat: 'chat:t3_mcp:new', chat: 'chat:t3_fork-of-mcp:new' });
  assert.deepEqual(showing.calls.pop()[1].args, ['env-1', 'fork-of-mcp:new']);
  // Only a fork's session may change threads.
  assert.deepEqual([...new Set(t3.calls.filter(([, operate]) => operate).map(([tool]) => tool))].sort(), ['t3_environment_read', 't3_thread_transfer']);
  assert.match((await run(none, 'chat', 'show', 'chat:t3_missing')).error.message, /no such chat in t3's history/);

  // Without dor-ttt's Tool, neither opens anything, and a fork leaves T3 no new thread.
  for (const tools of [[], [{ name: 'ttt', from: '/gone/dormouse.yml', broken: 'missing' }]]) {
    const bare = recordingClient([], tools);
    const transfers = t3.calls.filter(([tool]) => tool === 't3_thread_transfer').length;
    for (const verb of ['open', 'fork']) {
      const { error } = await run(bare, 'chat', verb, 'chat:t3_mcp:new');
      assert.equal(error.code, 'OWNER_UNAVAILABLE');
      assert.match(error.message, /dor-ttt/);
    }
    assert.deepEqual(bare.calls, []);
    assert.equal(t3.calls.filter(([tool]) => tool === 't3_thread_transfer').length, transfers);
  }
});

test('while T3 is not running, its chats fail with OWNER_UNAVAILABLE and the rest still list', async () => {
  await withClaude(async (env) => {
    const host = { ...NODE_HOST, chats: nodeChats(undefined, fakeT3().connect) };
    const down = { ...env, T3_DOWN: '1' };
    const run = async (...args) => JSON.parse((await runCli([...args, '--json'], { host, env: down, client: recordingClient() })).stdout);
    assert.deepEqual((await run('chat', 'list')).chats.map((chat) => chat.chat), ['chat:claude_c1']);
    assert.equal((await run('chat', 'list', '--owner', 't3')).error.code, 'OWNER_UNAVAILABLE');
    assert.equal((await run('chat', 'read', 'chat:t3_mcp:new')).error.code, 'OWNER_UNAVAILABLE');
  });
});

test('nodeT3 borrows a session from the t3 CLI, speaks MCP to the running server, and revokes it', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dor-t3-'));
  const log = join(dir, 'cli.log');
  const requests = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push([request.method, request.headers.authorization, request.headers['mcp-session-id'] ?? null, body && JSON.parse(body).method]);
    if (request.method === 'DELETE') return response.end();
    const message = JSON.parse(body);
    if (message.id === undefined) return response.writeHead(202).end();
    if (message.method === 'initialize') return response.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'mcp-1' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} }));
    const failure = message.params.name === 't3_thread_read';
    const result = failure
      ? { isError: true, content: [{ type: 'text', text: JSON.stringify({ code: 'thread_not_found', message: 'gone' }) }] }
      : { isError: false, structuredContent: { environmentId: 'env-1' } };
    // Streamed, as T3 may answer.
    response.writeHead(200, { 'content-type': 'text/event-stream' }).end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n\n`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const home = join(dir, 'home');
    await mkdir(join(home, 'userdata'), { recursive: true });
    await writeFile(join(home, 'userdata', 'server-runtime.json'), JSON.stringify({ origin: `http://127.0.0.1:${server.address().port}`, pid: process.pid }));
    const bin = join(dir, 'bin');
    await mkdir(bin);
    await writeFile(join(bin, 't3'), `#!/usr/bin/env node
require('node:fs').appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(' ') + '\\n');
if (process.argv[4] === 'issue') console.log(JSON.stringify({ sessionId: 's1', token: 'tok' }));
`);
    await chmod(join(bin, 't3'), 0o755);
    const env = { T3CODE_HOME: home, PATH: `${bin}${delimiter}${process.env.PATH}` };

    const session = await nodeT3(env, false);
    assert.deepEqual(await session.call('t3_environment_read', {}), { environmentId: 'env-1' });
    await assert.rejects(session.call('t3_thread_read', { threadId: 'x' }), (error) => error.code === 'thread_not_found' && /gone/.test(error.message));
    await session.close();
    const cli = (await readFile(log, 'utf8')).trim().split('\n');
    assert.match(cli[0], /^auth session issue --json --subject mcp-client --scope orchestration:read --ttl \S+ --label/);
    assert.equal(cli[1], 'auth session revoke s1');
    assert.deepEqual(requests.map(([method, auth, session, rpc]) => [method, auth, session, rpc]), [
      ['POST', 'Bearer tok', null, 'initialize'],
      ['POST', 'Bearer tok', 'mcp-1', 'notifications/initialized'],
      ['POST', 'Bearer tok', 'mcp-1', 'tools/call'],
      ['POST', 'Bearer tok', 'mcp-1', 'tools/call'],
      ['DELETE', 'Bearer tok', 'mcp-1', ''],
    ]);

    // A server off loopback is never reached.
    await writeFile(join(home, 'userdata', 'server-runtime.json'), JSON.stringify({ origin: 'http://192.168.1.20:3773', pid: process.pid }));
    await assert.rejects(nodeT3(env, false), (error) => error.code === 'OWNER_UNAVAILABLE' && /192\.168\.1\.20/.test(error.message));
    assert.equal((await readFile(log, 'utf8')).trim().split('\n').length, cli.length, 'no session is issued for it');

    // No live server: no session is borrowed.
    await writeFile(join(home, 'userdata', 'server-runtime.json'), JSON.stringify({ origin: 'http://127.0.0.1:1', pid: 2 ** 22 + 1 }));
    assert.equal(await nodeT3(env, false), null);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
