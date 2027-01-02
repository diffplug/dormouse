import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, open, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runCli } from '../dist/cli.js';
import { NODE_HOST } from '../dist/node-host.js';
import { nodeChats } from '../dist/chat.js';
import { windowsFileHolders } from '../dist/windows-file-holders.js';

const lines = (...entries) => entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';

/** The chats' directory, absolute on every platform: `--cwd /repo` is `C:\repo` on Windows. */
const REPO = resolve('/repo');

/** A Claude config dir and a Codex home holding one chat each, plus the runs a listing hides. */
async function withStores(run) {
  const dir = await mkdtemp(join(tmpdir(), 'dor-chat-'));
  const claude = join(dir, 'claude');
  const codex = join(dir, 'codex');
  try {
    const project = join(claude, 'projects', '-repo');
    await mkdir(project, { recursive: true });
    const at = { cwd: REPO, entrypoint: 'cli', sessionId: 'c1' };
    await writeFile(join(project, 'c1.jsonl'), lines(
      { type: 'ai-title', aiTitle: 'Generated' },
      { ...at, type: 'user', message: { role: 'user', content: 'first ask' } },
      { ...at, type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: 'first answer' }] } },
      { ...at, type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls\n  -la' } }] } },
      { ...at, type: 'user', message: { content: [{ type: 'tool_result', content: 'file.txt' }] } },
      { ...at, type: 'some-future-entry', payload: 42 },
      { ...at, type: 'user', isCompactSummary: true, message: { content: 'what came before' } },
      { ...at, type: 'user', message: { content: [{ type: 'text', text: 'second ask' }] } },
      { ...at, type: 'assistant', message: { content: [{ type: 'text', text: 'second answer' }] } },
      { type: 'custom-title', customTitle: 'Named by me' },
    ) + 'not json\n');
    await writeFile(join(project, 'sdk.jsonl'), lines({ type: 'user', entrypoint: 'sdk-cli', cwd: '/repo', message: { content: 'headless' } }));

    const day = join(codex, 'sessions', '2026', '12', '17');
    await mkdir(day, { recursive: true });
    const meta = (id, source, extra = {}) => ({ type: 'session_meta', payload: { id, cwd: '/other', source, timestamp: '2026-12-17T10:00:00Z', ...extra } });
    const item = (item) => ({ type: 'event_msg', payload: { type: 'item_completed', item } });
    await writeFile(join(day, 'rollout-2026-12-17T10-00-00-x1.jsonl'), lines(
      meta('x1', 'cli'),
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions' }] } },
      item({ type: 'UserMessage', content: [{ type: 'text', text: 'codex ask' }] }),
      item({ type: 'Reasoning', summary_text: ['hidden'] }),
      item({ type: 'CommandExecution', command: ['/bin/zsh', '-lc', 'git status'], parsed_cmd: [{ cmd: 'git status' }] }),
      item({ type: 'AgentMessage', content: [{ type: 'Text', text: 'codex answer' }] }),
    ));
    await writeFile(join(day, 'rollout-2026-12-17T10-01-00-x2.jsonl'), lines(meta('x2', { subagent: { other: 'guardian' } }, { parent_thread_id: 'x1' })));
    await writeFile(join(codex, 'session_index.jsonl'), lines({ id: 'x1', thread_name: 'Old name' }, { id: 'x1', thread_name: 'Codex thread' }));

    // Newest first: the Codex chat, then its subagent, then Claude's.
    const touch = (path, minutes) => utimes(path, new Date(Date.UTC(2026, 11, 17, 12, minutes)), new Date(Date.UTC(2026, 11, 17, 12, minutes)));
    await touch(join(project, 'c1.jsonl'), 1);
    await touch(join(project, 'sdk.jsonl'), 0);
    await touch(join(day, 'rollout-2026-12-17T10-00-00-x1.jsonl'), 3);
    await touch(join(day, 'rollout-2026-12-17T10-01-00-x2.jsonl'), 2);

    // No T3 runs in `T3CODE_HOME`, so a listing never reaches this machine's.
    await run({ env: { CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex, T3CODE_HOME: join(dir, 't3'), PWD: '/' }, claude, codex });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function client(surfaces = []) {
  return {
    async toolList() {
      return { project: null, user: { path: '/u/dormouse.yml', found: true }, tools: [], warnings: [] };
    },
    async listSurfaces() {
      return { surfaces, workspaceId: 'workspace:1', windowRef: 'window:main' };
    },
    async readSurface(request) {
      // As the host does, refusing what is not a Surface handle.
      if (!request.surface.startsWith('surface:')) throw new Error(`'${request.surface}' is not a Surface handle; use surface:<n>`);
      return { workspaceId: 'workspace:1', surfaceId: request.surface, text: `screen of ${request.surface} (${request.lines ?? 'all'} lines)` };
    },
  };
}

