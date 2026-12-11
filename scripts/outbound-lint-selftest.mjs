#!/usr/bin/env node
/**
 * Proves `outbound-lint.mjs` is load-bearing: plant one violation per network
 * form and per rule, and require the lint to go red *naming that violation* —
 * a case that goes red for some other reason proves nothing about its rule.
 *
 * Why this exists rather than trusting a green run: the lint's job is to *find*
 * a primitive, and a finding check's characteristic failure is passing because
 * its pattern cannot see the spelling somebody used. `FORMS` in the lint is the
 * one list of what it looks for; this file keys a fixture to each label and
 * goes red on any form it has no fixture for.
 *
 * Each case edits one real, tracked file in a sandbox copy of the tree
 * (`scripts/lint-kit.mjs` owns the sandbox).
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { appendText as append, makeSelftest, replaceText as replace } from './lint-kit.mjs';

const LINT = 'scripts/outbound-lint.mjs';

/**
 * A shipped component with no network form and no `OUTBOUND_SITES` entry, so a
 * form appended here is an unclassified one — the unguarded `fetch` in
 * `lib/src/components` the lint exists to stop.
 */
const TARGET = 'lib/src/components/HeaderActionButton.tsx';
/** A test file: a form there is out of scope, so the lint must stay green. */
const TEST_TARGET = 'lib/src/lib/feature-flags.test.ts';

/**
 * One fixture per form, keyed by the label the lint's `FORMS` carries, each
 * written to match that form alone. Several fixtures may share a label.
 */
const FIXTURES = [
  ['fetch call', "\nexport const __selftest = () => fetch('/x');\n"],
  ['global fetch', '\nexport const __selftest = globalThis.fetch;\n'],
  ['global fetch', '\nexport const __selftest = window.fetch;\n'],
  ['new WebSocket', '\nexport const __selftest = (u: string) => new WebSocket(u);\n'],
  ['global WebSocket', '\nexport const __selftest = globalThis.WebSocket;\n'],
  ['ws module', "\nexport const __selftest = require('ws');\n"],
  ['ws module', "\nimport { WebSocket as __Ws } from 'ws';\nexport const __selftest = __Ws;\n"],
  ['XMLHttpRequest', '\nexport const __selftest = () => new XMLHttpRequest();\n'],
  ['EventSource', '\nexport const __selftest = (u: string) => new EventSource(u);\n'],
  ['sendBeacon', '\nexport const __selftest = (u: string) => navigator.sendBeacon(u);\n'],
  ['http(s) request', '\nexport const __selftest = (h: any, u: string) => h.x(https.request(u));\n'],
  ['http(s) request', '\nexport const __selftest = (u: string) => http.get(u);\n'],
  ['http(s) request import', "\nimport { get as __get } from 'node:http';\nexport const __selftest = __get;\n"],
  ['https module', "\nimport * as __https from 'node:https';\nexport const __selftest = __https;\n"],
  ['net connect', "\nexport const __selftest = () => net.connect(443, 'h');\n"],
  ['net connect', "\nexport const __selftest = () => tls.connect(443, 'h');\n"],
  ['net connect', '\nexport const __selftest = () => new net.Socket();\n'],
  ['net connect import', "\nimport { createConnection as __c } from 'node:net';\nexport const __selftest = __c;\n"],
  ['tls or http2 module', "\nexport const __selftest = require('node:http2');\n"],
  ['dgram module', "\nexport const __selftest = require('dgram');\n"],
  ['dns module', "\nimport { lookup as __lookup } from 'node:dns/promises';\nexport const __selftest = __lookup;\n"],
  ['undici', "\nexport const __selftest = require('undici');\n"],
  ['RTCPeerConnection', '\nexport const __selftest = () => new RTCPeerConnection({});\n'],
  ['node-datachannel', "\nexport const __selftest = require('node-datachannel/polyfill');\n"],
  ['Tauri plugin', "\nexport const __selftest = () => import('@tauri-apps/plugin-http');\n"],
  ['openExternal', '\nexport const __selftest = (p: any, u: string) => p.openExternal(u);\n'],
  ['window.open', '\nexport const __selftest = (u: string) => window.open(u);\n'],
  ['remote Worker', '\nexport const __selftest = (u: string) => new Worker(u);\n'],
  ['importScripts', '\nexport const __selftest = (u: string) => importScripts(u);\n'],
  ['analytics SDK', "\nexport const __selftest = () => import('posthog-js');\n"],
  ['analytics SDK', "\nimport __ph from 'posthog-js/dist/module.slim.no-external.js';\nexport const __selftest = __ph;\n"],
  ['remote URL literal', "\nexport const __selftest = 'https://cdn.example.net/x.js';\n"],
  ['remote URL literal', '\nexport const __selftest = (p: string) => `wss://relay.example.net/${p}`;\n'],
];

