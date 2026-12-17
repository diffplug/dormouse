/**
 * Tauri sidecar entry point — stdio JSON-lines transport over pty-core.
 *
 * Protocol:
 *   stdin  ← JSON lines from Rust backend (commands)
 *   stdout → JSON lines to Rust backend (events)
 */

const readline = require('readline');
const nodePty = require('node-pty');
const { create, withoutAppImageEnv } = require('./pty-core');

// Every program this process starts (a pane's shell, git, lsof, clipboard
// helpers, a browser or its launch shell) is the system's, or the bundle's own
// Node, which needs none of the AppImage launcher's variables: drop them once,
// before anything spawns. This process's own libraries are already loaded.
{
  const scrubbed = withoutAppImageEnv(process.env);
  for (const key of Object.keys(process.env)) if (!(key in scrubbed)) delete process.env[key];
  Object.assign(process.env, scrubbed);
}
const clipboard = require('./clipboard-ops');
const { createDorControlServer } = require('./dor-control-server');
// Built from lib/src/host/iframe-proxy.ts (shared with the VS Code host) by
// scripts/build-sidecar-proxy.mjs. See docs/specs/dor-browser.md.
const { createIframeProxyUrl, isUpstreamOnThisMachine, releaseIframeProxyLease, retainIframeProxyOwners } = require('./iframe-proxy.cjs');
const { createToolHost } = require('./tool-host.cjs');
const { requestToolSave } = require('./tool-save.cjs');
const { gitInfo, canonicalLocalDirectory, resolveBinaryPath } = require('./git-info.cjs');
const { agentSkills } = require('./agent-skills.cjs');
// Same pattern: lib/src/host/browser-host.ts is the single source of truth for
// browser automation, run here exactly as the VS Code extension host runs it,
// over the providers in lib/src/host/agent-browser-host.ts and
// playwright-host.ts. See docs/specs/dor-browser.md → "Browser Host".
const { createBrowserHost, browserLaunchEnv } = require('./browser-host.cjs');
const { createAgentBrowserProvider } = require('./agent-browser-host.cjs');
// Same pattern again: lib/src/host/remote/sidecar-entry.ts is the Burrow —
// the relay socket, the enrollment, the ACL, and remote-api v1 — running next to
// the PTYs it serves (docs/specs/remote-api.md), and the app's one
// AlertManager, which its parse feeds, in the host role VS Code's extension
// host runs too (docs/specs/standalone.md -> "Alerts"). It handles every PTY
// command the alerts must see.
const { createSidecarHost, createToolMessageSplitter, TOOL_REDEEM_METHOD } = require('./burrow.cjs');
// Same pattern again: lib/src/host/recovery.ts is the agent-recovery capture
// machine (shared with the VS Code extension host) plus the single-use record
// store. See docs/specs/standalone.md -> "Agent recovery".
const { captureAgentRecovery, createRecoveryStore, createProgramResume, sliceSince } = require('./recovery.cjs');

const browserLog = (m) => console.error(m);
const browserHost = createBrowserHost({
  launchEnv: (cwd) => browserLaunchEnv(cwd, {
    node: process.env.DORMOUSE_NODE || process.execPath,
    cli: process.env.DORMOUSE_CLI_JS,
  }),
  writeClipboardText: (text) => clipboard.writeClipboardText(text),
  log: browserLog,
  providers: {
    'agent-browser': () => createAgentBrowserProvider({ log: browserLog }),
    // Required on the first Playwright request rather than at boot: its bundle
    // carries `ws`, and most sessions never open a Playwright pane.
    playwright: () => require('./playwright-host.cjs').createPlaywrightProvider({ log: browserLog }),
  },
});

function send(event, data) {
  process.stdout.write(JSON.stringify({ event, data }) + '\n');
}

// stdout is the JSON-lines protocol channel, so every log line goes to stderr.
const recoveryLog = { info: (m) => console.error(m), error: (m) => console.error(m) };

// The record lives beside the session snapshots, under the state root Rust
// picks (dev and the installed app get different ones). Without a directory the
// store is memory-only and says so once.
const recovery = createRecoveryStore(process.env.DORMOUSE_RECOVERY_DIR || undefined, { log: recoveryLog });
// Each spawn's `OSC7577_TOKEN`, and the agent command its reports name, kept in
// the record as it changes (docs/compatible-agents.md -> "Program resume reports").
const programResume = createProgramResume({
  onChange: (id, command) => recovery.report(id, command),
  log: recoveryLog,
});