const terminal = (id, agent) => ({ id, kind: 'terminal', title: id, view: 'paned', cwd: '/repo', ...(agent ? { agent } : {}) });

test('a Codex run the Codex plugin for Claude Code started to hand off work lists only with --all', async () => {
  await withStores(async ({ env, codex }) => {
    const file = join(codex, 'sessions', '2026', '12', '17', 'rollout-2026-12-17T12-04-00-x3.jsonl');
    await writeFile(file, lines({ type: 'session_meta', payload: { id: 'x3', cwd: '/repo', source: 'vscode', originator: 'Claude Code', timestamp: '2026-12-17T12:04:00Z' } }));
    await utimes(file, new Date(Date.UTC(2026, 11, 17, 12, 4)), new Date(Date.UTC(2026, 11, 17, 12, 4)));
    const list = async (...flags) => JSON.parse((await runCli(['chat', 'list', '--owner', 'codex', ...flags, '--json'], { host: NODE_HOST, env, client: client() })).stdout).chats.map((chat) => [chat.chat, chat.user]);
    assert.deepEqual(await list(), [['chat:codex_x1', true]]);
    assert.deepEqual((await list('--all'))[0], ['chat:codex_x3', false]);
  });
});

test('the chats a person started, newest first, with the Surfaces showing them', async () => {
  await withStores(async ({ env, claude }) => {
    await mkdir(join(claude, 'sessions'));
    await writeFile(join(claude, 'sessions', '42.json'), JSON.stringify({ pid: 42, sessionId: 'c1' }));
    const options = { host: NODE_HOST, env, client: client([terminal('surface:3', { owner: 'claude', pid: 42 }), terminal('surface:4')]) };

    const listed = JSON.parse((await runCli(['chat', 'list', '--json'], options)).stdout).chats;
    assert.deepEqual(listed.map((chat) => [chat.chat, chat.name, chat.surfaces]), [
      ['chat:codex_x1', 'Codex thread', []],
      ['chat:claude_c1', 'Named by me', ['surface:3']],
    ]);

    const all = JSON.parse((await runCli(['chat', 'list', '--all', '--json'], options)).stdout).chats;
    assert.deepEqual(all.map((chat) => [chat.chat, chat.user, chat.parent]), [
      ['chat:codex_x1', true, null],
      ['chat:codex_x2', false, 'chat:codex_x1'],
      ['chat:claude_c1', true, null],
      ['chat:claude_sdk', false, null],
    ]);

    const filtered = async (...flags) => JSON.parse((await runCli(['chat', 'list', ...flags, '--json'], options)).stdout).chats.map((chat) => chat.chat);
    assert.deepEqual(await filtered('--live'), ['chat:claude_c1']);
    assert.deepEqual(await filtered('--owner', 'codex'), ['chat:codex_x1']);
    assert.deepEqual(await filtered('--cwd', '/repo'), ['chat:claude_c1']);
    assert.deepEqual(await filtered('--limit', '1'), ['chat:codex_x1']);
  });
});