const selftest = makeSelftest('outbound-lint.mjs');
for (const [name, source] of FIXTURES) {
  selftest.withMutationReporting(
    TARGET,
    append(source),
    `spells ${name} with no OUTBOUND_SITES entry`,
    `${name}\n      adding this to ${TARGET} does not report it — outbound-lint cannot see the form`,
  );
}

// Every shipped package is in scope, not only the one `TARGET` sits in.
const PACKAGE_TARGET = 'dor-tools/api/src/sanitize.ts';
selftest.withMutationReporting(
  PACKAGE_TARGET,
  append(FIXTURES[0][1]),
  `spells ${FIXTURES[0][0]} with no OUTBOUND_SITES entry`,
  `${PACKAGE_TARGET}\n      a network form in a shipped package outside SHIPPED_DIRS passes outbound-lint`,
);

// A form inside a comment opens nothing, and a test file is out of scope; both
// must stay green, or the lint pushes people to delete comments and tests.
selftest.withAppendedOutput(
  TARGET,
  "\n// fetch('https://cdn.example.net/x.js'); new WebSocket(u);\n/* globalThis.fetch */\n",
  'outbound-lint: OK',
  `${TARGET}\n      a network form inside a comment turns outbound-lint red`,
);
selftest.withAppendedOutput(
  TEST_TARGET,
  FIXTURES[0][1],
  'outbound-lint: OK',
  `${TEST_TARGET}\n      a network form in a test file turns outbound-lint red`,
);

// --- Structural rules ----------------------------------------------------------
const STRUCTURAL = [
  [
    'lib/src/remote/burrow/burrow-fetch.ts',
    append('\nexport const __selftest = (f?: typeof globalThis.fetch) => f ?? globalThis.fetch;\n'),
    'names the global transport (global fetch)',
    'a globalThis.fetch fallback in burrow-fetch',
  ],
  [
    'lib/src/remote/burrow/enrollment.ts',
    append('\nexport const __selftest = (u: string) => new WebSocket(u);\n'),
    'names the global transport (new WebSocket)',
    'a new WebSocket in a guarded file outside the service',
  ],
  [
    'lib/src/host/remote/native-direct-peer.ts',
    append("\nexport const __selftest = () => fetch('/x');\n"),
    'calls a fetch it does not take as a parameter',
    'a bare fetch in a guarded file that binds no fetch parameter',
  ],
  [
    TARGET,
    append('\nexport const __selftest = (o: any) => new BurrowRuntime(o);\n'),
    'constructs a Burrow runtime outside',
    'new BurrowRuntime outside the service',
  ],
  [
    'lib/src/host/remote/direct-peering.ts',
    append('\nexport const __selftest = (o: any) => new OneTimeRuntime(o);\n'),
    'constructs a Burrow runtime outside',
    'new OneTimeRuntime outside the service',
  ],
  [
    'lib/src/remote/burrow/burrow-fetch.ts',
    append("\nexport const __selftest = () => import('posthog-js');\n"),
    'spells analytics SDK, which no OUTBOUND_SITES class admits',
    'an analytics SDK in a file OUTBOUND_SITES already classifies',
  ],
  [
    'lib/src/host/relay-origin.ts',
    append("\nexport const __selftest = 'https://relay.example.net';\n"),
    'spells the remote host relay.example.net',
    'an unlisted host in a file REMOTE_LITERALS covers',
  ],
  [
    'dor/src/commands/split.ts',
    replace('https://example.com', 'example.com'),
    'REMOTE_LITERALS admits example.com, which the file no longer spells',
    'a stale REMOTE_LITERALS host',
  ],
  [
    'lib/src/components/HostedEnrollment.tsx',
    replace(
      "const HOSTED_PAGE_URL = 'https://dormouse.sh/hosted/';",
      "const HOSTED_PAGE_URL = '/hosted/';",
    ),
    'OUTBOUND_SITES entry no longer spells any form',
    'a stale OUTBOUND_SITES entry',
  ],
  [
    LINT,
    replace("class: 'phone',\n    reason: 'The phone\\'s RTCPeerConnection", "class: 'loopback',\n    reason: 'The phone\\'s RTCPeerConnection"),
    'phone code classed loopback',
    'phone code given a desktop class',
  ],
  [
    LINT,
    replace("  'lib/src/host/tool-save.ts': {\n    class: 'loopback',", "  'lib/src/host/tool-save-gone.ts': {\n    class: 'loopback',"),
    'spells http(s) request import with no OUTBOUND_SITES entry',
    'the Tool save request left unclassified',
  ],
  [
    LINT,
    replace("class: 'guarded:managed-voice'", "class: 'guarded:somewhere'"),
    'unknown choke point in guarded:somewhere',
    'a guarded class naming no choke point',
  ],
  [
    LINT,
    replace("class: 'dev-only',\n    reason: 'Loaded only when", "class: 'phone',\n    reason: 'Loaded only when"),
    'classed phone, but is not under',
    'desktop code classed phone',
  ],
  [
    LINT,
    replace("class: 'site',\n    reason: 'The plan cards read", "class: 'loopback',\n    reason: 'The plan cards read"),
    'site code classed loopback',
    'site code given a desktop class',
  ],
  [
    LINT,
    replace("class: 'dev-only',\n    reason: 'Loaded only when", "class: 'site',\n    reason: 'Loaded only when"),
    'classed site, but is not under',
    'desktop code classed site',
  ],
];