const mgr = create((event, data) => {
  // Output goes through the host's parser — one per PTY, feeding the webview
  // and every attached Client from the same pass (docs/specs/terminal-escapes.md
  // → "Parsing location") — so a `data` event reaches the webview as the
  // `pty:data` the host emits, never raw. A remote sink runs only after that
  // send, and the whole tap is wrapped so a throw is logged rather than fatal.
  try {
    host.onPtyEvent(event, data);
  } catch (err) {
    console.error(`[sidecar] burrow ${event} tap failed:`, err && err.message || err);
  }
  // A `tool` event is the PTY owner's alone (docs/specs/dor-tool.md -> OSC 367).
  if (event !== 'data' && event !== 'tool') send(`pty:${event}`, data);
  // `sliceSince` comes from the shared bundle above rather than living in
  // pty-core, so this host and the VS Code extension host read their replay
  // buffers through one implementation. Each aux terminal decision pty-core makes
  // reaches the alerts, which keep an aux terminal inert (docs/specs/alert.md), and
  // each paced slice it writes reaches the flow control, as every write does.
}, nodePty, { replay: true, sliceSince, splitOutput: createToolMessageSplitter, onAux: (id, aux) => host.alerts.setAux(id, aux), onInputWritten: (id) => host.inputWritten(id), canonicalDirectory: canonicalLocalDirectory, resolveBinary: resolveBinaryPath });

const host = createSidecarHost({
  send,
  stateDir: process.env.DORMOUSE_STATE_DIR,
  mgr,
  // The one proxy instance, so a remote frame's lease counts against the same
  // bound as a window's (docs/specs/remote-api.md -> Frames).
  iframeProxy: { create: createIframeProxyUrl, release: releaseIframeProxyLease, isLocal: isUpstreamOnThisMachine },
  programResume,
});

// Dor Tools. Shares the app's state directory, so an approved repo stays
// approved across restarts (docs/specs/dor-tool.md -> Trust).
const toolHost = createToolHost({ stateDir: process.env.DORMOUSE_STATE_DIR });

// The control token arrives from Rust in our own environment, and `pty-core`
// merges `process.env` into every shell it spawns — so it has to come out of
// there and go back only once the channel is actually listening. A lost bind
// (a squatted Windows pipe name, an unsafe socket directory) is not fatal to
// PTY work, but it must not leave Dormouse handing the token, and the surface
// API it opens, to whoever won the path. See docs/specs/security-local.md ->
// "The dor control socket".
const dorControlToken = process.env.DORMOUSE_CONTROL_TOKEN;
delete process.env.DORMOUSE_CONTROL_TOKEN;
delete process.env.DORMOUSE_CONTROL_SOCKET;

const dorControl = createDorControlServer({
  token: dorControlToken,
  getAuxParentId: mgr.getAuxParentId,
  // `dor __tool-key` is answered here, by the PTY's owner, never a webview
  // (docs/specs/dor-tool.md -> OSC 367).
  send(event, data) {
    if (event !== 'dor:controlRequest' || data.method !== TOOL_REDEEM_METHOD) return send(event, data);
    dorControl.respond({ requestId: data.requestId, ...host.redeemToolLaunch(data.surfaceId, data.params) });
  },
});

async function respondAsync(event, requestId, run) {
  try {
    const data = await run();
    send(event, { ...data, requestId });
  } catch (err) {
    send(event, { error: String(err && err.message || err), requestId });
  }
}

const rl = readline.createInterface({ input: process.stdin });

// Hold commands until the control channel has settled, so the very first
// `pty:spawn` cannot race the bind and produce a shell with no `dor` (or, worse,
// with a token for a channel that never came up). `listen` calls back or errors
// within a tick or two, and the 2s ceiling means a runtime that somehow does
// neither costs a short delay rather than a sidecar that never spawns anything.
let controlSettled = !dorControl;
const queuedLines = [];