test('a Claude chat whose first message outgrows the head slice still lists as a person\'s, in its directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dor-chat-'));
  try {
    const project = join(dir, 'claude', 'projects', '-repo');
    await mkdir(project, { recursive: true });
    const at = { cwd: REPO, entrypoint: 'cli', sessionId: 'big' };
    // `message` precedes the metadata in a real entry, so a cut-off line keeps none of it.
    await writeFile(join(project, 'big.jsonl'), lines(
      { type: 'user', message: { content: [{ type: 'image', source: { data: 'A'.repeat(300 * 1024) } }] }, ...at },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'a screenshot' }] }, ...at },
    ));
    const env = { CLAUDE_CONFIG_DIR: join(dir, 'claude'), CODEX_HOME: join(dir, 'codex'), T3CODE_HOME: join(dir, 't3'), PWD: '/' };
    const listed = JSON.parse((await runCli(['chat', 'list', '--cwd', '/repo', '--json'], { host: NODE_HOST, env, client: client() })).stdout).chats;
    assert.deepEqual(listed.map((chat) => chat.chat), ['chat:claude_big']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('history holds up to what agents actually write: resumed rollouts, copies, images, old and malformed entries', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dor-chat-'));
  try {
    const claude = join(dir, 'claude');
    const codex = join(dir, 'codex');
    const project = join(claude, 'projects', '-repo');
    await mkdir(project, { recursive: true });
    // No entrypoint: written before the field existed, by the CLI. A null block is skipped, not fatal.
    const at = { cwd: '/repo', sessionId: 'old' };
    await writeFile(join(project, 'old.jsonl'), lines(
      { ...at, type: 'user', message: { content: 'text ask' } },
      { ...at, type: 'assistant', message: { content: [null, { type: 'text', text: 'text answer' }] } },
      { ...at, type: 'user', message: { content: [{ type: 'image', source: { data: 'AAAA' } }] } },
      { ...at, type: 'assistant', message: { content: [{ type: 'text', text: 'image answer' }] } },
    ));
    const day = join(codex, 'sessions', '2026', '12', '17');
    await mkdir(day, { recursive: true });
    await mkdir(join(codex, 'archived_sessions'), { recursive: true });
    const id = '019b0000-0000-7000-8000-aaaaaaaaaaaa';
    const event = (type, message) => ({ type: 'event_msg', payload: { type, message } });
    const item = (item) => ({ type: 'event_msg', payload: { type: 'item_completed', item } });
    // Begun in Codex's legacy history mode (message events, items only for what has none),
    // resumed in paginated mode (message items, no events).
    const rollout = lines(
      { type: 'session_meta', payload: { id, cwd: '/repo', source: 'cli', timestamp: '2026-12-17T10:00:00Z' } },
      event('user_message', 'old ask'),
      { type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: 'git status' }) } },
      { type: 'response_item', payload: { type: 'web_search_call', status: 'completed', action: { type: 'search', query: 'node readline' } } },
      item({ type: 'ImageView', path: '/legacy.png' }),
      event('agent_message', 'yes'),
      item({ type: 'Plan', plan: [] }),
      event('user_message', 'more'), event('agent_message', 'done'),
      item({ type: 'UserMessage', content: [{ type: 'text', text: 'new ask' }, { type: 'local_image', path: '/s.png' }] }),
      { type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: 'ls' }) } },
      item({ type: 'CommandExecution', command: ['/bin/zsh', '-lc', 'ls'], parsed_cmd: [{ cmd: 'ls' }] }),
      item({ type: 'SomeFutureItem' }),
      item({ type: 'AgentMessage', content: [{ type: 'Text', text: 'yes' }] }),
    );
    await writeFile(join(day, `rollout-2026-12-17T10-00-00-${id}.jsonl`), rollout);
    await writeFile(join(codex, 'archived_sessions', `rollout-2026-12-17T10-00-00-${id}.jsonl`), rollout);
    const options = { host: NODE_HOST, env: { CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex, T3CODE_HOME: join(claude, 't3'), PWD: '/' }, client: client() };
    const json = async (...args) => JSON.parse((await runCli(['chat', ...args, '--json'], options)).stdout);

    assert.deepEqual((await json('list')).chats.map((chat) => chat.chat).sort(), ['chat:claude_old', `chat:codex_${id}`]);
    assert.deepEqual((await json('read', 'chat:claude_old', '--turns', '1')).messages, [{ role: 'user', text: '[image]' }, { role: 'assistant', text: 'image answer' }]);
    const codexRead = await json('read', `chat:codex_${id}`, '--full');
    assert.deepEqual(codexRead.messages.map((message) => message.text), ['old ask', 'exec_command: git status', 'web_search: node readline', 'yes', 'more', 'done', 'new ask\n[image]', 'CommandExecution: ls', 'yes']);
    // A file name's tail is not an id.
    const partial = await runCli(['chat', 'show', 'chat:codex_aaaaaaaaaaaa', '--json'], options);
    assert.match(JSON.parse(partial.stdout).error.message, /no such chat/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('read gives the latest turns: messages and one line per tool call, nothing it does not recognize', async () => {
  await withStores(async ({ env }) => {
    const options = { host: NODE_HOST, env, client: client() };
    const full = JSON.parse((await runCli(['chat', 'read', 'chat:claude_c1', '--full', '--json'], options)).stdout);
    assert.deepEqual(full.messages, [
      { role: 'user', text: 'first ask' },
      { role: 'assistant', text: 'first answer' },
      { role: 'tool', text: 'Bash: ls -la' },
      { role: 'summary', text: 'what came before' },
      { role: 'user', text: 'second ask' },
      { role: 'assistant', text: 'second answer' },
    ]);
    assert.equal(full.total_turns, 3);

    const latest = JSON.parse((await runCli(['chat', 'read', 'chat:claude_c1', '--turns', '1', '--json'], options)).stdout);
    assert.deepEqual(latest.messages.map((message) => message.text), ['second ask', 'second answer']);

    // Codex: the completed items win over the older event stream that repeats them.
    const codex = JSON.parse((await runCli(['chat', 'read', 'chat:codex_x1', '--json'], options)).stdout);
    assert.deepEqual(codex.messages, [
      { role: 'user', text: 'codex ask' },
      { role: 'tool', text: 'CommandExecution: git status' },
      { role: 'assistant', text: 'codex answer' },
    ]);

    const text = (await runCli(['chat', 'read', 'chat:codex_x1'], options)).stdout;
    assert.match(text, /^chat:codex_x1 {2}"Codex thread"\n/);
    assert.match(text, /── user ──\ncodex ask\n\n── assistant ──\n→ CommandExecution: git status\ncodex answer\n/);
  });
});

test('a Surface target means the chat it shows; read falls back to its screen, show fails with NO_CHAT', async () => {
  await withStores(async ({ env, claude }) => {
    await mkdir(join(claude, 'sessions'));
    await writeFile(join(claude, 'sessions', '42.json'), JSON.stringify({ pid: 42, sessionId: 'c1' }));
    const options = { host: NODE_HOST, env, client: client([terminal('surface:3', { owner: 'claude', pid: 42 }), terminal('surface:4')]) };

    const shown = JSON.parse((await runCli(['chat', 'show', 'surface:3', '--json'], options)).stdout);
    assert.equal(shown.chat, 'chat:claude_c1');
    assert.deepEqual(shown.surfaces, ['surface:3']);

    const screen = await runCli(['chat', 'read', 'surface:4'], options);
    assert.equal(screen.stdout, 'surface:4 shows no chat; its screen and scrollback follow.\nscreen of surface:4 (200 lines)\n');

    const none = await runCli(['chat', 'show', 'surface:4', '--json'], options);
    assert.equal(JSON.parse(none.stdout).error.code, 'NO_CHAT');
  });
});

test('handles are refused without an owner, and never reach outside the store', async () => {
  await withStores(async ({ env }) => {
    const options = { host: NODE_HOST, env, client: client() };
    const code = async (...args) => JSON.parse((await runCli([...args, '--json'], options)).stdout).error?.code;
    assert.equal(await code('chat', 'read', 'chat:c1'), 'INVALID_ARGUMENT');
    assert.equal(await code('chat', 'read', 'chat:pi_abc'), 'INVALID_ARGUMENT');
    assert.equal(await code('chat', 'read', '3'), 'COMMAND_FAILED');
    assert.equal(await code('chat', 'show', 'chat:claude_missing'), 'COMMAND_FAILED');
    assert.equal(await nodeChats().find('claude', '../-repo/c1', env), null);
    assert.equal(await code('chat', 'list', '--turns', '2'), 'COMMAND_FAILED');
  });
});

/** A client that records what `open`, `fork`, and the Surface verbs ask of the host. */
function recordingClient(surfaces) {
  const calls = [];
  return {
    calls,
    ...client(surfaces),
    async setSurface(request) {
      calls.push(['set', request]);
      return { workspaceId: 'workspace:1', surfaces: request.surfaces.map((surfaceId) => ({ surfaceId })) };
    },
    async splitSurface(request) {
      calls.push(['split', request]);
      return { status: 'created', commandState: 'unconfirmed', surfaceId: 'surface:9', direction: 'right', minimized: false, command: request.command };
    },
    async readSurface(request) {
      calls.push(['read', request.surface]);
      return { workspaceId: 'workspace:1', surfaceId: request.surface, text: 'screen' };
    },
  };
}

test('open reveals the Surface showing a chat, else resumes it where it started; fork always branches', async () => {
  await withStores(async ({ env, claude }) => {
    await mkdir(join(claude, 'sessions'));
    await writeFile(join(claude, 'sessions', '42.json'), JSON.stringify({ pid: 42, sessionId: 'c1' }));
    const host = recordingClient([terminal('surface:3', { owner: 'claude', pid: 42 })]);
    const gone = new Set();
    const cli = { ...NODE_HOST, isDirectory: (path) => !gone.has(path) };
    const run = async (...args) => JSON.parse((await runCli([...args, '--json'], { host: cli, env, client: host })).stdout);

    assert.deepEqual(await run('chat', 'open', 'chat:claude_c1'), { status: 'revealed', surface_id: 'surface:3', chat: 'chat:claude_c1' });
    assert.deepEqual(host.calls.pop(), ['set', { surfaces: ['surface:3'], focus: true }]);

    assert.deepEqual(await run('chat', 'open', 'chat:codex_x1'), { status: 'opened', command_state: 'unconfirmed', surface_id: 'surface:9', chat: 'chat:codex_x1' });
    const [, opened] = host.calls.pop();
    assert.deepEqual([opened.command, opened.cwd, opened.focus], [['codex', 'resume', 'x1'], '/other', true]);
    gone.add('/other');
    assert.match((await run('chat', 'open', 'chat:codex_x1')).error.message, /started in \/other, which no longer exists/);
    assert.equal(host.calls.length, 0);

    assert.equal((await run('chat', 'open', 'chat:codex_x1', '--no-start')).error.code, 'COMMAND_FAILED');

    assert.deepEqual(await run('chat', 'fork', 'surface:3'), { status: 'forked', command_state: 'unconfirmed', surface_id: 'surface:9', source_chat: 'chat:claude_c1' });
    const [, forked] = host.calls.pop();
    assert.deepEqual([forked.command, forked.cwd, forked.focus], [['claude', '--fork-session', '--resume', 'c1'], REPO, false]);
    await run('chat', 'fork', 'surface:3', '--focus');
    assert.equal(host.calls.pop()[1].focus, true);
  });
});

test('open refuses to resume a chat when its owner\'s live records cannot be read', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  await withStores(async ({ env, claude }) => {
    await mkdir(join(claude, 'sessions'), { mode: 0o000 });
    try {
      const host = recordingClient([]);
      const cli = { ...NODE_HOST, isDirectory: () => true };
      const result = JSON.parse((await runCli(['chat', 'open', 'chat:claude_c1', '--json'], { host: cli, env, client: host })).stdout);
      assert.match(result.error.message, /cannot tell whether a process here runs chat:claude_c1/);
      assert.equal(host.calls.length, 0);
    } finally {
      await chmod(join(claude, 'sessions'), 0o755);
    }
  });
});