// --- CSP -------------------------------------------------------------------------
const CSP = [
  [
    'standalone/src-tauri/tauri.conf.json',
    replace('connect-src ipc:', 'connect-src https://cdn.example.net ipc:'),
    'connect-src admits https://cdn.example.net',
    'a CDN in the Standalone connect-src',
  ],
  [
    'standalone/src-tauri/tauri.conf.json',
    replace("default-src 'self'; ", ''),
    'no default-src',
    'a Standalone CSP with no default-src fallback',
  ],
  [
    'standalone/src-tauri/tauri.conf.json',
    replace("script-src 'self'", "script-src 'self' https:"),
    'script-src admits https:',
    'a scheme source in the Standalone script-src',
  ],
  [
    'vscode-ext/src/webview-html.ts',
    replace('`img-src ${webview.cspSource} data: blob:`', '`img-src ${webview.cspSource} data: blob: https:`'),
    'img-src admits https:',
    'https: in the VS Code webview img-src',
  ],
  [
    'vscode-ext/src/webview-html.ts',
    replace('`frame-src http://127.0.0.1:* http://localhost:*`', '`frame-src http://127.0.0.1:* http://localhost:* *`'),
    'frame-src admits *',
    'a wildcard in the VS Code webview frame-src',
  ],
  [
    'dor-tools/suite/src/editor-page.ts',
    replace("worker-src 'self'", "worker-src 'self' https://cdn.jsdelivr.net"),
    'worker-src admits https://cdn.jsdelivr.net',
    'a CDN in a built-in viewer CSP',
  ],
  [
    'dor-tools/suite/src/image-format.ts',
    replace("img-src data:;", "img-src data: https:;"),
    'img-src admits https:',
    'https: in the image viewer CSP',
  ],
  // Directives with no default-src fallback: each must be declared, not only
  // checked where present.
  ...["base-uri", "form-action", "frame-ancestors"].map((name) => [
    'standalone/src-tauri/tauri.conf.json',
    replace(`; ${name} 'none'`, ''),
    `no ${name}`,
    `a Standalone CSP with no ${name}`,
  ]),
  ...["base-uri", "form-action"].map((name) => [
    'vscode-ext/src/webview-html.ts',
    replace(`\`${name} 'none'\`,`, ''),
    `no ${name}`,
    `a VS Code webview CSP with no ${name}`,
  ]),
  [
    'dor-tools/suite/src/editor-page.ts',
    replace("; form-action 'none'", ''),
    'no form-action',
    'a built-in viewer CSP with no form-action',
  ],
  [
    'dor-tools/suite/src/image-format.ts',
    replace("; base-uri 'none'", ''),
    'no base-uri',
    'an image viewer CSP with no base-uri',
  ],
  [
    'standalone/src-tauri/tauri.conf.json',
    replace("form-action 'none'", 'form-action https://forms.example.net'),
    'form-action admits https://forms.example.net',
    'a remote form target in the Standalone CSP',
  ],
];