if (dorControl) {
  dorControl.ready.then(
    () => {
      process.env.DORMOUSE_CONTROL_SOCKET = dorControl.socketPath;
      process.env.DORMOUSE_CONTROL_TOKEN = dorControlToken;
    },
    () => {
      console.error('[dor-control] control channel is off; `dor` will not be available in new terminals');
    },
  );
  Promise.race([
    dorControl.ready.catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 2000).unref?.()),
  ]).then(() => {
    controlSettled = true;
    while (queuedLines.length > 0) handleLine(queuedLines.shift());
  });
}

rl.on('line', (line) => {
  if (!controlSettled) {
    queuedLines.push(line);
    return;
  }
  handleLine(line);
});

function handleLine(line) {
  let event, data;
  try {
    ({ event, data } = JSON.parse(line));
  } catch (err) {
    console.error(`[sidecar] Failed to parse message:`, err.message);
    return;
  }
  try {
    // A closed window's iframe views are gone with it: end their leases. The
    // shared host takes the same event for the Burrow and the alerts.
    if (event === 'burrow:windows' && Array.isArray(data?.labels)) retainIframeProxyOwners(data.labels.filter((label) => typeof label === 'string'));
    // The PTY lifecycle and I/O, the alerts and the Burrow. Offered every line
    // before the switch below: the host owns the PTY commands the alerts or
    // the output flow control must see, every alert, Burrow and managed-voice
    // command, and the theme push.
    if (host.handleCommand(event, data)) return;
    switch (event) {
      case 'pty:cancelInput': mgr.cancelSendInput(data.id, data.inputId); break;
      case 'pty:sendInput':
        void respondAsync('pty:inputDone', data.requestId, async () => {
          // Resume paused ConPTY before the first write, as the ordinary
          // input path does.
          host.inputWritten(data.id);
          await mgr.sendInput(data.id, data.events, data.inputId);
          return { delivered: true };
        });
        break;
      case 'pty:context': mgr.context(data, data.requestId); break;
      case 'pty:getCwds': mgr.getCwds(data.ids, data.requestId); break;
      case 'pty:getOpenPortsMany': mgr.getOpenPortsMany(data.ids, data.requestId); break;
      case 'pty:getShells':  mgr.getShells(data.requestId); break;
      // Quit teardown, first step: press ^C, detect each agent's resume
      // invocation, and write the single-use record. Runs here rather than in
      // Rust because the replay buffers the detection reads are here, this
      // process's lifetime is exactly one activation, and the browser-dev
      // harness gets the same answer for free.
      case 'pty:captureRecovery':
        respondAsync('recoveryDone', data.requestId, async () => {
          recovery.beginCapture();
          const count = await captureAgentRecovery({
            liveIds: () => mgr.liveIds(),
            resize: (id, cols, rows) => mgr.resize(id, cols, rows),
            // One press, and the caller decides about any more: `mgr.interrupt`
            // writes synchronously, so the ack is immediate. The capture reads
            // what each agent prints here, so no window's backlog may hold
            // its PTY paused (docs/specs/transport.md -> "Output flow control").
            interrupt: async (ids) => { host.resetPtyFlow(ids); mgr.interrupt(ids); },
            silenceRun: (id) => host.alerts.silenceRun(id),
            receivedChars: (id) => mgr.receivedChars(id),
            outputSince: (id, mark) => mgr.outputSince(id, mark),
            onCommand: (id, command) => recovery.record(id, command),
            reported: (id) => programResume.command(id),
            log: recoveryLog,
          }, { ids: data.ids, maxWaitMs: data.timeout });
          return { count };
        });
        break;
      // Cold start: claim the invocations belonging to these panes. Destructive
      // on the first call, so nothing can replay them.
      case 'recovery:take':
        respondAsync('recovery:commands', data.requestId, async () => ({
          commands: recovery.take(Array.isArray(data.paneIds) ? data.paneIds : []),
        }));
        break;
      case 'pty:gracefulKill': mgr.gracefulKill(data.ids, data.timeout, data.requestId); break;
      case 'sidecar:shutdown': shutdown(); break;
      case 'dor:controlResponse': dorControl?.respond(data); break;
      case 'tool:control':
        respondAsync('tool:result', data.requestId, async () => {
          if (data.request?.op !== 'launch') return { result: await toolHost.handle(data.request) };
          // A launch id is the PTY owner's to mint, beside its run's key.
          const { id, command } = data.request;
          return { result: (typeof id === 'string' && typeof command === 'string' && host.mintToolLaunch(id, command)) || { launch: null } };
        });
        break;
      case 'tool:save':
        respondAsync('tool:saved', data.requestId, async () => ({
          result: await requestToolSave(data.request, { getSaveEndpoint: host.getSaveEndpoint, openPortsMany: mgr.openPortsFor }),
        }));
        break;
      // Workspace auto-naming (docs/specs/layout.md -> "Workspace names").
      case 'git:info':
        respondAsync('git:infoResult', data.requestId, async () => ({
          result: await gitInfo(data.paths),
        }));
        break;
      // Settings → Agent skills (docs/specs/dor-cli.md -> "Agent Skill").
      case 'skills:request':
        respondAsync('skills:result', data.requestId, async () => ({ result: agentSkills(data.request) }));
        break;
      case 'iframe:createProxyUrl':
        // Log to stderr — stdout is the JSON-lines protocol channel.
        respondAsync('iframe:proxyUrl', data.requestId, async () => ({
          result: await createIframeProxyUrl(data.target, {
            log: (m) => console.error(m),
            // Validated inside the proxy (`normalizeEmbedderOrigins`); an
            // unusable chain costs the shim, never a wider grant.
            embedderOrigins: data.embedderOrigins,
            // Owner stamped by Rust: the asking window.
            lease: data.lease,
            // The Burrow service holds the network policy, whose allowed
            // networks bound an upstream off this machine.
            allowedNetworks: () => host.allowedNetworks(),
          }),
        }));
        break;
      case 'iframe:releaseProxy':
        if (typeof data?.owner === 'string') releaseIframeProxyLease(data.owner, typeof data.id === 'string' ? data.id : undefined);
        break;
      case 'browser:request':
        // Frames never ride this JSON-lines stdio, which PTY traffic shares:
        // the webview takes them over the host's viewer socket
        // (docs/specs/dor-browser.md → "Viewer Socket").
        respondAsync('browser:result', data.requestId, async () => ({
          result: await browserHost.request(data.request),
        }));
        break;
      case 'clipboard:readFiles':
        respondAsync('clipboard:files', data.requestId, async () => ({
          paths: await clipboard.readClipboardFilePaths(),
        }));
        break;
      case 'clipboard:readImage':
        respondAsync('clipboard:image', data.requestId, async () => ({
          path: await clipboard.readClipboardImageAsFilePath(),
        }));
        break;
      case 'clipboard:readText':
        respondAsync('clipboard:text', data.requestId, async () => ({
          text: await clipboard.readClipboardText(),
        }));
        break;
      case 'clipboard:writeText':
        respondAsync('clipboard:written', data.requestId, async () => {
          if (typeof data.text !== 'string') throw new Error('clipboard:writeText needs text');
          await clipboard.writeClipboardText(data.text);
          return {};
        });
        break;
      default: console.error(`[sidecar] Unknown event: ${event}`);
    }
  } catch (err) {
    console.error(`[sidecar] ${event} failed:`, err.message);
  }
}

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  // End pop-outs and managed headless sessions. Bounded so a hung agent-browser
  // can't wedge the exit; mirrors the VS Code host's deactivate(). Must stay
  // inside Rust's `shutdown_sidecar_and_wait` grace (~2.5s) in lib.rs.
  try {
    await Promise.race([
      Promise.all([browserHost.close(), host.saveBeforeExit()]),
      new Promise((resolve) => setTimeout(resolve, 1500).unref?.()),
    ]);
  } catch {}
  dorControl?.close();
  host.dispose(); // settles every outstanding Burrow ask, before the PTYs go
  mgr.killAll();
  process.exit(0);
}

rl.on('close', shutdown);
process.on('SIGTERM', shutdown);
// Under Tauri the sidecar leads its own process group, but the browser-dev
// harness runs it in the terminal's foreground group, where Ctrl-C reaches it
// directly and the default action would skip the shutdown above.
process.on('SIGINT', shutdown);

// Watchdog: if the Tauri host crashes or is force-killed, stdin EOF isn't
// always delivered (esp. on Windows), leaving us as an orphan that locks
// the install directory. Poll the parent PID and self-exit when it's gone.
const parentPid = process.ppid;
if (parentPid && parentPid > 0) {
  setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch {
      shutdown();
    }
  }, 2000).unref();
}