test('Surface verbs read a chat handle as the one Surface showing it', async () => {
  await withStores(async ({ env, claude }) => {
    await mkdir(join(claude, 'sessions'));
    await writeFile(join(claude, 'sessions', '42.json'), JSON.stringify({ pid: 42, sessionId: 'c1' }));
    await writeFile(join(claude, 'sessions', '43.json'), JSON.stringify({ pid: 43, sessionId: 'c1' }));
    const one = recordingClient([terminal('surface:3', { owner: 'claude', pid: 42 })]);
    await runCli(['read', 'chat:claude_c1'], { host: NODE_HOST, env, client: one });
    assert.deepEqual(one.calls.pop(), ['read', 'surface:3']);
    // Any Surface target, not only the Surface verbs': split's --from among them.
    await runCli(['split', '--from', 'chat:claude_c1', '--json'], { host: NODE_HOST, env, client: one });
    assert.equal(one.calls.pop()[1].surface, 'surface:3');
    await runCli(['set', 'surface:7', 'chat:claude_c1', '--todo', 'on'], { host: NODE_HOST, env, client: one });
    assert.deepEqual(one.calls.pop()[1].surfaces, ['surface:7', 'surface:3']);

    const error = async (surfaces, target) => JSON.parse((await runCli(['read', target, '--json'], { host: NODE_HOST, env, client: recordingClient(surfaces) })).stdout).error.message;
    assert.match(await error([], 'chat:claude_c1'), /no Surface in this Window shows chat:claude_c1; dor chat open/);
    const two = [terminal('surface:3', { owner: 'claude', pid: 42 }), terminal('surface:4', { owner: 'claude', pid: 43 })];
    assert.match(await error(two, 'chat:claude_c1'), /several Surfaces show chat:claude_c1: surface:3, surface:4/);
  });
});

