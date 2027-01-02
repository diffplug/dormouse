import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../dist/cli.js';
import { NODE_HOST } from '../dist/node-host.js';
import { nodeChats } from '../dist/chat.js';

const lines = (...entries) => entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';

/** A Tool's chats command, as dor-tools' PROTOCOL.md -> Chat owners has it answer: three chats,
 *  a subagent among them, logging each request and whether it was handed a Tool key. */
const OWNER = `
const { appendFileSync } = require('node:fs');
let input = '';
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  const request = JSON.parse(input);
  appendFileSync(process.env.OWNER_LOG, JSON.stringify({ ...request, key: process.env.DOR_TOOL_KEY ?? null, cwd: process.cwd() }) + '\\n');
  if (process.env.OWNER_MODE === 'down') return reply({ error: { code: 'unavailable', message: 'T3 Code is not running' } });
  if (process.env.OWNER_MODE === 'garbage') return process.stdout.write('not json');
  const chat = (id, updated, extra = {}) => ({ id, title: 'Thread ' + id, cwd: '/repo', updated, parent: null, subagent: false, open: ['env-1', id], ...extra });
  const chats = [
    chat('mcp:new', '2026-12-17T12:05:00.000Z'),
    chat('sub', '2026-12-17T12:04:00.000Z', { parent: 'mcp:new', subagent: true }),
    chat('import:codex:old', '2026-12-17T12:00:00.000Z'),
  ];
  const found = chats.find((entry) => entry.id === request.id) ?? null;
  if (request.verb === 'list') return reply({ chats: chats.filter((entry) => request.all || !entry.subagent) });
  if (request.verb === 'show') return reply({ chat: found });
  if (!found) return reply({ error: { code: 'not_found', message: 'no thread ' + request.id } });
  if (request.verb === 'read') return reply({ chat: found, messages: [{ role: 'user', text: 'ask' }, { role: 'tool', text: 'git status' }, { role: 'assistant', text: 'done' }] });
  reply({ chat: chat('fork-of-' + found.id, '2026-12-17T12:06:00.000Z') });
});
function reply(body) { process.stdout.write(JSON.stringify({ v: 1, ...body })); }
`;