// --- Tauri -----------------------------------------------------------------------
const PANE = 'standalone/src-tauri/src/pane_webview.rs';
const TAURI = [
  [
    'standalone/src-tauri/src/lib.rs',
    replace(
      '.plugin(tauri_plugin_updater::Builder::new().build())',
      '.plugin(tauri_plugin_updater::Builder::new().build())\n        .plugin(tauri_plugin_http::init())',
    ),
    'registers plugins',
    'tauri_plugin_http registered',
  ],
  [
    'standalone/src-tauri/src/lib.rs',
    replace('.plugin(tauri_plugin_single_instance::init(', '.plugin(tauri_plugin_other::init('),
    'registers plugins',
    'the single-instance plugin swapped for another',
  ],
  [
    'standalone/src-tauri/src/log_tail.rs',
    append('\n#[allow(dead_code)]\nfn __selftest() { let _ = std::net::TcpStream::connect("example.net:443"); }\n'),
    'names TcpStream',
    'a Rust TcpStream',
  ],
  [
    'standalone/src-tauri/Cargo.toml',
    replace('tauri-plugin-updater = "2"\n', 'tauri-plugin-updater = "2"\ntauri-plugin-http = "2"\n'),
    'depends on tauri-plugin-http',
    'tauri-plugin-http in [dependencies]',
  ],
  [
    'standalone/src-tauri/Cargo.toml',
    replace('getrandom = "0.4"\n', 'getrandom = "0.4"\nreqwest = "0.12"\n'),
    'depends on reqwest',
    'an HTTP client crate in [dependencies]',
  ],
  [
    'standalone/src-tauri/Cargo.toml',
    replace('getrandom = "0.4"\n', 'getrandom = "0.4"\nnetc = { package = "reqwest", version = "0.12" }\n'),
    'depends on reqwest',
    'an HTTP client crate renamed with package =',
  ],
  [
    'standalone/src-tauri/Cargo.toml',
    replace('getrandom = "0.4"\n', 'getrandom = "0.4"\n"reqwest" = "0.12"\n'),
    'depends on reqwest',
    'an HTTP client crate under a quoted key',
  ],
  [
    'standalone/src-tauri/Cargo.toml',
    replace('[target.\'cfg(unix)\'.dependencies]', '[dependencies.reqwest]\nversion = "0.12"\n\n[target.\'cfg(unix)\'.dependencies]'),
    'depends on reqwest',
    'an HTTP client crate as a [dependencies.<name>] table',
  ],
  [
    'standalone/src-tauri/capabilities/default.json',
    replace('"windows": ["main", "ws-*"],', '"windows": ["main", "ws-*"],\n  "remote": { "urls": ["https://*.example.net"] },'),
    'a remote URL scope',
    'a capability with a remote scope',
  ],
  [
    'standalone/src-tauri/capabilities/default.json',
    replace('"shell:default"', '"shell:default",\n    "updater:default"'),
    'grants an updater permission outside main-only.json',
    'an updater permission outside main-only.json',
  ],
  [
    'standalone/src-tauri/tauri.conf.json',
    replace('"security": {', '"security": {\n      "capabilities": [{ "identifier": "selftest", "windows": ["*"], "remote": { "urls": ["https://*.example.net"] }, "permissions": [] }],'),
    'a remote URL scope',
    'an inline capability in tauri.conf.json with a remote scope',
  ],
  [
    'standalone/src-tauri/tauri.conf.json',
    replace('"security": {', '"withGlobalTauri": true,\n    "security": {'),
    'withGlobalTauri',
    'withGlobalTauri enabled',
  ],
  [
    'standalone/src-tauri/src/log_tail.rs',
    append('\n#[allow(dead_code)]\nfn __selftest() { let _ = wry::WebViewBuilder::new(); }\n'),
    'builds with wry outside',
    'a wry webview outside pane_webview.rs',
  ],
  ...[
    '.with_ipc_handler(|_| {})',
    '.with_initialization_script("x")',
    '.with_initialization_script_for_main_only("x", true)',
    '.with_custom_protocol("x".into(), |_, r| r)',
    '.with_asynchronous_custom_protocol("x".into(), |_, _, _| {})',
    '.with_devtools(true)',
  ].map((call) => [
    'standalone/src-tauri/src/pane_webview.rs',
    append(`\nfn __selftest(b: wry::WebViewBuilder) -> wry::WebViewBuilder { b${call} }\n`),
    "hands a pane webview's page a way into Dormouse",
    `${call} on a pane webview`,
  ]),
  [
    PANE,
    replace('.with_devtools(false)', ''),
    'a builder chain without .with_devtools(false)',
    'the macOS pane builder leaving devtools at wry\'s default',
  ],
  [
    PANE,
    (path) => {
      const text = readFileSync(path, 'utf8');
      const at = text.lastIndexOf('.with_devtools(false)');
      if (at <= text.indexOf('.with_devtools(false)')) throw new Error(`self-test fixture: ${path} has no second .with_devtools(false)`);
      writeFileSync(path, text.slice(0, at) + text.slice(at + '.with_devtools(false)'.length));
    },
    'a builder chain without .with_devtools(false)',
    'the Windows pane builder leaving devtools at wry\'s default',
  ],
  [
    PANE,
    append('\nfn __selftest(w: &W) { let _ = wry::WebViewBuilder::new().with_url("x").build(w); }\n'),
    'a builder chain without .with_devtools(false)',
    'a new pane builder that never mentions devtools',
  ],
  [
    PANE,
    replace('add_LaunchingExternalUriScheme', 'add_SelftestRemoved'),
    'no LaunchingExternalUriScheme handler that calls SetCancel(true)',
    'the external-scheme handler unregistered',
  ],
  [
    PANE,
    (path) => {
      const text = readFileSync(path, 'utf8');
      const at = text.indexOf('SetCancel(true)', text.indexOf('add_LaunchingExternalUriScheme'));
      if (at < 0 || !text.includes('add_LaunchingExternalUriScheme')) throw new Error(`self-test fixture: ${path} cancels no external scheme`);
      writeFileSync(path, `${text.slice(0, at)}SetCancel(false)${text.slice(at + 'SetCancel(true)'.length)}`);
    },
    'no LaunchingExternalUriScheme handler that calls SetCancel(true)',
    'an external scheme let through to another app',
  ],
  [
    PANE,
    replace(',msSmartScreenProtection', ''),
    'do not disable msSmartScreenProtection',
    'SmartScreen left in the browser args',
  ],
  [
    PANE,
    replace('SetIsReputationCheckingRequired(false)', 'SetIsReputationCheckingRequired(true)'),
    'no SetIsReputationCheckingRequired(false)',
    'reputation checking turned on',
  ],
  [
    PANE,
    replace('== "saveAs"', '== "saveLinkAs"'),
    'keeps "Save as"',
    'the page menu left with Save as',
  ],
  [
    PANE,
    replace('std::mem::forget(Rc::clone(&view));', ''),
    'leaks 0 with std::mem::forget',
    'a Windows pane view no longer leaked',
  ],
  [
    PANE,
    append('\nfn __selftest(view: Rc<WebView>) { let _ = Rc::try_unwrap(view); }\n'),
    'Rc::try_unwrap drops a Windows pane view',
    'a Windows pane view unwrapped to drop',
  ],
  [
    PANE,
    append('\nfn __selftest(view: Rc<WebView>) { drop(view); }\n'),
    'drops a Windows pane view',
    'a Windows pane view dropped',
  ],
  [
    'standalone/src-tauri/Cargo.toml',
    replace('tauri = { version = "2", features = [] }', 'tauri = { version = "2", features = ["unstable"] }'),
    'enables an `unstable` feature',
    "Tauri's unstable multiwebview enabled",
  ],
];