test('open reveals the most recently focused of several Surfaces showing a chat', async () => {
  await withStores(async ({ env, claude }) => {
    await mkdir(join(claude, 'sessions'));
    for (const pid of [42, 43, 44]) await writeFile(join(claude, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: 'c1' }));
    const showing = (pid, focus) => ({ ...terminal(`surface:${pid}`, { owner: 'claude', pid }), ...focus });
    const run = async (surfaces) => {
      const host = recordingClient(surfaces);
      const opened = JSON.parse((await runCli(['chat', 'open', 'chat:claude_c1', '--json'], { host: NODE_HOST, env, client: host })).stdout);
      return opened.surface_id;
    };
    assert.equal(await run([showing(42, { focusedAt: 100 }), showing(43, { focusedAt: 300 }), showing(44)]), 'surface:43');
    assert.equal(await run([showing(42, { focusedAt: 100 }), showing(43, { focusedAt: 300 }), showing(44, { focused: true })]), 'surface:44');
    const shown = JSON.parse((await runCli(['chat', 'show', 'chat:claude_c1', '--json'], { host: NODE_HOST, env, client: recordingClient([showing(42, { focusedAt: 100 }), showing(43, { focusedAt: 300 }), showing(44)]) })).stdout);
    assert.deepEqual(shown.surfaces, ['surface:43', 'surface:42', 'surface:44']);
  });
});

