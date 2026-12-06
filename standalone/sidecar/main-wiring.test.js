// The sidecar's entry wires pty-core to the bundles it requires. These are
// source checks, because loading main.js needs the built bundles and a live
// stdin; each pins one injection whose absence fails silently at runtime.
const { test } = require('node:test');
const assert = require('node:assert');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const source = readFileSync(path.join(__dirname, 'main.js'), 'utf8');

test('pty-core is created with the shared sliceSince, so recovery capture reads a buffer', () => {
  // Without it `outputSince` answers '' and `captureAgentRecovery` records
  // nothing, with no error anywhere (pty-core.js -> outputSince).
  assert.match(source, /\{\s*captureAgentRecovery,\s*createRecoveryStore,\s*createProgramResume,\s*sliceSince\s*\}\s*=\s*require\('\.\/recovery\.cjs'\)/);
  assert.match(source, /nodePty,\s*\{\s*replay:\s*true,\s*sliceSince\b/);
});

test('OSC 7577 reports reach the record, and the capture skips a reported pane', () => {
  // Without these the host issues no token, keeps no report, or presses a pane
  // whose agent already said how to resume it.
  assert.match(source, /createProgramResume\(\{\s*onChange:\s*\(id, command\) => recovery\.report\(id, command\)/);
  assert.match(source, /createSidecarHost\(\{[^}]*\{[^}]*\},\s*programResume,\s*\}\)/);
  assert.match(source, /reported:\s*\(id\) => programResume\.command\(id\)/);
});

test('pty-core opens a context directory and resolves a shell through the shared resolvers', () => {
  // Without them pty-core opens nothing (pty-core.js -> canonicalDirectory) and
  // spawns no shell requested by bare name on Windows (resolveShell).
  assert.match(source, /\{\s*gitInfo,\s*canonicalLocalDirectory,\s*resolveBinaryPath\s*\}\s*=\s*require\('\.\/git-info\.cjs'\)/);
  assert.match(source, /nodePty,\s*\{[^}]*canonicalDirectory:\s*canonicalLocalDirectory\b/);
  assert.match(source, /nodePty,\s*\{[^}]*resolveBinary:\s*resolveBinaryPath\b/);
});

test('recovery capture and the record take are answered from pty-core marks', () => {
  assert.match(source, /receivedChars:\s*\(id\)\s*=>\s*mgr\.receivedChars\(id\)/);
  assert.match(source, /outputSince:\s*\(id,\s*mark\)\s*=>\s*mgr\.outputSince\(id,\s*mark\)/);
  // Widens each target before its first press (recovery-capture.ts -> RECOVERY_SIZE).
  assert.match(source, /resize:\s*\(id,\s*cols,\s*rows\)\s*=>\s*mgr\.resize\(id,\s*cols,\s*rows\)/);
  // The capture's ^C ends each run; the alerts must hear it as the host's own.
  assert.match(source, /silenceRun:\s*\(id\)\s*=>\s*host\.alerts\.silenceRun\(id\)/);
});

test('the recovery capture forgives each target\'s flow-control debt before its press', () => {
  // Otherwise a PTY its window had fallen behind on stays paused, and the
  // agent's resume hint is never read (docs/specs/transport.md -> "Output flow
  // control").
  assert.match(source, /interrupt:\s*async\s*\(ids\)\s*=>\s*\{\s*host\.resetPtyFlow\(ids\);\s*mgr\.interrupt\(ids\);\s*\}/);
});

test('every queued input slice pty-core writes reaches the flow control', () => {
  // Without it a long paced `dor send` outlives the Windows grace and lands
  // after its PTY has paused again (docs/specs/transport.md -> "Output flow
  // control").
  assert.match(source, /onInputWritten:\s*\(id\)\s*=>\s*host\.inputWritten\(id\)/);
});

test('iframe leases are owned by the window Rust stamps, and end with it', () => {
  // docs/specs/dor-browser.md -> "Iframe Proxy Leases": without these a closed
  // window's grants would listen until quit.
  assert.match(source, /lease:\s*data\.lease/);
  assert.match(source, /case 'iframe:releaseProxy':[\s\S]*?releaseIframeProxyLease\(data\.owner/);
  assert.match(source, /event === 'burrow:windows'[\s\S]*?retainIframeProxyOwners\(/);
});

test('a Ctrl-C to the sidecar runs its shutdown instead of ending it at once', () => {
  // The browser-dev harness shares the terminal's foreground process group with
  // the sidecar, so Ctrl-C there signals both. Without the handler the control
  // socket file, the inner browsers, and the Burrow's last save are left behind.
  assert.match(source, /process\.on\('SIGINT',\s*shutdown\)/);
});

test('the AppImage launcher\'s environment is dropped before anything spawns', () => {
  // Without it git, lsof, clipboard helpers, and a browser's launch shell load
  // the bundle's libraries (pty-core.js -> withoutAppImageEnv).
  const scrub = source.indexOf('withoutAppImageEnv(process.env)');
  assert.ok(scrub > 0);
  assert.ok(scrub < source.indexOf('createBrowserHost('), 'before the hosts are built');
});

test('a Tool save request is checked against the Session\'s own port scan', () => {
  assert.match(source, /\{\s*requestToolSave\s*\}\s*=\s*require\('\.\/tool-save\.cjs'\)/);
  assert.match(source, /case 'tool:save':[\s\S]*?requestToolSave\(data\.request,\s*\{\s*getSaveEndpoint:\s*host\.getSaveEndpoint,\s*openPortsMany:\s*mgr\.openPortsFor\s*\}\)/);
});

test('the PTY owner takes OSC 367 out of every PTY\'s output and keeps its Tool messages', () => {
  // Without the splitter a Tool message reaches the replay buffer and every
  // window as output; a forwarded `tool` event would hand it to a webview
  // (docs/specs/dor-tool.md -> OSC 367).
  assert.match(source, /nodePty,\s*\{[^}]*splitOutput:\s*createToolMessageSplitter,\s*redactOutput:\s*\(id, data\) => host\.redactToolKey\(id, data\)/);
  assert.match(source, /if \(event !== 'data' && event !== 'tool'\) send\(`pty:\$\{event\}`, data\)/);
});

test('a launch id is minted and redeemed by the PTY owner, never a webview', () => {
  assert.match(source, /data\.method !== TOOL_REDEEM_METHOD\) return send\(event, data\);\s*dorControl\.respond\(\{ requestId: data\.requestId, \.\.\.host\.redeemToolLaunch\(data\.surfaceId, data\.params\) \}\)/);
  assert.match(source, /if \(data\.request\?\.op !== 'launch'\) return \{ result: await toolHost\.handle\(data\.request\) \};[\s\S]*?host\.mintToolLaunch\(data\.request\.id\)/);
});