/** A Claude store with one chat between the Tool's in time, and the Tool's command beside it. */
async function withOwner(run) {
  const dir = await mkdtemp(join(tmpdir(), 'dor-chat-tool-'));
  try {
    const project = join(dir, 'projects', '-repo');
    await mkdir(project, { recursive: true });
    const file = join(project, 'c1.jsonl');
    await writeFile(file, lines({ cwd: '/repo', entrypoint: 'cli', type: 'user', message: { content: 'ask' } }));
    const at = new Date(Date.UTC(2026, 11, 17, 12, 2));
    await utimes(file, at, at);
    const script = join(dir, 'owner.cjs');
    await writeFile(script, OWNER);
    const log = join(dir, 'owner.log');
    await writeFile(log, '');
    const requests = async () => (await readFile(log, 'utf8')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    await run({ env: { CLAUDE_CONFIG_DIR: dir, CODEX_HOME: join(dir, 'codex'), PWD: '/', OWNER_LOG: log, DOR_TOOL_KEY: 'callers-key' }, script, requests });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A host whose user file declares `ttt` as the `t3` owner, recording the Surfaces it is asked to open. */
function recordingClient(script, surfaces = []) {
  const calls = [];
  const ttt = { name: 'ttt', scope: 'user', description: null, shadowed: false, run: ['node', 'ttt.mjs'], render: 'iframe', port: 'announced', keyed: false, chats: { owner: 't3', run: [process.execPath, script] } };
  return {
    calls,
    async toolList(request) {
      calls.push(['toolList', request.global]);
      return { project: null, user: { path: '/u/dormouse.yml', found: true }, tools: [ttt, { ...ttt, name: 'other' }], warnings: [] };
    },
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
const host = { ...NODE_HOST, isDirectory: () => true, chats: nodeChats() };

test('a Tool\'s chats list among every owner\'s by when each changed, and alone with --owner', async () => {
  await withOwner(async ({ env, script, requests }) => {
    const client = recordingClient(script, [toolRow('surface:5', 'chat:t3_mcp:new'), toolRow('surface:6', 'chat:t3_bad/id'), toolRow('surface:7', 'chat:Pi_x')]);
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
    // The first Tool to declare an owner answers for it, from home, and never with the caller's key.
    assert.deepEqual([...new Set((await requests()).map((request) => [request.key, request.cwd].join()))], [`,${homedir()}`]);
    assert.deepEqual(client.calls.filter(([call]) => call === 'toolList').map(([, global]) => global), [true, true, true]);
    // Only a Tool row's well-formed handle survives a listing.
    const rows = JSON.parse((await runCli(['list', '--json'], { host, env, client })).stdout).surfaces;
    assert.deepEqual(rows.map((row) => row.chat), ['chat:t3_mcp:new', null, null]);
    const unknown = JSON.parse((await runCli(['chat', 'show', 'chat:pi_x', '--json'], { host, env, client })).stdout);
    assert.match(unknown.error.message, /unknown chat owner "pi"; owners are claude, codex, t3/);
  });
});

test('read and show ask the Tool; open starts it with the chat\'s args; fork has the Tool branch it', async () => {
  await withOwner(async ({ env, script, requests }) => {
    const run = async (client, ...args) => JSON.parse((await runCli([...args, '--json'], { host, env, client })).stdout);
    const showing = recordingClient(script, [toolRow('surface:5', 'chat:t3_mcp:new')]);
    const read = await run(showing, 'chat', 'read', 'chat:t3_mcp:new', '--full');
    assert.deepEqual(read.messages, [{ role: 'user', text: 'ask' }, { role: 'tool', text: 'git status' }, { role: 'assistant', text: 'done' }]);
    // One request reads the chat whole: its reply names the chat too.
    assert.deepEqual((await requests()).map((request) => request.verb), ['read']);
    assert.match((await run(showing, 'chat', 'read', 'chat:t3_missing')).error.message, /no such chat in t3's history/);
    assert.equal((await run(showing, 'chat', 'show', 'chat:t3_mcp:new')).name, 'Thread mcp:new');
    assert.match((await run(showing, 'chat', 'show', 'chat:t3_missing')).error.message, /no such chat in t3's history/);
    assert.deepEqual(await run(showing, 'chat', 'open', 'chat:t3_mcp:new'), { status: 'revealed', surface_id: 'surface:5', chat: 'chat:t3_mcp:new' });

    const none = recordingClient(script);
    assert.deepEqual(await run(none, 'chat', 'open', 'chat:t3_mcp:new'), { status: 'opened', command_state: 'unconfirmed', surface_id: 'surface:9', chat: 'chat:t3_mcp:new' });
    assert.deepEqual(none.calls.pop(), ['tool', { name: 'ttt', args: ['env-1', 'mcp:new'], global: true, fresh: false, minimized: false, focus: true, cwd: '/repo' }]);
    assert.deepEqual(await run(showing, 'chat', 'fork', 'surface:5'), { status: 'forked', command_state: 'unconfirmed', surface_id: 'surface:9', source_chat: 'chat:t3_mcp:new', chat: 'chat:t3_fork-of-mcp:new' });
    assert.deepEqual(showing.calls.pop()[1].args, ['env-1', 'fork-of-mcp:new']);
    assert.deepEqual((await requests()).filter((request) => request.verb === 'fork').map((request) => request.id), ['mcp:new']);
  });
});

test('an owner that cannot answer fails alone: OWNER_UNAVAILABLE, or its garbled reply, while the rest still list', async () => {
  await withOwner(async ({ env, script }) => {
    const run = async (mode, ...args) => JSON.parse((await runCli([...args, '--json'], { host, env: { ...env, OWNER_MODE: mode }, client: recordingClient(script) })).stdout);
    for (const mode of ['down', 'garbage']) {
      assert.deepEqual((await run(mode, 'chat', 'list')).chats.map((chat) => chat.chat), ['chat:claude_c1']);
    }
    assert.equal((await run('down', 'chat', 'list', '--owner', 't3')).error.code, 'OWNER_UNAVAILABLE');
    assert.equal((await run('down', 'chat', 'read', 'chat:t3_mcp:new')).error.code, 'OWNER_UNAVAILABLE');
    assert.match((await run('garbage', 'chat', 'read', 'chat:t3_mcp:new')).error.message, /ttt's chats command gave no reply dor could read/);
    // Never by a relative path, which would name a program in the caller's directory.
    const relative = recordingClient('./owner.cjs');
    relative.toolList = async () => ({ project: null, user: { path: '/u', found: true }, warnings: [], tools: [{ name: 'ttt', scope: 'user', description: null, shadowed: false, run: ['node'], render: 'iframe', port: 'announced', keyed: false, chats: { owner: 't3', run: ['./owner.cjs'] } }] });
    const planted = JSON.parse((await runCli(['chat', 'list', '--owner', 't3', '--json'], { host, env, client: relative })).stdout);
    assert.match(planted.error.message, /ttt's chats command cannot start: no \.\/owner\.cjs on PATH/);
  });
});

test('a verb that reaches only dor\'s own owners never asks the host for its Tools', async () => {
  await withOwner(async ({ env, script, requests }) => {
    const client = recordingClient(script, [{ id: 'surface:3', kind: 'terminal', title: 'claude', cwd: '/repo', chat: 'chat:claude_c1' }]);
    for (const args of [['chat', 'show', 'chat:claude_c1'], ['chat', 'read', 'chat:claude_c1'], ['chat', 'list', '--owner', 'claude']]) {
      assert.equal((await runCli([...args, '--json'], { host, env, client })).exitCode, 0, args.join(' '));
    }
    assert.deepEqual(client.calls.filter(([call]) => call === 'toolList'), []);
    assert.deepEqual(await requests(), []);
  });
});

test('without a host there are no Tools, so only dor\'s own owners answer', async () => {
  await withOwner(async ({ env }) => {
    const result = JSON.parse((await runCli(['chat', 'list', '--json'], { host, env })).stdout);
    assert.deepEqual(result.chats.map((chat) => chat.chat), ['chat:claude_c1']);
  });
});

test('a session a Tool\'s coordinator started is that Tool\'s chat, never its agent\'s, and only the marks dor cannot tell ask the host', async () => {
  await withOwner(async ({ env, script, requests }) => {
    await writeFile(join(env.CLAUDE_CONFIG_DIR, 'projects', '-repo', 'c2.jsonl'), lines({ cwd: '/repo', entrypoint: 't3-code', type: 'user', message: { content: 'ask' } }));
    const day = join(env.CODEX_HOME, 'sessions', '2026', '12', '17');
    await mkdir(day, { recursive: true });
    await writeFile(join(day, 'rollout-2026-12-17T12-03-00-x2.jsonl'), lines({ type: 'session_meta', payload: { id: 'x2', cwd: '/repo', source: 'vscode', originator: 'T3 Code', timestamp: '2026-12-17T12:03:00Z' } }));
    const declaring = (sessions) => {
      const client = recordingClient(script);
      const list = client.toolList;
      client.toolList = async (request) => {
        const reply = await list(request);
        return { ...reply, tools: reply.tools.map((tool) => ({ ...tool, chats: { ...tool.chats, ...(sessions ? { sessions } : {}) } })) };
      };
      return client;
    };
    const run = async (client, ...args) => JSON.parse((await runCli([...args, '--json'], { host, env, client })).stdout);
    const agents = async (client) => (await run(client, 'chat', 'list', '--all')).chats.map((chat) => chat.chat).filter((chat) => !chat.startsWith('chat:t3_'));

    const claiming = declaring({ claude: 't3-code', codex: 'T3 Code' });
    assert.deepEqual(await agents(claiming), ['chat:claude_c1']);
    assert.match((await run(claiming, 'chat', 'show', 'chat:claude_c2')).error.message, /no such chat in claude's history/);
    assert.match((await run(claiming, 'chat', 'read', 'chat:codex_x2')).error.message, /no such chat in codex's history/);
    // Unclaimed, each is its agent's chat again.
    assert.deepEqual(await agents(declaring(null)), ['chat:codex_x2', 'chat:claude_c2', 'chat:claude_c1']);
    // Those marks name no session dor tells itself, so even a Claude listing asks the host, but never the Tool.
    const before = (await requests()).length;
    const claudeOnly = declaring({ claude: 't3-code' });
    assert.deepEqual((await run(claudeOnly, 'chat', 'list', '--owner', 'claude')).chats.map((chat) => chat.chat), ['chat:claude_c1']);
    assert.deepEqual(claudeOnly.calls.filter(([call]) => call === 'toolList').length, 1);
    assert.equal((await requests()).length, before);
  });
});