test('open never resumes a chat a process already runs, and never reads a failed listing as none', async () => {
  await withStores(async ({ env, claude, codex }) => {
    const run = async (client, handle) => JSON.parse((await runCli(['chat', 'open', handle, '--json'], { host: NODE_HOST, env, client })).stdout);

    // Live in another Window, or outside Dormouse: its record names this running process.
    await mkdir(join(claude, 'sessions'));
    await writeFile(join(claude, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'c1' }));
    const host = recordingClient([]);
    assert.match((await run(host, 'chat:claude_c1')).error.message, /already running \(pid \d+\)/);
    assert.equal(host.calls.length, 0);

    // Codex holds its rollout open while it runs.
    const held = await open(join(codex, 'sessions', '2026', '12', '17', 'rollout-2026-12-17T10-00-00-x1.jsonl'), 'r');
    try {
      assert.match((await run(recordingClient([]), 'chat:codex_x1')).error.message, /already running/);
    } finally {
      await held.close();
    }

    const failing = { ...recordingClient([]), async listSurfaces() { throw new Error('workspace:2 is still mounting'); } };
    assert.match((await run(failing, 'chat:codex_x1')).error.message, /still mounting/);
    assert.equal(failing.calls.length, 0);
  });
});

test('a Windows holder lookup answers per file, and a failed one is never read as unheld', async () => {
  const files = ['C:\\a b\\é.jsonl', 'C:\\c.jsonl'];
  const answer = (result) => windowsFileHolders(files, async (binary, args, options) => {
    assert.match(binary, /^[A-Za-z]:\\.*\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
    assert.equal(options.env.DORMOUSE_HELD_FILES, files.join('|'));
    return result;
  });
  const exited = (stdout, exitCode = 0) => ({ ok: true, exitCode, stdout, stderr: '' });
  assert.deepEqual(await answer(exited('=12,345\r\n=\r\n')), [[12, 345], []]);
  assert.deepEqual(await answer(exited('=\r\n=\r\n')), [[], []]);
  // PowerShell failed, answered for one file of two, printed something else, never ran, or timed out.
  for (const failed of [exited('=\r\n=\r\n', 1), exited('=12\r\n'), exited(''), exited('=\r\nAccess is denied\r\n'),
    { ok: false, error: { code: 'ENOENT', message: '' } }, { ok: false, error: { code: 'ETIMEDOUT', message: '' } }]) {
    assert.equal(await answer(failed), null);
  }
  assert.deepEqual(await windowsFileHolders([], () => assert.fail('nothing to ask')), []);
});

test('on Windows, a Codex process shows the chat whose rollout it holds, however long idle', { skip: process.platform !== 'win32' }, async () => {
  await withStores(async ({ env, codex }) => {
    const live = () => nodeChats().liveChat({ owner: 'codex', pid: process.pid }, env);
    const rollout = (name) => join(codex, 'sessions', '2026', '12', '17', name);
    const locks = join(codex, 'thread-writer-locks');
    await mkdir(locks);
    await writeFile(join(locks, '.coordination.lock'), '');
    // What a crash leaves: a lock file, and a rollout nothing holds.
    await writeFile(join(locks, 'x1.lock'), '');
    assert.equal(await live(), null);

    // A process also holds its subagents' rollouts.
    await writeFile(join(locks, 'x2.lock'), '');
    const held = await Promise.all(['rollout-2026-12-17T10-00-00-x1.jsonl', 'rollout-2026-12-17T10-01-00-x2.jsonl'].map((name) => open(rollout(name), 'a')));
    try {
      assert.equal(await live(), 'chat:codex_x1');
      assert.equal(await nodeChats().liveChat({ owner: 'codex', pid: process.ppid }, env), null);
    } finally {
      await Promise.all(held.map((file) => file.close()));
    }
    // Any path answers; a missing file is held by nothing, and what cannot be asked about is unknown.
    const odd = await open(rollout("é ' & %PATH%.jsonl"), 'a');
    try {
      assert.deepEqual(await windowsFileHolders([rollout('missing.jsonl'), rollout("é ' & %PATH%.jsonl")]), [[], [process.pid]]);
    } finally {
      await odd.close();
    }
    assert.equal(await windowsFileHolders([rollout('missing.jsonl'), codex]), null);
  });
});