// --- Guards against a vacuous pass ---------------------------------------------
// The rules that keep the lint from going quietly blind or accepting an
// unexplained entry. Several mutate the lint itself, since the tree would have
// to lose every instance of a form at once to trip them.
const GUARDS = [
  [
    LINT,
    replace("reason: 'Opens a link in the system browser after the user confirms it in the external-link modal.',", "reason: 'Opens links.',"),
    'OUTBOUND_SITES entry needs a class and a reason',
    'an OUTBOUND_SITES reason too short to review',
  ],
  [
    LINT,
    replace("class: 'user:link-click',\n    reason: 'Opens a link in the system browser", "class: 'user:',\n    reason: 'Opens a link in the system browser"),
    'a user: class names its trigger',
    'a user: class with no trigger',
  ],
  [
    LINT,
    replace('  if (hits.length === 0) continue;\n  inventory.push({ rel, hits });', '  continue;\n  inventory.push({ rel, hits });'),
    'no network primitive matched in any shipped file',
    'an inventory that records nothing',
  ],
  [
    'vscode-ext/src/webview-html.ts',
    replace('const csp = [', 'const policy = ['),
    'found no `const csp = [...]` directive list',
    'the VS Code CSP moved out of sight',
  ],
  [
    LINT,
    replace('(\\w*CSP)\\s*=', '(\\w*NO_SUCH_CSP)\\s*='),
    'found no `const *CSP = "…"`',
    'the viewer CSPs moved out of sight',
  ],
  [
    'standalone/src-tauri/tauri.conf.json',
    (path) => writeFileSync(path, readFileSync(path, 'utf8').replace(/"csp": "[^"]*"/, '"csp": ""')),
    'an empty CSP',
    'an empty Standalone CSP',
  ],
  [
    'standalone/src-tauri/Cargo.toml',
    (path) => writeFileSync(path, '[package]\nname = "selftest"\n'),
    'found no [dependencies]',
    'a Cargo.toml with no dependency table',
  ],
  [
    LINT,
    replace("f.startsWith('standalone/src-tauri/capabilities/')", "f.startsWith('standalone/src-tauri/no-such-capabilities/')"),
    'no capability files found',
    'capability files out of sight',
  ],
  [
    'standalone/src-tauri/capabilities/default.json',
    replace('"shell:default"', '"shell:default",\n    "http:default"'),
    'grants http:default, a network plugin',
    'a capability granting a network plugin',
  ],
  [
    'standalone/src-tauri/src/pane_webview.rs',
    (path) => writeFileSync(path, ''),
    'builds no wry webview',
    'the pane webview file out of sight',
  ],
  [
    LINT,
    replace("  'lib/src/site/PlanCards.tsx': {\n    class: 'site',", "  'lib/src/site/NoSuchFile.tsx': {\n    class: 'site',"),
    'OUTBOUND_SITES entry names a file that does not exist',
    'an OUTBOUND_SITES file that no longer exists',
  ],
  [
    LINT,
    replace("class: 'dev-only',", "class: 'bogus',"),
    'unknown class bogus',
    'an OUTBOUND_SITES class the lint does not define',
  ],
  [
    'standalone/src-tauri/tauri.conf.json',
    replace('"csp": "', '"devCsp": "default-src \'self\' https:",\n      "csp": "'),
    'app.security.devCsp: default-src admits https:',
    'a scheme source in the Standalone devCsp',
  ],
  [
    PANE,
    (path) => writeFileSync(path, readFileSync(path, 'utf8').replaceAll('WebViewBuilder::', 'WebViewMaker::')),
    'found no `WebViewBuilder::new`',
    'the pane webview builders out of sight',
  ],
  [
    PANE,
    replace('#[cfg(windows)]\nmod imp {', '#[cfg(windows)]\nmod win_imp {'),
    'found no `#[cfg(windows)] mod imp`',
    'the pane webview Windows module out of sight',
  ],
];

for (const [relative, mutate, expected, label] of [...STRUCTURAL, ...CSP, ...TAURI, ...GUARDS]) {
  selftest.withMutationReporting(
    relative,
    mutate,
    expected,
    `${label}\n      planting it in ${relative} does not report "${expected}"`,
  );
}

// Every form the lint declares needs a fixture above, or it is a claim nothing checks.
selftest.requireFixtures(LINT, FIXTURES.map(([name]) => name), 'form');

selftest.finish(
  'outbound-lint-selftest',
  'Each case plants one network primitive or rule violation. A case that stays green,\n'
  + 'or goes red without naming it, means scripts/outbound-lint.mjs does not enforce\n'
  + 'that line of docs/specs/security-local.md -> "Network policy". A form reported\n'
  + 'with no fixture is one nothing has ever matched. The comment and test-file\n'
  + 'cases must stay green.',
);
