#!/usr/bin/env node
/**
 * Mechanical check for the network-policy rules in `docs/specs/security-local.md`
 * ("Network policy"): Settings → Network → Nowhere promises that Dormouse opens
 * no connection on its own, and each other level that it opens only what its
 * connection list names. Runs from the repo root via `pnpm test` (see the root
 * package.json). Exits non-zero with a per-violation report.
 *
 * Why this exists: that promise was resting on an LLM reading the tree. The
 * audit is thorough but probabilistic, and a new `fetch` in a component, a CDN
 * in a CSP, or an HTTP plugin in the Tauri builder is one line in a diff. This
 * makes the cheap half deterministic, so adding one fails a build and makes its
 * author classify it here, in review.
 *
 * What it checks, over every tracked source file in the shipped directories
 * (`SHIPPED_DIRS` in `scripts/lint-kit.mjs`; tests, stories, and test helpers
 * left out):
 *
 *   1. Inventory. Every file that spells a network primitive in `FORMS` has an
 *      `OUTBOUND_SITES` entry giving its class and reason. A stale entry — a
 *      file gone, or one that no longer spells any form — fails, and so does
 *      an empty inventory: either means a pattern stopped seeing the code.
 *   2. Structure. The global `fetch` and `WebSocket` (and `ws`) appear in a
 *      `guarded:` file only where the choke point builds its guard; every
 *      other guarded file takes the guarded transport as a parameter.
 *      `new BurrowRuntime(` and `new OneTimeRuntime(` appear only in the
 *      Burrow service.
 *   3. Remote hosts. A literal `http(s)://` / `ws(s)://` host that is not
 *      loopback appears only in a file and host `REMOTE_LITERALS` names.
 *   4. CSP. Every source list in the Standalone CSP, the VS Code webview CSP,
 *      and the built-in viewers' CSP constants admits only this origin, IPC,
 *      `data:`/`blob:`, a nonce or hash, VS Code's `cspSource`, or loopback;
 *      and each declares `default-src` plus the directives that do not fall
 *      back to it (`NO_FALLBACK`).
 *   5. Tauri. The builder registers exactly the single-instance, shell and
 *      updater plugins; no Rust network client; no HTTP/WebSocket/upload/
 *      opener plugin or HTTP client crate in `[dependencies]`; `updater:` permissions only in
 *      `main-only.json`; no capability with a `remote` scope; no
 *      `withGlobalTauri`. The updater's endpoint and key are pinned by
 *      `standalone/scripts/updater-trust-root.test.mjs`. A pane webview — the
 *      user's own browser pane, which the policy does not gate — is wry in
 *      `PANE_WEBVIEW` alone, handed no IPC, script, scheme, or devtools, every
 *      builder chain saying `with_devtools(false)`; its WebView2 half cancels
 *      every external scheme, drops "Save as" from the page menu, turns
 *      SmartScreen off in its browser args and settings, and leaks every view
 *      it builds rather than ever dropping one;
 *      and no `unstable` feature, Tauri's multiwebview, in `Cargo.toml`.
 *
 * Listeners — the other half of "phones can't reach it" — are
 * `scripts/loopback-lint.mjs`'s: a loopback bind must reference a guard, and a
 * shipped bind beyond loopback is refused there.
 *
 * What it deliberately does NOT do, so nobody mistakes it for the whole rule:
 *   - It is textual, on comment-stripped source. A primitive reached through a
 *     variable (`const f = globalThis['fe' + 'tch']`), a re-export, or a
 *     dependency's own code is invisible to it. A new network dependency adds
 *     its spelling to `FORMS`.
 *   - It classifies files, not calls. Whether a `user:` file's call really runs
 *     only on its trigger, or a `guarded:` file's every path really passes the
 *     choke point's check, is what `lib/src/host/remote/outbound.test.ts` and
 *     `vscode-ext/test/outbound.test.ts` run and the audit reads.
 *   - A `guarded:` file that binds `fetch` as a parameter may still reach the
 *     global elsewhere under another name; only the spellings in rule 2 are
 *     refused.
 *
 * `scripts/outbound-lint-selftest.mjs` plants one violation per form and per
 * rule and requires this lint to go red, and goes red itself on a form here it
 * has no fixture for.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { PHONE_DIRS, isShippedSource, lineOf, readRepoFile, repoRoot, trackedFiles } from './lint-kit.mjs';

const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\]|ipc\.localhost)$/;

/**
 * Every network primitive this lint recognizes, one entry per spelling — the
 * inventory `docs/specs/security-local.md` -> "Network policy" points at.
 * `scripts/outbound-lint-selftest.mjs` reads these labels and goes red on any
 * form it has no fixture for. Matched on comment-stripped source.
 */
const FORMS = [
  { label: 'fetch call', re: /(?<![\w$.#])fetch\s*\(/ },
  { label: 'global fetch', re: /(?<!typeof\s+)\b(?:globalThis|window|self)\s*\.\s*fetch\b/, global: true },
  { label: 'new WebSocket', re: /\bnew\s+WebSocket\s*\(/, global: true },
  { label: 'global WebSocket', re: /(?<!typeof\s+)\b(?:globalThis|window|self)\s*\.\s*WebSocket\b/, global: true },
  { label: 'ws module', re: /(?:\bfrom|\brequire\s*\(|\bimport\s*\()\s*['"]ws['"]/, global: true },
  { label: 'XMLHttpRequest', re: /\bXMLHttpRequest\b/ },
  { label: 'EventSource', re: /\bnew\s+EventSource\s*\(/ },
  { label: 'sendBeacon', re: /\bsendBeacon\s*\(/ },
  { label: 'http(s) request', re: /\bhttps?\s*\.\s*(?:request|get)\s*\(/ },
  {
    label: 'http(s) request import',
    re: /\bimport\s*\{[^}]*\b(?:request|get)\b[^}]*\}\s*from\s*['"](?:node:)?https?['"]/,
  },
  { label: 'https module', re: /(?:\bfrom|\brequire\s*\(|\bimport\s*\()\s*['"](?:node:)?https['"]/ },
  { label: 'net connect', re: /\b(?:net|tls)\s*\.\s*(?:connect|createConnection)\s*\(|\bnew\s+(?:net\s*\.\s*)?Socket\s*\(/ },
  {
    label: 'net connect import',
    re: /\bimport\s*\{[^}]*\b(?:connect|createConnection|Socket)\b[^}]*\}\s*from\s*['"](?:node:)?net['"]/,
  },
  { label: 'tls or http2 module', re: /(?:\bfrom|\brequire\s*\(|\bimport\s*\()\s*['"](?:node:)?(?:tls|http2)['"]/ },
  { label: 'dgram module', re: /(?:\bfrom|\brequire\s*\(|\bimport\s*\()\s*['"](?:node:)?dgram['"]/ },
  { label: 'dns module', re: /(?:\bfrom|\brequire\s*\(|\bimport\s*\()\s*['"](?:node:)?dns(?:\/promises)?['"]/ },
  { label: 'undici', re: /['"]undici['"]/, global: true },
  { label: 'RTCPeerConnection', re: /\bRTCPeerConnection\s*\(/ },
  { label: 'node-datachannel', re: /['"]node-datachannel(?:\/[\w-]+)?['"]/ },
  { label: 'Tauri plugin', re: /['"]@tauri-apps\/plugin-[\w-]+['"]/ },
  { label: 'openExternal', re: /\bopenExternal\s*\(/ },
  { label: 'window.open', re: /\bwindow\s*\.\s*open\s*\(/ },
  { label: 'remote Worker', re: /\bnew\s+(?:Shared)?Worker\s*\(\s*(?!new\s+URL\s*\(\s*['"`]\.{1,2}\/)/ },
  { label: 'importScripts', re: /\bimportScripts\s*\(/ },
  // Never classifiable: Dormouse sends no usage telemetry, and the website alone
  // runs visit analytics (docs/specs/security-local.md -> "Network policy").
  { label: 'analytics SDK', re: /['"]posthog-js(?:\/[^'"]*)?['"]/, never: true },
  // Matched by remoteHosts(), not by `re`; listed so the self-test requires its fixture.
  { label: 'remote URL literal', re: null },
];

/**
 * Every file that spells a form, by class. The class is the claim the audit
 * reads back:
 *   - `guarded:<choke>` — reaches the network only through that choke point
 *     (`burrow-service`, `managed-voice`, `updater`), which refuses under
 *     Nothing (`docs/specs/remote-network.md` -> "Policy").
 *   - `user:<trigger>` — runs only on that trigger: a click, a command, or the
 *     user's own terminal, browser pane, or agent.
 *   - `loopback` — reaches only this machine over TCP.
 *   - `local-ipc` — the host bridge, a Unix socket, or a named pipe.
 *   - `phone` — runs on the phone (`PHONE_DIRS`), never on this computer.
 *   - `site` — runs on dormouse.sh or Hosted's account page (`SITE_DIRS`),
 *     never in Dormouse.
 *   - `dev-only` — loaded only by the dev harness; ships in no build.
 */
const OUTBOUND_SITES = {
  // --- guarded: the Burrow service ---
  'lib/src/host/remote/service.ts': {
    class: 'guarded:burrow-service',
    reason: 'The choke point itself: wraps the injected (or its capped `ws`) socket factory, fetch, and direct-peer factory in the transport guard that refuses under Nothing, unread, and disposed.',
  },
  'lib/src/remote/burrow/burrow-fetch.ts': {
    class: 'guarded:burrow-service',
    reason: 'Calls only the fetch its caller passes — the service\'s guarded fetch, with no default.',
  },
  'lib/src/remote/burrow/enrollment.ts': {
    class: 'guarded:burrow-service',
    reason: 'The enrollment exchange calls only its fetch parameter: the Burrow service or managed-voice host supplies a network-policy guard.',
  },
  'lib/src/host/remote/native-direct-peer.ts': {
    class: 'guarded:burrow-service',
    reason: 'The direct-peer factory both hosts inject into BurrowService, which declines it under Nothing; it loads the addon only inside the first offer.',
  },
  'lib/src/host/relay-origin.ts': {
    class: 'guarded:burrow-service',
    reason: 'The baked relay, voice, and account origins: reached only through the service and the managed-voice host, the account origin only on a click.',
  },
  // --- guarded: managed voice ---
  'lib/src/host/managed-voice-host.ts': {
    class: 'guarded:managed-voice',
    reason: 'Asks networkAllowed before every speak and voice-approval request.',
  },
  // --- guarded: the updater ---
  'standalone/src/updater.ts': {
    class: 'guarded:updater',
    reason: 'runUpdateCheck calls check() only when the policy is not nothing and autoUpdate is on; Check now is a click; openUrl opens the changelog or an issue search on a click.',
  },
  // --- user: a click, a command, or the user's own terminal, pane, or agent ---
  'lib/src/components/ExternalLinkModalHost.tsx': {
    class: 'user:link-click',
    reason: 'Opens a link in the system browser after the user confirms it in the external-link modal.',
  },
  'lib/src/components/AboutSettings.tsx': {
    class: 'user:link-click',
    reason: 'Settings → About\'s changelog, source, license, security, and download links, opened only when the user clicks one.',
  },
  'lib/src/components/RemoteControlSection.tsx': {
    class: 'user:link-click',
    reason: 'The self-host guide link, opened only when the user clicks it.',
  },
  'lib/src/components/HostedEnrollment.tsx': {
    class: 'user:link-click',
    reason: 'The Hosted plans links, opened only when the user clicks one.',
  },
  'lib/src/lib/clipboard-failure.ts': {
    class: 'user:link-click',
    reason: 'The copy-failure tracking issue, which ClipboardFailureDialog opens only when the user clicks it.',
  },
  'lib/src/lib/platform/fake-adapter.ts': {
    class: 'user:link-click',
    reason: 'The website playground\'s and Storybook\'s openExternal: window.open on the user\'s click.',
  },
  'lib/src/lib/platform/vscode-adapter.ts': {
    class: 'user:link-click',
    reason: 'openExternal posts the clicked link to the extension host, which hands it to VS Code.',
  },
  'vscode-ext/src/message-router.ts': {
    class: 'user:link-click',
    reason: 'dormouse:openExternal hands a normalized, clicked link to vscode.env.openExternal.',
  },
  'standalone/src/tauri-adapter.ts': {
    class: 'user:link-click',
    reason: 'openExternal opens a clicked link through the shell plugin; nothing else of the plugin is used.',
  },
  'lib/src/lib/themes/openvsx.ts': {
    class: 'user:theme-store-search',
    reason: 'Searches and downloads from OpenVSX only from the Theme Store dialog, which only a click on "Install theme from OpenVSX" opens and only the website playground offers.',
  },
  'lib/src/host/iframe-proxy-rewrite.ts': {
    class: 'user:browser-pane',
    reason: 'The socket shim wraps a framed page\'s own WebSocket for a remote Client: the page opens the socket, and a same-origin one goes over the session instead of the network.',
  },
  'lib/src/host/iframe-proxy.ts': {
    class: 'user:browser-pane',
    reason: 'Forwards a browser pane\'s requests to the one upstream its grant names — a URL the user, their terminal, or their agent opened.',
  },
  'dor/src/commands/agent-browser.ts': {
    class: 'user:printed-link',
    reason: 'Prints the agent-browser install page in an error; dor never requests it.',
  },
  'dor-lib-common/src/agent-skills.ts': {
    class: 'user:printed-link',
    reason: 'The bootstrap stub names dormouse.sh for the agent reading it; nothing requests it.',
  },
  'dor/src/commands/split.ts': {
    class: 'user:printed-link',
    reason: 'A help-text example URL; dor never requests it.',
  },
  'lib/src/components/wall/ImproveDormouseModal.tsx': {
    class: 'user:link-click',
    reason: 'The source repository: the View on GitHub page opened only when the user clicks it, and the clone command a click copies.',
  },
  'lib/src/components/wall/ToolImproveModal.tsx': {
    class: 'user:link-click',
    reason: 'A built-in Tool\'s improve dialog opens the issue for replacing the built-ins only when the user clicks it.',
  },
  'lib/src/components/wall/tool-improve-prompt.ts': {
    class: 'user:printed-link',
    reason: 'The improve prompt a Tool\'s context copies on a click names the issue tracker for the agent reading it; Dormouse never requests it.',
  },
  // --- loopback ---
  'lib/src/host/agent-browser-host.ts': {
    class: 'loopback',
    reason: 'Dials agent-browser\'s stream and the browser\'s CDP on 127.0.0.1 only (viewStream, askCdpEndpoint), and the daemon\'s own Unix socket or Windows .port on 127.0.0.1 beside the state files liveDaemon proves, for its fixed screencast actions only (daemonAction).',
  },
  'lib/src/host/remote/frame-host.ts': {
    class: 'loopback',
    reason: 'Replays a remote session\'s frame requests and sockets against the iframe proxy grant it minted, on 127.0.0.1 only; the grant is what reaches the page.',
  },
  'lib/src/host/tcp-accepts.ts': {
    class: 'loopback',
    reason: 'Opens and closes one TCP connection to an address of this machine: agent-browser\'s CDP port on 127.0.0.1, and a page\'s port on this machine\'s own address on each allowed network, which tells Push to phone whether a phone could load it there.',
  },
  'lib/src/host/tool-save.ts': {
    class: 'loopback',
    reason: 'POSTs a Tool\'s save request to 127.0.0.1 or ::1 only, at a port its Session\'s process tree listens on (requestToolSave), when the user presses Save in the close prompt.',
  },
  'lib/src/host/browser-viewer.ts': {
    class: 'loopback',
    reason: 'The browser viewer\'s loopback WebSocketServer (noServer, upgraded from its own guarded listener); it dials nothing.',
  },
  'lib/src/components/wall/agent-browser-connection.ts': {
    class: 'loopback',
    reason: 'The webview\'s socket to the browser viewer listener, at the loopback URL the host hands it.',
  },
  'dor/src/t3.ts': {
    class: 'loopback',
    reason: 'Speaks MCP to the T3 Code server its server-runtime.json names, on 127.0.0.1 or [::1] only (serverOrigin refuses any other host before a session is issued), for dor chat\'s t3 owner.',
  },
  'dor-tools/suite/src/folder-viewer-page.ts': {
    class: 'loopback',
    reason: 'The folder viewer page\'s script fetches its own capability URL on the loopback listener that served it.',
  },
  'dor-tools/suite/viewer/document-session.ts': {
    class: 'loopback',
    reason: 'The editor page fetches relative paths on the loopback viewer that served it; its CSP is connect-src \'self\'.',
  },
  'dor-tools/suite/viewer/markdown.tsx': {
    class: 'loopback',
    reason: 'The Markdown editor posts a pasted image to the relative `image` route on its own loopback viewer.',
  },
  'dor-tools/suite/viewer/image/io.ts': {
    class: 'loopback',
    reason: 'The image editor loads and saves its image through relative routes on the loopback viewer that served it.',
  },
  // --- local-ipc ---
  'dor/src/control-client.ts': {
    class: 'local-ipc',
    reason: 'Connects to the host\'s dor control socket — a Unix-domain socket or named pipe.',
  },
  'vscode-ext/src/peer-link.ts': {
    class: 'local-ipc',
    reason: 'The peer link between VS Code windows over a Unix-domain socket or named pipe.',
  },
  // --- phone ---
  'lib/src/remote/client/browser-direct-peer.ts': {
    class: 'phone',
    reason: 'The phone\'s RTCPeerConnection for the direct path.',
  },
  'lib/src/remote/one-time-app/OneTimeApp.tsx': {
    class: 'phone',
    reason: 'The one-time phone page\'s rendezvous socket.',
  },
  'lib/src/remote/pocket-app/App.tsx': {
    class: 'phone',
    reason: 'Pocket\'s fetch and relay socket, injected into PocketClient.',
  },
  'lib/src/remote/pocket-app/PocketBrowserFrame.tsx': {
    class: 'phone',
    reason: 'A framed page asks, and the person taps Open on a dialog naming the URL: http and https alone, noopener, and nothing of the session goes with it.',
  },
  'lib/src/remote/pocket-app/deployment.ts': {
    class: 'phone',
    reason: 'Pocket reads deployment.json from its own origin.',
  },
  // --- site ---
  'lib/src/site/PlanCards.tsx': {
    class: 'site',
    reason: 'The Free card\'s source link, opened only when the reader clicks it.',
  },
  'lib/src/site/hosted-cohorts.ts': {
    class: 'site',
    reason: 'The plan cards read the open cohort from their own origin\'s /api/hosted/cohorts.',
  },
  'lib/src/site/hosted-pricing.ts': {
    class: 'site',
    reason: 'The checkout link a buy button opens on a click.',
  },
  'lib/src/site/site-paths.ts': {
    class: 'site',
    reason: 'The site\'s origin, for its canonical URLs and the links Hosted makes back to it.',
  },
  // --- dev-only ---
  'standalone/src/browser-sidecar-adapter.ts': {
    class: 'dev-only',
    reason: 'Loaded only when the build bakes VITE_DORMOUSE_BROWSER_DEV_HOST (the browser-dev harness); talks to that loopback dev host.',
  },
  'standalone/src/browser-sidecar-host.ts': {
    class: 'dev-only',
    reason: 'The browser-dev harness\'s bridge to its loopback dev host, loaded with browser-sidecar-adapter.ts.',
  },
};

/**
 * Non-loopback hosts a file may spell, with why. Everything else is refused:
 * a host Dormouse reaches on its own comes from `lib/src/host/relay-origin.ts`,
 * the updater's endpoint, or `lib/src/remote/direct/ice-servers.ts`; a link the
 * user opens comes from a builder listed here.
 */
const REMOTE_LITERALS = {
  'lib/src/host/relay-origin.ts': {
    hosts: ['relay.dormouse.sh', 'voice.dormouse.sh', 'hosted.dormouse.sh', 'try.dormouse.sh'],
    reason: 'The baked relay origin\'s default, the fixed voice and account origins, and the one-time page\'s origin, written into a link and never requested.',
  },
  'standalone/src/updater.ts': {
    hosts: ['github.com', 'dormouse.sh'],
    reason: 'The issue search and changelog links openUrl opens on a click; the update endpoint itself is in tauri.conf.json.',
  },
  'lib/src/components/AboutSettings.tsx': {
    hosts: ['dormouse.sh', 'github.com'],
    reason: 'Settings → About\'s links.',
  },
  'lib/src/components/RemoteControlSection.tsx': {
    hosts: ['dormouse.sh'],
    reason: 'The self-host guide link.',
  },
  'lib/src/components/HostedEnrollment.tsx': {
    hosts: ['dormouse.sh'],
    reason: 'The Hosted plans links.',
  },
  'lib/src/lib/clipboard-failure.ts': {
    hosts: ['github.com'],
    reason: 'The copy-failure tracking issue link.',
  },
  'lib/src/lib/themes/openvsx.ts': {
    hosts: ['open-vsx.org'],
    reason: 'The Theme Store\'s search API, reached only from the dialog a click opens.',
  },
  'dor/src/commands/agent-browser.ts': {
    hosts: ['agent-browser.dev'],
    reason: 'Printed install link.',
  },
  'dor-lib-common/src/agent-skills.ts': {
    hosts: ['dormouse.sh'],
    reason: 'Bootstrap stub text.',
  },
  'dor/src/commands/split.ts': {
    hosts: ['example.com'],
    reason: 'Printed help example.',
  },
  'lib/src/components/wall/ImproveDormouseModal.tsx': {
    hosts: ['github.com'],
    reason: 'The source repository\'s View on GitHub link and clone command.',
  },
  'lib/src/components/wall/ToolImproveModal.tsx': {
    hosts: ['github.com'],
    reason: 'The replace-the-built-ins issue link.',
  },
  'lib/src/components/wall/tool-improve-prompt.ts': {
    hosts: ['github.com'],
    reason: 'The issue tracker link in copied prompt text.',
  },
  'lib/src/site/PlanCards.tsx': {
    hosts: ['github.com'],
    reason: 'The Free card\'s source link.',
  },
  'lib/src/site/hosted-pricing.ts': {
    hosts: ['hosted.dormouse.sh', 'schema.org'],
    reason: 'The checkout link, and the JSON-LD vocabulary, which nothing dereferences.',
  },
  'lib/src/site/site-paths.ts': {
    hosts: ['dormouse.sh'],
    reason: 'The site\'s origin.',
  },
};

/** Where the global transport may be named in a `guarded:` file: where the choke point builds its guard. */
const GUARD_BUILDERS = new Set([
  'lib/src/host/remote/service.ts',
  'lib/src/host/managed-voice-host.ts',
]);

/** The only file that may construct the Burrow's runtimes. */
const RUNTIME_OWNER = 'lib/src/host/remote/service.ts';


/** The one file that builds a pane webview (docs/specs/webview-pane.md). */
const PANE_WEBVIEW = 'standalone/src-tauri/src/pane_webview.rs';

const CHOKES = new Set(['burrow-service', 'managed-voice', 'updater']);
const PLAIN_CLASSES = new Set(['loopback', 'local-ipc', 'phone', 'site', 'dev-only']);
/** Code that runs in a browser on dormouse.sh or Hosted's account page. */
const SITE_DIRS = ['lib/src/site/'];

// -----------------------------------------------------------------------------

/**
 * `src` with every comment blanked to spaces, newlines kept so line numbers
 * survive. Strings, template literals (with nested `${}`), and regex literals
 * are walked so a `//` inside one is not a comment. A string never spans a
 * line, so a stray quote in JSX text costs at most the rest of its line.
 */
function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  const templates = []; // brace depth at each open `${`
  let depth = 0;
  let prev = ''; // last significant code character
  let word = ''; // last identifier, for `return /re/`
  const REGEX_AFTER = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
  const REGEX_WORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'yield', 'await']);

  const scanTemplate = () => {
    // At a template's text: copy to the closing backtick or a `${`.
    while (i < n) {
      const c = src[i];
      if (c === '\\') {
        out += src.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (c === '`') {
        out += c;
        i += 1;
        prev = '`';
        return;
      }
      if (c === '$' && src[i + 1] === '{') {
        out += '${';
        i += 2;
        templates.push(depth);
        depth += 1;
        prev = '{';
        return;
      }
      out += c;
      i += 1;
    }
  };

  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
      prev = c;
      word = '';
      continue;
    }
    if (c === '`') {
      out += c;
      i += 1;
      scanTemplate();
      continue;
    }
    if (c === '{') depth += 1;
    if (c === '}') {
      if (templates.length > 0 && templates[templates.length - 1] === depth - 1) {
        templates.pop();
        depth -= 1;
        out += c;
        i += 1;
        scanTemplate();
        continue;
      }
      depth -= 1;
    }
    if (c === '/' && (REGEX_AFTER.has(prev) || REGEX_WORDS.has(word))) {
      let j = i + 1;
      let inClass = false;
      while (j < n && src[j] !== '\n') {
        if (src[j] === '\\') {
          j += 2;
          continue;
        }
        if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        else if (src[j] === '/' && !inClass) break;
        j += 1;
      }
      out += src.slice(i, j + 1);
      i = j + 1;
      prev = '/';
      word = '';
      continue;
    }
    out += c;
    i += 1;
    if (/[\w$]/.test(c)) {
      word = /[\w$]/.test(prev) ? word + c : c;
      prev = c;
    } else if (!/\s/.test(c)) {
      prev = c;
      word = '';
    }
  }
  return out;
}

/** Every non-loopback host spelled in a URL literal in `code`, with its line. */
function remoteHosts(code) {
  const hosts = [];
  for (const match of code.matchAll(/\b(?:https?|wss?):\/\/([^/\s'"`:?#)\\$]*)/g)) {
    const host = match[1];
    // A host built at runtime is the fetch form's to see, not this rule's.
    if (!/^(?:[\w-]+\.)*[\w-]+$|^\[[\da-f:.]+\]$/i.test(host)) continue;
    if (LOOPBACK_HOST.test(host)) continue;
    // An XML namespace names a vocabulary; nothing dereferences it.
    if (host === 'www.w3.org') continue;
    hosts.push({ host, line: code.slice(0, match.index).split('\n').length });
  }
  return hosts;
}

/**
 * `src` with comments blanked and type-only imports too: `import type … from
 * 'ws'` and `typeof import('ws')` name a module's types and load nothing.
 */
function codeOf(src) {
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  return stripComments(src)
    .replace(/\bimport\s+type\b[^;]*?\bfrom\s*['"][^'"]+['"]/g, blank)
    .replace(/\btypeof\s+import\s*\(\s*['"][^'"]+['"]\s*\)/g, blank);
}

const problems = [];
const inventory = [];
/** Each inventoried file's remote hosts, for the stale-`REMOTE_LITERALS` check. */
const hostsByFile = new Map();


function checkClass(rel, entry) {
  const cls = entry?.class;
  if (typeof cls !== 'string' || typeof entry.reason !== 'string' || entry.reason.length < 20) {
    problems.push(`${rel}: OUTBOUND_SITES entry needs a class and a reason a reviewer can check.`);
    return null;
  }
  for (const [placed, dirs, where] of [['phone', PHONE_DIRS, 'the phone'], ['site', SITE_DIRS, 'dormouse.sh or Hosted']]) {
    const inside = dirs.some((dir) => rel.startsWith(dir));
    if (cls === placed && !inside) problems.push(`${rel}: classed ${placed}, but is not under ${dirs.join(', ')}.`);
    if (inside && cls !== placed) problems.push(`${rel}: ${placed} code classed ${cls}; it runs on ${where}.`);
  }
  if (cls.startsWith('guarded:')) {
    if (!CHOKES.has(cls.slice('guarded:'.length))) problems.push(`${rel}: unknown choke point in ${cls}.`);
  } else if (cls.startsWith('user:')) {
    if (cls.length <= 'user:'.length) problems.push(`${rel}: a user: class names its trigger.`);
  } else if (!PLAIN_CLASSES.has(cls)) {
    problems.push(`${rel}: unknown class ${cls}.`);
  }
  return cls;
}

// --- Rules 1–3: the source inventory -------------------------------------------
const fileForms = FORMS.filter((form) => form.re);
for (const rel of trackedFiles().filter(isShippedSource)) {
  // A tracked path can still be absent mid-rebase or in a sparse checkout.
  if (!existsSync(join(repoRoot, rel))) continue;
  const code = codeOf(readRepoFile(rel));
  const hits = [];
  for (const form of fileForms) {
    const match = form.re.exec(code);
    if (match) hits.push({ form, line: lineOf(code, match.index) });
  }
  const hosts = remoteHosts(code);
  if (hosts.length > 0) hits.push({ form: { label: 'remote URL literal' }, line: hosts[0].line });

  // Rule 2b holds whether or not the file is in the inventory.
  if (rel !== RUNTIME_OWNER) {
    const runtime = /\bnew\s+(?:BurrowRuntime|OneTimeRuntime)\s*\(/.exec(code);
    if (runtime) {
      problems.push(
        `${rel}:${lineOf(code, runtime.index)}: constructs a Burrow runtime outside ${RUNTIME_OWNER}.\n`
        + '      Only the Burrow service may: it hands each runtime its guarded transport\n'
        + '      and holds it under Nothing (docs/specs/remote-network.md -> "Policy").',
      );
    }
  }

  if (hits.length === 0) continue;
  inventory.push({ rel, hits });
  const never = hits.find((h) => h.form.never);
  if (never) {
    problems.push(
      `${rel}:${never.line}: spells ${never.form.label}, which no OUTBOUND_SITES class admits.\n`
      + '      Dormouse sends no usage telemetry; visit analytics belong to website/ alone\n'
      + '      (docs/specs/security-local.md -> "Network policy").',
    );
  }
  const entry = OUTBOUND_SITES[rel];
  if (!entry) {
    problems.push(
      `${rel}:${hits[0].line}: spells ${hits.map((h) => h.form.label).join(', ')} with no OUTBOUND_SITES entry.\n`
      + '      Every network primitive in shipped code is classified: say which choke point\n'
      + '      guards it, which user action triggers it, or that it reaches only this machine\n'
      + '      (docs/specs/security-local.md -> "Network policy").',
    );
    continue;
  }
  hostsByFile.set(rel, hosts);
  const cls = checkClass(rel, entry);

  // Rule 2a: a guarded file uses the guard, never the global.
  if (cls?.startsWith('guarded:') && !GUARD_BUILDERS.has(rel)) {
    const global = hits.find((h) => h.form.global);
    if (global) {
      problems.push(
        `${rel}:${global.line}: a ${cls} file names the global transport (${global.form.label}).\n`
        + '      Take the guarded fetch or socket factory as a parameter with no default;\n'
        + '      the global bypasses the network policy\'s choke point.',
      );
    }
    const bare = hits.find((h) => h.form.label === 'fetch call');
    if (bare && !/\bfetch\??\s*:\s*typeof\s+globalThis\.fetch\b/.test(code)) {
      problems.push(
        `${rel}:${bare.line}: a ${cls} file calls a fetch it does not take as a parameter.\n`
        + '      Bind `fetch: typeof globalThis.fetch` from the guard; a bare call is the global.',
      );
    }
  }

  // Rule 3: remote literal hosts.
  const allowedHosts = REMOTE_LITERALS[rel]?.hosts ?? [];
  for (const { host, line } of hosts) {
    if (allowedHosts.includes(host)) continue;
    problems.push(
      `${rel}:${line}: spells the remote host ${host}, which REMOTE_LITERALS does not admit here.\n`
      + '      A host Dormouse reaches on its own comes from lib/src/host/relay-origin.ts,\n'
      + '      the updater endpoint, or ice-servers.ts; a link the user opens, from a listed builder.',
    );
  }
}

for (const rel of Object.keys(OUTBOUND_SITES)) {
  if (hostsByFile.has(rel)) continue;
  problems.push(
    existsSync(join(repoRoot, rel))
      ? `${rel}: OUTBOUND_SITES entry no longer spells any form — drop it from scripts/outbound-lint.mjs.`
      : `${rel}: OUTBOUND_SITES entry names a file that does not exist — drop it from scripts/outbound-lint.mjs.`,
  );
}
for (const [rel, { hosts: allowed }] of Object.entries(REMOTE_LITERALS)) {
  const spelled = hostsByFile.get(rel) ?? [];
  for (const host of allowed) {
    if (!spelled.some((h) => h.host === host)) {
      problems.push(`${rel}: REMOTE_LITERALS admits ${host}, which the file no longer spells — drop it.`);
    }
  }
}
if (inventory.length === 0) {
  problems.push('no network primitive matched in any shipped file — FORMS has stopped seeing the code.');
}

// --- Rule 4: CSP --------------------------------------------------------------

/**
 * Whether one CSP source keeps the page on this machine: a keyword, a nonce or
 * hash, IPC, `data:`/`blob:`, VS Code's resource origin, or loopback.
 */
function localSource(source) {
  if (/^'(?:self|none|unsafe-inline|unsafe-eval|wasm-unsafe-eval|strict-dynamic|unsafe-hashes|report-sample)'$/.test(source)) return true;
  if (/^'(?:nonce|sha256|sha384|sha512)-[^']*'$/.test(source)) return true;
  if (['data:', 'blob:', 'ipc:', 'http://ipc.localhost', '${webview.cspSource}'].includes(source)) return true;
  return /^(?:https?|wss?):\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::(?:\d+|\*))?$/.test(source);
}

/**
 * Directives with no `default-src` fallback, so a policy that omits one admits
 * any origin there. `frame-ancestors` is required only of the Standalone CSP,
 * which Tauri sends as a header: a `<meta>` policy (VS Code's) ignores it, and
 * the viewers are framed by the webview.
 */
const NO_FALLBACK = ['base-uri', 'form-action'];
const TAURI_REQUIRED = [...NO_FALLBACK, 'frame-ancestors'];

function checkCsp(where, policy, required = NO_FALLBACK) {
  const directives = policy.split(';').map((d) => d.trim()).filter(Boolean);
  const names = new Set(directives.map((d) => d.split(/\s+/)[0]));
  if (directives.length === 0) problems.push(`${where}: an empty CSP — the parse found nothing to check.`);
  else if (!names.has('default-src')) {
    problems.push(`${where}: no default-src, so every fetch directive it omits admits any origin.`);
  }
  for (const name of required.filter((n) => directives.length > 0 && !names.has(n))) {
    problems.push(`${where}: no ${name}, which does not fall back to default-src and so admits any origin.`);
  }
  for (const directive of directives) {
    const [name, ...sources] = directive.split(/\s+/);
    if (!/-src(?:-elem|-attr)?$/.test(name) && !TAURI_REQUIRED.includes(name)) continue;
    for (const source of sources) {
      if (localSource(source)) continue;
      problems.push(
        `${where}: ${name} admits ${source}.\n`
        + '      A webview or viewer page loads only from itself, IPC, data:/blob:, or loopback;\n'
        + '      anything else is a request the network policy never sees.',
      );
    }
  }
}

const tauriConf = JSON.parse(readRepoFile('standalone/src-tauri/tauri.conf.json'));
checkCsp('standalone/src-tauri/tauri.conf.json app.security.csp', tauriConf.app?.security?.csp ?? '', TAURI_REQUIRED);
if (tauriConf.app?.security?.devCsp) checkCsp('standalone/src-tauri/tauri.conf.json app.security.devCsp', tauriConf.app.security.devCsp, TAURI_REQUIRED);
if (tauriConf.app?.withGlobalTauri) {
  problems.push('standalone/src-tauri/tauri.conf.json: app.withGlobalTauri exposes the Tauri API to every script in the page.');
}

{
  const rel = 'vscode-ext/src/webview-html.ts';
  const text = readRepoFile(rel);
  const block = /const\s+csp\s*=\s*\[([\s\S]*?)\]\s*\.join\(\s*['"];\s*['"]\s*\)/.exec(text);
  const parts = block ? [...stripComments(block[1]).matchAll(/`([^`]*)`/g)].map((m) => m[1]) : [];
  if (parts.length === 0) problems.push(`${rel}: found no \`const csp = [...]\` directive list — the CSP moved and is unchecked.`);
  else checkCsp(rel, parts.join('; ').replace(/'nonce-\$\{nonce\}'/g, "'nonce-x'"));
}

{
  let viewerCsps = 0;
  for (const rel of trackedFiles().filter((f) => f.startsWith('dor-tools/suite/src/') && isShippedSource(f))) {
    const text = readRepoFile(rel);
    for (const match of text.matchAll(/\bconst\s+(\w*CSP)\s*=\s*(['"`])((?:(?!\2).)*)\2/g)) {
      viewerCsps += 1;
      checkCsp(`${rel} ${match[1]}`, match[3]);
    }
  }
  if (viewerCsps === 0) problems.push('dor-tools/suite/src: found no `const *CSP = "…"` — the viewer CSPs moved and are unchecked.');
}

// --- Rule 5: Tauri ------------------------------------------------------------
{
  const rel = 'standalone/src-tauri/src/lib.rs';
  const plugins = [...stripComments(readRepoFile(rel)).matchAll(/\.plugin\(\s*([\w:]+)/g)].map((m) => m[1].split('::')[0]).sort();
  const expected = ['tauri_plugin_shell', 'tauri_plugin_single_instance', 'tauri_plugin_updater'];
  if (JSON.stringify(plugins) !== JSON.stringify(expected)) {
    problems.push(`${rel}: registers plugins ${JSON.stringify(plugins)}; exactly ${JSON.stringify(expected)} are allowed.`);
  }
  const WRY = /\bwry\s*::/;
  for (const file of trackedFiles().filter((f) => f.startsWith('standalone/src-tauri/src/') && f.endsWith('.rs'))) {
    const code = stripComments(readRepoFile(file));
    const hit = /\b(?:reqwest|ureq|hyper|TcpStream|TcpListener|UdpSocket|ToSocketAddrs)\b/.exec(code);
    if (hit) problems.push(`${file}:${lineOf(code, hit.index)}: names ${hit[0]}; the Rust host opens no socket of its own.`);
    const wry = file === PANE_WEBVIEW ? null : WRY.exec(code);
    if (wry) problems.push(`${file}:${lineOf(code, wry.index)}: builds with wry outside ${PANE_WEBVIEW}, which alone holds a pane webview to its page boundary.`);
  }
  const pane = existsSync(join(repoRoot, PANE_WEBVIEW)) ? stripComments(readRepoFile(PANE_WEBVIEW)) : '';
  if (!WRY.test(pane)) problems.push(`${PANE_WEBVIEW}: builds no wry webview — the pane-webview rules are checking nothing.`);
  const bridge = /\.with_(?:ipc_handler|initialization_script|custom_protocol|asynchronous_custom_protocol)|\.with_devtools\s*\((?!\s*false\s*\))/.exec(pane);
  if (bridge) {
    problems.push(
      `${PANE_WEBVIEW}:${lineOf(pane, bridge.index)}: ${bridge[0]} hands a pane webview's page a way into Dormouse.\n`
      + '      A pane webview loads the internet at its real origin; it gets no IPC, script,\n'
      + '      scheme, or devtools (docs/specs/webview-pane.md -> "Page boundary").',
    );
  }
  // Absent is not off: wry turns devtools on in a debug build, so every builder
  // chain must say `with_devtools(false)` before it builds.
  const SPEC = 'docs/specs/security-local.md -> "Webview panes"';
  const builders = [...pane.matchAll(/\bWebViewBuilder\s*::\s*new(?:_with_web_context)?\s*\(/g)];
  if (pane && builders.length === 0) problems.push(`${PANE_WEBVIEW}: found no \`WebViewBuilder::new\` — the devtools rule is checking nothing.`);
  for (const builder of builders) {
    const end = /\.build(?:_as_child)?\s*\(/g;
    end.lastIndex = builder.index;
    const stop = end.exec(pane);
    if (!stop || !/\.with_devtools\s*\(\s*false\s*\)/.test(pane.slice(builder.index, stop.index))) {
      problems.push(`${PANE_WEBVIEW}:${lineOf(pane, builder.index)}: a builder chain without .with_devtools(false) gets devtools in a debug build (${SPEC}).`);
    }
  }
  // The Windows module, to the end of the file: WebView2's own controls.
  const windows = /#\[cfg\(windows\)\]\s*mod\s+imp\b/.exec(pane);
  if (pane && !windows) problems.push(`${PANE_WEBVIEW}: found no \`#[cfg(windows)] mod imp\` — the WebView2 rules are checking nothing.`);
  const win = windows ? pane.slice(windows.index) : '';
  const at = (index) => `${PANE_WEBVIEW}:${lineOf(pane, windows.index + index)}`;
  if (windows) {
    // The argument list of `add_LaunchingExternalUriScheme(`, parentheses balanced.
    const launch = /\badd_LaunchingExternalUriScheme\s*\(/.exec(win);
    let handler = '';
    if (launch) {
      let depth = 1;
      let i = launch.index + launch[0].length;
      for (; i < win.length && depth > 0; i += 1) depth += win[i] === '(' ? 1 : win[i] === ')' ? -1 : 0;
      handler = win.slice(launch.index, i);
    }
    if (!/\bSetCancel\s*\(\s*true\s*\)/.test(handler)) {
      problems.push(`${launch ? at(launch.index) : PANE_WEBVIEW}: no LaunchingExternalUriScheme handler that calls SetCancel(true); WebView2 would hand mailto: and the like to another app (${SPEC}).`);
    }
    if (!/\.with_additional_browser_args\s*\(\s*"[^"]*--disable-features=[\w,]*\bmsSmartScreenProtection\b/.test(win)) {
      problems.push(`${PANE_WEBVIEW}: the Windows builder's browser args do not disable msSmartScreenProtection; SmartScreen sends every visited URL to Microsoft (${SPEC}).`);
    }
    if (!/\bSetIsReputationCheckingRequired\s*\(\s*false\s*\)/.test(win)) {
      problems.push(`${PANE_WEBVIEW}: no SetIsReputationCheckingRequired(false); SmartScreen sends every visited URL to Microsoft (${SPEC}).`);
    }
    // The download handler never hears the engine's own "Save as".
    if (!/==\s*"saveAs"\s*\{\s*\w+\.RemoveValueAtIndex\s*\(/.test(win)) {
      problems.push(`${PANE_WEBVIEW}: the Windows context menu keeps "Save as", which writes the page to disk past the download handler (${SPEC}).`);
    }
    // wry's `Drop` for a child WebView2 removes the app webview's own subclass,
    // so each Windows pane view leaks one reference and is closed by hand.
    const builds = [...win.matchAll(/\bWebViewBuilder\s*::\s*new(?:_with_web_context)?\s*\(/g)].length;
    const leaks = [...win.matchAll(/\bmem\s*::\s*forget\s*\(\s*Rc\s*::\s*clone\s*\(\s*&\s*\w+\s*\)\s*\)/g)].length;
    if (leaks < builds) {
      problems.push(`${PANE_WEBVIEW}: the Windows module builds ${builds} view(s) but leaks ${leaks} with std::mem::forget(Rc::clone(&view)); a dropped pane view unhooks the app webview (${SPEC}).`);
    }
    const unleak = /\bRc\s*::\s*(?:try_unwrap|into_inner)\b|\bdrop\s*\(\s*[\w.&*\s]*view/i.exec(win);
    if (unleak) problems.push(`${at(unleak.index)}: ${unleak[0]} drops a Windows pane view, which unhooks the app webview (${SPEC}).`);
  }
  const cargo = readRepoFile('standalone/src-tauri/Cargo.toml');
  if (/["/]unstable"/.test(cargo.replace(/#.*$/gm, ''))) {
    problems.push('standalone/src-tauri/Cargo.toml: enables an `unstable` feature; Tauri\'s multiwebview builds the app webview as a child, whose page never sees a menu chord (docs/specs/webview-pane.md -> "Host capability").');
  }
  // Every crate a non-dev, non-build dependency table pulls in, under each
  // spelling Cargo accepts: a bare or quoted key (dotted keys included), a
  // `[dependencies.<name>]` table, and the real crate behind `package = "…"`.
  const deps = [...cargo.matchAll(/^\[([^\]\n]*)\]\n([\s\S]*?)(?=^\[|$(?![\s\S]))/gm)]
    .filter((m) => /(?:^|\.)dependencies(?:\.|$)/.test(m[1]) && !/(?:^|\.)(?:dev|build)-dependencies(?:\.|$)/.test(m[1]))
    .flatMap((m) => {
      const table = /(?:^|\.)dependencies\.("?)([\w-]+)\1$/.exec(m[1]);
      const keys = table ? [table[2]] : [...m[2].matchAll(/^"?([\w-]+)"?(?:\.[\w.-]+)?\s*=/gm)].map((d) => d[1]);
      return [...keys, ...[...m[2].matchAll(/\bpackage\s*=\s*"([\w-]+)"/g)].map((d) => d[1])];
    });
  if (deps.length === 0) problems.push('standalone/src-tauri/Cargo.toml: found no [dependencies] — the parse is checking nothing.');
  for (const dep of deps) {
    if (/^tauri-plugin-(?:http|websocket|upload|opener)$|^(?:reqwest|ureq|hyper|hyper-util|isahc|attohttpc|curl|surf|tungstenite|tokio-tungstenite)$/.test(dep)) {
      problems.push(`standalone/src-tauri/Cargo.toml: depends on ${dep}, a network client the policy cannot see.`);
    }
  }
  const capabilities = trackedFiles().filter((f) => f.startsWith('standalone/src-tauri/capabilities/') && f.endsWith('.json'));
  if (capabilities.length === 0) problems.push('standalone/src-tauri/capabilities: no capability files found.');
  // Tauri also takes a capability inlined in tauri.conf.json, held to the same rules.
  const inline = (tauriConf.app?.security?.capabilities ?? []).flatMap((cap, i) => (typeof cap === 'object' && cap
    ? [[`standalone/src-tauri/tauri.conf.json app.security.capabilities[${i}]`, cap]]
    : []));
  for (const [file, cap] of [...capabilities.map((f) => [f, JSON.parse(readRepoFile(f))]), ...inline]) {
    if (cap.remote) problems.push(`${file}: a remote URL scope hands the Tauri API to a page off this machine.`);
    const perms = (cap.permissions ?? []).map((p) => (typeof p === 'string' ? p : p.identifier));
    if (!file.endsWith('/main-only.json') && perms.some((p) => /^updater:/.test(p))) {
      problems.push(`${file}: grants an updater permission outside main-only.json.`);
    }
    for (const p of perms) {
      if (/^(?:http|websocket|upload|opener):/.test(p)) problems.push(`${file}: grants ${p}, a network plugin.`);
    }
  }
}

// -----------------------------------------------------------------------------
if (problems.length > 0) {
  console.error(`outbound-lint: ${problems.length} problem(s)\n`);
  for (const p of problems) console.error(`  ${p}`);
  console.error('\nThe rules are in docs/specs/security-local.md ("Network policy").');
  process.exit(1);
}
console.log(`outbound-lint: OK (${inventory.length} classified files)\n`);
const byClass = new Map();
for (const { rel } of inventory) {
  const cls = OUTBOUND_SITES[rel].class;
  if (!byClass.has(cls)) byClass.set(cls, []);
  byClass.get(cls).push(rel);
}
for (const cls of [...byClass.keys()].sort()) {
  console.log(`  ${cls}:`);
  for (const rel of byClass.get(cls)) console.log(`    ${rel}`);
}
