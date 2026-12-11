#!/usr/bin/env node
/**
 * Executable tests for the installer decisions whose answer cannot be read off
 * the file: the searches over CLI output nobody bounds — whether the loopback
 * port is bound anywhere but 127.0.0.1 and whether an existing Serve config
 * already claims the root path — and over a service definition, whether it
 * names a credential, and whether `manage verify` probed the plaintext port on
 * the Tailscale IP at all, plus the install's reading of a possibly
 * half-written `config/relay.env`, credential ownership, and exclusive release
 * staging. Env-reader cases also execute the shipped wrapper parser. Runs
 * from the repo root via `pnpm test`. `--help` is checked the same way: its
 * output is a behavior of the extraction the script runs, not of the header it
 * is supposed to reproduce.
 *
 * Why this exists: `deploy-lint.mjs` is textual, so it can say a control is
 * still present and nothing more. These are controls where "present" was not
 * the property that failed — each read the right string and reported the wrong
 * answer. Two ways that happened, both fail-open:
 *
 *   - Scope. `grep -q "127.0.0.1:$PORT"` is an unanchored substring match, so
 *     it matched `/api` on our port while `/` belonged to someone else, and
 *     matched `127.0.0.1:31000` when the port was 3100. On a three-line Serve
 *     config that skipped the `confirm` and repointed the operator's root.
 *   - Volume. `printf … | grep -q` under `set -o pipefail` returns 141 once
 *     `grep` exits early and the writer takes SIGPIPE, and 141 reads exactly
 *     like "no match". Only reachable past the pipe buffer (64 KiB), so it is
 *     much the narrower of the two, but it fails in the same direction.
 *
 * How: the functions are extracted from each installer — the real text, not a
 * copy — and driven under the same `set -euo pipefail` those scripts run
 * under. Extraction takes the LAST definition of a name, so it keeps working
 * if a helper ever exists twice — once in the installer body and once inside
 * the `MANAGE_EOF` heredoc. Today `env_file_value`, `serve_origin_root` and
 * `atomic_symlink` are defined twice, and each pair is checked identical.
 * `owner_only`, `has_off_loopback`, `names_credential`, `serve_proxies_root`,
 * `check_tailscale_plaintext`, `cmd_rollback` and `cmd_purge` are in the
 * heredoc (the `manage` copy); `create_release_stage`, `env_missing_keys`,
 * `json_query`, `serve_state`, `restore_workspace_state`, `rollback_release`,
 * `cleanup` and the runtime resolution are in the installer body.
 *
 * Windows is not run here: `installer-windows-rollback-test.ps1` runs its
 * rollback functions on CI's Windows leg, and its Serve reader and gate — the
 * same reading over the same text — are pinned textually by `deploy-lint.mjs`.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readRepoFile, repoRoot } from './lint-kit.mjs';

/**
 * The script's own header comment, de-commented: every line after the shebang
 * down to the first that is not a comment. Derived here rather than read off
 * the installer's own `--help`, which is the thing under test.
 */
function headerComment(text) {
  const lines = [];
  for (const line of text.split('\n').slice(1)) {
    if (!line.startsWith('#')) break;
    lines.push(`${line.replace(/^# ?/, '')}\n`);
  }
  return lines.join('');
}

/**
 * One shell function, taken from `text` by name. The last definition wins: a
 * helper the installer body and the `manage` heredoc both define is tested as
 * the installed copy.
 */
function extractFunction(text, name) {
  const lines = text.split('\n');
  const open = `${name}() {`;
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) if (lines[i] === open) start = i;
  if (start < 0) throw new Error(`no definition of ${name}()`);
  for (let i = start; i < lines.length; i += 1) {
    if (lines[i] === '}') return lines.slice(start, i + 1).join('\n');
  }
  throw new Error(`unterminated ${name}()`);
}

/** One shell word holding `s` verbatim, newlines included. */
const sq = (s) => "'" + s.replaceAll("'", "'\\''") + "'";

/**
 * `head`, then ~1 MiB of `line` — well past any pipe buffer — as one shell
 * word, built inside the shell.
 */
const pad = (line, head = '') =>
  `"$(printf '%s' ${sq(head)}; awk 'BEGIN{for(i=0;i<20000;i++) print "${line}"}')"`;

/**
 * `tailscale serve status` text, in the shapes Tailscale's own printer emits
 * (`printServeStatusTrees` and `printWebStatusTree` in its
 * `cmd/tailscale/cli/serve_status.go` and `serve_legacy.go`): one header line
 * per listener — `https://<host>` for :443, `https://<host>:<port>` for any
 * other, `(tailnet only)` or `(Funnel on)` after it, `(svc:<name>)` after that
 * for a Service — then one `|-- <mount> <type> <target>` line per handler.
 * Mounts are padded to the longest and `<type>` to five columns, so `path` and
 * `text` carry two spaces before the target. A blank line ends each listener.
 */
const ORIGIN = 'https://node.tailnet.ts.net';
const listener = (header, ...handlers) => [header, ...handlers, ''].join('\n');
const SERVE_ROOT_FOREIGN = '|-- / proxy http://127.0.0.1:9999';
const SERVE_ROOT_OURS = '|-- / proxy http://127.0.0.1:3100';
const SERVE_ROOT_PATH = '|-- / path  /Users/me/site';
const SERVE_ROOT_TEXT = '|-- / text  "hello from elsewhere"';
const SERVE_OTHER_PATH = '|-- /elsewhere proxy http://127.0.0.1:8888';
const SERVE_OUR_PORT_OTHER_PATH = '|-- /api proxy http://127.0.0.1:3100';
const SERVE_ROOT_PORT_PREFIX = '|-- / proxy http://127.0.0.1:31000';
const AT_443 = `${ORIGIN} (tailnet only)`;
const AT_443_FUNNEL = `${ORIGIN} (Funnel on)`;
const AT_8443 = `${ORIGIN}:8443 (tailnet only)`;
const AT_SERVICE = 'https://web.tailnet.ts.net (tailnet only) (svc:web)';
const SERVE_STATUS = {
  ours: listener(AT_443, SERVE_ROOT_OURS),
  oursPadded: listener(AT_443, '|-- /    proxy http://127.0.0.1:3100', '|-- /api proxy http://127.0.0.1:8888'),
  oursUnderFunnel: [
    '',
    '# Funnel on:',
    `#     - ${ORIGIN}`,
    '',
    listener(AT_443_FUNNEL, SERVE_ROOT_OURS),
  ].join('\n'),
  foreignProxy: listener(AT_443, SERVE_ROOT_FOREIGN),
  foreignPath: listener(AT_443, SERVE_ROOT_PATH),
  foreignText: listener(AT_443, SERVE_ROOT_TEXT),
  foreignPathPadded: listener(AT_443, '|-- /         path  /Users/me/site', SERVE_OTHER_PATH),
  foreignWithOurPortElsewhere: listener(AT_443, SERVE_ROOT_FOREIGN, SERVE_OUR_PORT_OTHER_PATH),
  portPrefix: listener(AT_443, SERVE_ROOT_PORT_PREFIX),
  // Ours on another listener, someone else's at the origin: Tailscale sorts
  // listeners by host:port, so :443 prints first, but the reading must not
  // depend on the order.
  oursOn8443ForeignOn443: [listener(AT_443, SERVE_ROOT_FOREIGN), listener(AT_8443, SERVE_ROOT_OURS)].join('\n'),
  oursOn8443PathOn443: [listener(AT_8443, SERVE_ROOT_OURS), listener(AT_443, SERVE_ROOT_PATH)].join('\n'),
  oursOn8443Only: listener(AT_8443, SERVE_ROOT_OURS),
  oursOnServiceOnly: listener(AT_SERVICE, SERVE_ROOT_OURS),
  foreignOn8443OursOn443: [listener(AT_443, SERVE_ROOT_OURS), listener(AT_8443, SERVE_ROOT_FOREIGN)].join('\n'),
  noRootAtOrigin: listener(AT_443, SERVE_OUR_PORT_OTHER_PATH),
  noConfig: 'No serve config',
};

/**
 * `[fixture, serve_state's answer, the root handler the confirm names]`, one
 * row per fixture: `serve_proxies_root` passes exactly where the gate says
 * `loopback`.
 */
const SERVE_CASES = [
  ['ours', 'loopback'],
  ['oursPadded', 'loopback'],
  ['oursUnderFunnel', 'loopback'],
  ['foreignOn8443OursOn443', 'loopback'],
  ['foreignProxy', 'conflict', 'proxy http://127.0.0.1:9999'],
  ['foreignPath', 'conflict', 'path  /Users/me/site'],
  ['foreignText', 'conflict', 'text  "hello from elsewhere"'],
  ['foreignPathPadded', 'conflict'],
  ['foreignWithOurPortElsewhere', 'conflict'],
  ['portPrefix', 'conflict'],
  ['oursOn8443ForeignOn443', 'conflict', 'proxy http://127.0.0.1:9999'],
  ['oursOn8443PathOn443', 'conflict'],
  ['oursOn8443Only', 'none'],
  ['oursOnServiceOnly', 'none'],
  ['noRootAtOrigin', 'none'],
  ['noConfig', 'none'],
];

/**
 * `lsof` and `ss` print different shapes, and each platform's check reads its
 * own: macOS matches the whole line, Linux matches column 4.
 */
const listenerFixtures = {
  macOS: {
    loopback: 'node 501 me 22u IPv4 0x1 0t0 TCP 127.0.0.1:3100 (LISTEN)',
    offLoopback: 'node 501 me 22u IPv4 0x1 0t0 TCP *:3100 (LISTEN)',
  },
  Linux: {
    loopback: 'LISTEN 0 511 127.0.0.1:3100 0.0.0.0:*',
    offLoopback: 'LISTEN 0 511 0.0.0.0:3100 0.0.0.0:*',
  },
};

/**
 * The env files `env_missing_keys` has to tell apart. `complete` is the shape
 * the installer writes; the rest are what a run killed partway through the
 * heredoc leaves behind, plus the operator edits that must not be mistaken for
 * one.
 */
const ENV_COMPLETE = [
  '# Dormouse selfhost Relay — installer-owned runtime configuration.',
  '# Generated 2026-01-01T00:00:00Z. Preserved byte-for-byte across updates.',
  'DORMOUSE_ORIGIN=https://laptop.tail.ts.net',
  'DORMOUSE_STATE_DIR=/home/me/.local/share/dormouse-relay/state',
  'DORMOUSE_BIND_HOST=127.0.0.1',
  'PORT=3100',
  'NODE_ENV=production',
].join('\n');

function writeEnvFixtures(dir) {
  const head = ENV_COMPLETE.split('\n');
  const files = {
    complete: ENV_COMPLETE,
    // Created and never filled: `: > "$ENV_FILE"` and then the install died.
    empty: '',
    // Died inside the heredoc, at three points.
    headerOnly: head.slice(0, 2).join('\n'),
    throughOrigin: head.slice(0, 3).join('\n'),
    throughBindHost: head.slice(0, 5).join('\n'),
    // A key present with no value is as absent as a missing line.
    emptyOrigin: ENV_COMPLETE.replace(/^DORMOUSE_ORIGIN=.*$/m, 'DORMOUSE_ORIGIN='),
    // An operator's own addition is not a defect.
    extraKey: `${ENV_COMPLETE}\nDORMOUSE_LOG_LEVEL=debug`,
    duplicateBinding: `${ENV_COMPLETE}\nDORMOUSE_BIND_HOST=0.0.0.0`,
    emptyLastBinding: `${ENV_COMPLETE}\nDORMOUSE_BIND_HOST=`,
    quotedBinding: `${ENV_COMPLETE}\nDORMOUSE_BIND_HOST="127.0.0.1"`,
    unmatchedQuote: `${ENV_COMPLETE}\nDORMOUSE_BIND_HOST="127.0.0.1`,
    duplicateOrigin: `${ENV_COMPLETE}\nDORMOUSE_ORIGIN=https://another.tail.ts.net`,
    duplicatePort: `${ENV_COMPLETE}\nPORT=31000`,
    // Not identifiers: the wrapper must skip them, not die exporting them.
    invalidKeys: `${ENV_COMPLETE}\nMY-FLAG=1\nPORT =31000\n=orphan`,
  };
  const paths = {};
  for (const [name, body] of Object.entries(files)) {
    paths[name] = join(dir, `${name}.env`);
    writeFileSync(paths[name], body === '' ? '' : `${body}\n`);
  }
  return paths;
}

/**
 * Service definitions for `names_credential`. The big ones carry ~1 MiB of the
 * one allowed name after a credential, so a `grep -q` reading a pipe exits at
 * the credential while the writer still has most of its output to write.
 */
function writeDefinitionFixtures(dir) {
  const allowed = 'DORMOUSE_ENROLL_TOKEN_FILE=/home/me/run/enroll-offer.json\n'.repeat(20000);
  const files = {
    credentialAhead: `DORMOUSE_SETUP_PASSWORD=weak\n${allowed}`,
    allowedOnly: allowed,
    suffixed: 'DORMOUSE_ENROLL_TOKEN_SECRET=x\n',
    none: 'PORT=3100\n',
  };
  const paths = {};
  for (const [name, body] of Object.entries(files)) {
    paths[name] = join(dir, `${name}.definition`);
    writeFileSync(paths[name], body);
  }
  return paths;
}

/** `[label, body, expected]`, where `body` echoes exactly one word. */
function cases(platform, env, definitions) {
  const { loopback, offLoopback } = listenerFixtures[platform];
  const ownerCases = [
    ['700 fixture-owner', 'pass', 'private path owned by this account'],
    ['755 fixture-owner', 'fail', 'world-readable mode'],
    ['700 another-owner', 'fail', 'private path owned by another account'],
    ['', 'fail', 'stat failed or path missing'],
  ].map(([metadata, expected, label]) => [
    `owner_only: ${label}`,
    // macOS calls BSD stat by absolute path; point it at the stub.
    `pass() { echo pass; }; fail() { echo fail; }; id() { echo fixture-owner; }; stat() { printf '%s' '${metadata}'; }; ` +
      `eval "$(declare -f owner_only | sed 's#/usr/bin/stat #stat #')"; owner_only /unused 700 secret`,
    expected,
  ]);
  const configCases = [
    ['duplicateBinding', 'DORMOUSE_BIND_HOST', '0.0.0.0'],
    ['emptyLastBinding', 'DORMOUSE_BIND_HOST', ''],
    ['quotedBinding', 'DORMOUSE_BIND_HOST', '127.0.0.1'],
    ['unmatchedQuote', 'DORMOUSE_BIND_HOST', '"127.0.0.1'],
    ['duplicateOrigin', 'DORMOUSE_ORIGIN', 'https://another.tail.ts.net'],
    ['duplicatePort', 'PORT', '31000'],
  ].map(([fixture, key, value]) => [
    `env_file_value: ${fixture} agrees with the shipped wrapper`,
    `ENV_FILE='${env[fixture]}'; load_runtime_env; printf '[%s|%s]\\n' "$(env_file_value "$ENV_FILE" ${key})" "$${key}"`,
    `[${value}|${value}]`,
  ]);
  return [
    ...ownerCases,
    ...configCases,
    [
      'load_runtime_env: a key that is not an identifier is skipped',
      `ENV_FILE='${env.invalidKeys}'; load_runtime_env; printf '[%s|%s]\\n' "$DORMOUSE_BIND_HOST" "$PORT"`,
      '[127.0.0.1|3100]',
    ],
    [
      'env_missing_keys: a later empty assignment overrides the earlier value',
      `printf '[%s]\\n' "$(env_missing_keys '${env.emptyLastBinding}')"`,
      '[ DORMOUSE_BIND_HOST]',
    ],
    [
      'has_off_loopback: off-loopback first, 1 MiB of loopback after',
      `if has_off_loopback 3100 ${pad(loopback, `${offLoopback}\n`)}; then echo detected; else echo clean; fi`,
      'detected',
    ],
    ...[
      ['a credential ahead of 1 MiB of the allowed name', [definitions.credentialAhead], 'detected'],
      ['the allowed name alone, 1 MiB of it', [definitions.allowedOnly], 'clean'],
      ['a token name with another suffix', [definitions.none, definitions.suffixed], 'detected'],
      ['no credential name at all', [definitions.none], 'clean'],
    ].map(([label, files, expected]) => [
      `names_credential: ${label}`,
      `if names_credential ${files.map(sq).join(' ')}; then echo detected; else echo clean; fi`,
      expected,
    ]),
    // `manage verify`'s off-loopback probe. Only the first address's
    // `/api/hello` on our port answers as the stub is told; any other URL
    // answers, so probing the wrong one reads as reachable. Both platforms'
    // probe commands are stubbed: Linux calls `http_answers`, macOS `curl`.
    ...[
      ['no Tailscale IPv4 address', "printf ''", 7, 'fail'],
      ['tailscale itself failing', 'return 1', 7, 'fail'],
      ['the port unreachable there', "printf '100.64.0.1'", 7, 'pass'],
      ['the port reachable there', "printf '100.64.0.1'", 0, 'fail'],
      ['the first of two addresses, unreachable', "printf '100.64.0.1\\n100.64.0.2'", 7, 'pass'],
    ].map(([label, tsBody, status, expected]) => [
      `check_tailscale_plaintext: ${label}`,
      `pass() { echo pass; }; fail() { echo fail; }; ts() { ${tsBody}; }; ` +
        `http_answers() { [ "$1" = http://100.64.0.1:3100/api/hello ] && return ${status}; return 0; }; ` +
        'curl() { http_answers "${@: -1}"; }; check_tailscale_plaintext 3100',
      expected,
    ]),
    [
      'has_off_loopback: 1 MiB of loopback only',
      `if has_off_loopback 3100 ${pad(loopback)}; then echo detected; else echo clean; fi`,
      'clean',
    ],
    // The only pin that RUNS `serve_proxies_root`, and the only one that
    // catches a weakening which keeps the spelling: a fallback match beside the
    // scoped one leaves `deploy-lint`'s textual counts green while the negative
    // cases below go red. Its answer is `serve_state`'s `loopback`.
    ...SERVE_CASES.map(([fixture, state]) => [
      `serve_proxies_root: ${fixture}`,
      `if serve_proxies_root 3100 ${sq(ORIGIN)} ${sq(SERVE_STATUS[fixture])}; then echo pass; else echo fail; fi`,
      state === 'loopback' ? 'pass' : 'fail',
    ]),
    [
      'serve_proxies_root: no origin recorded is never a pass',
      `if serve_proxies_root 3100 '' ${sq(SERVE_STATUS.ours)}; then echo pass; else echo fail; fi`,
      'fail',
    ],
    [
      'env_missing_keys: the file the installer writes is complete',
      `printf '[%s]\\n' "$(env_missing_keys '${env.complete}')"`,
      '[]',
    ],
    [
      'env_missing_keys: created and never filled',
      `printf '[%s]\\n' "$(env_missing_keys '${env.empty}')"`,
      '[ DORMOUSE_ORIGIN DORMOUSE_STATE_DIR DORMOUSE_BIND_HOST PORT]',
    ],
    [
      'env_missing_keys: died after the comment header',
      `printf '[%s]\\n' "$(env_missing_keys '${env.headerOnly}')"`,
      '[ DORMOUSE_ORIGIN DORMOUSE_STATE_DIR DORMOUSE_BIND_HOST PORT]',
    ],
    [
      'env_missing_keys: died after the origin line',
      `printf '[%s]\\n' "$(env_missing_keys '${env.throughOrigin}')"`,
      '[ DORMOUSE_STATE_DIR DORMOUSE_BIND_HOST PORT]',
    ],
    [
      'env_missing_keys: died one line from the end',
      `printf '[%s]\\n' "$(env_missing_keys '${env.throughBindHost}')"`,
      '[ PORT]',
    ],
    [
      'env_missing_keys: a key with no value is as absent as a missing line',
      `printf '[%s]\\n' "$(env_missing_keys '${env.emptyOrigin}')"`,
      '[ DORMOUSE_ORIGIN]',
    ],
    [
      "env_missing_keys: an operator's extra key is not a defect",
      `printf '[%s]\\n' "$(env_missing_keys '${env.extraKey}')"`,
      '[]',
    ],
    // The gate the confirm hangs off, run as the installer runs it: the
    // origin's root handler read once into a variable, then judged. The
    // assignment is load-bearing in the 1 MiB cases: `serve_origin_root` stops
    // reading at the root, so a pipe into it SIGPIPEs the writer, and only an
    // assignment under `set -e` turns that 141 into a failure, as at the gate. `conflict` is the only
    // answer that asks before repointing the operator's `/`, so every foreign
    // root handler must reach it, and a root on any other listener must not
    // answer `loopback`.
    ...SERVE_CASES.map(([fixture, state]) => [
      `serve_state: ${fixture}`,
      `serve_state 3100 "$(serve_origin_root ${sq(ORIGIN)} ${sq(SERVE_STATUS[fixture])})"`,
      state,
    ]),
    [
      'serve_state: a foreign root mapping, ahead of 1 MiB',
      `root="$(serve_origin_root ${sq(ORIGIN)} ${pad(SERVE_OTHER_PATH, `${AT_443}\n${SERVE_ROOT_FOREIGN}\n`)})"; serve_state 3100 "$root"`,
      'conflict',
    ],
    [
      'serve_state: 1 MiB of serve status with no root mapping at all',
      `root="$(serve_origin_root ${sq(ORIGIN)} ${pad(SERVE_OTHER_PATH, `${AT_443}\n`)})"; serve_state 3100 "$root"`,
      'none',
    ],
    ...SERVE_CASES.filter(([, , root]) => root).map(([fixture, , root]) => [
      `serve_origin_root: names the origin's root handler for the confirm (${fixture})`,
      `printf '[%s]\\n' "$(serve_origin_root ${sq(ORIGIN)} ${sq(SERVE_STATUS[fixture])})"`,
      `[${root}]`,
    ]),
  ];
}

const PLATFORMS = [
  { platform: 'macOS', file: 'deploy/local/install-macos.sh' },
  { platform: 'Linux', file: 'deploy/local/install-linux.sh' },
];

export function run() {
  const failures = [];
  let checked = 0;

  const bash = spawnSync('bash', ['-c', 'exit 0']);
  if (bash.error) {
    console.log('installer-verify-test: skipped (no bash on PATH)');
    return { failures, checked };
  }

  const fixtureDir = mkdtempSync(join(tmpdir(), 'dormouse-installer-verify-'));
  const env = writeEnvFixtures(fixtureDir);
  const definitions = writeDefinitionFixtures(fixtureDir);
  const protectedDir = join(fixtureDir, 'protected');
  const publicDir = join(fixtureDir, 'public');
  mkdirSync(protectedDir, { mode: 0o700 });
  mkdirSync(publicDir);
  chmodSync(publicDir, 0o755);
  try {
    for (const { platform, file } of PLATFORMS) {
      const text = readRepoFile(file);
      let helpers;
      try {
        helpers = [
          'create_release_stage',
          'env_file_value',
          'owner_only',
          'has_off_loopback',
          'names_credential',
          'env_missing_keys',
          'serve_origin_root',
          'serve_state',
          'serve_proxies_root',
          'check_tailscale_plaintext',
          'cmd_purge',
          'json_query',
          'atomic_symlink',
          'cmd_rollback',
          'rollback_release',
          'restore_workspace_state',
          'cleanup',
        ]
          .map((name) => extractFunction(text, name))
          .join('\n\n');
        // The runtime resolution, up to the `die` a failed `pnpm exec` takes.
        // macOS names BSD mktemp by path; point it at a stub any mktemp serves.
        const execpath = text.match(/\nEXECPATH_FILE="\$\(.*\n.*\n.*\|\| die .*\n/);
        if (!execpath) throw new Error('missing the EXECPATH_FILE runtime resolution');
        helpers += `\nresolve_runtime() {\n${execpath[0].replace('/usr/bin/mktemp -t ', 'bsd_mktemp ')}}\n`;
        const parser = text.match(/while IFS= read -r line[^]*?done < "\$ENV_FILE"/);
        if (!parser) throw new Error('missing wrapper env parser');
        helpers += `\nload_runtime_env() {\n${parser[0]}\n}\n`;
        for (const name of ['env_file_value', 'serve_origin_root', 'atomic_symlink']) {
          const copies = [...text.matchAll(new RegExp(`\\n${name}\\(\\) \\{[^]*?\\n\\}`, 'g'))];
          if (copies.length !== 2 || copies[0][0] !== copies[1][0]) {
            throw new Error(`installer and manage copies of ${name}() differ`);
          }
        }
      } catch (err) {
        failures.push(`${platform}: ${err.message} in ${file}`);
        continue;
      }
      // `--help` reprints this script's own header comment. A control that names
      // the header's LAST LINE goes stale the moment the header grows, silently
      // and only in the part that grew: the Linux range still ended where the
      // header did before `DORMOUSE_INSTALL_ORIGIN` was documented, so `--help`
      // never mentioned the one variable only that installer has. Compared
      // against the header read out of the file, so either side drifting reddens.
      checked += 1;
      const help = spawnSync('bash', [join(repoRoot, file), '--help'], {
        encoding: 'utf8',
        // Emptied rather than inherited: the installer rejects these two before
        // it reaches the argument loop unless test mode is on, so a developer
        // who exported them would see this check fail for the wrong reason.
        env: { ...process.env, DORMOUSE_INSTALL_ROOT: '', DORMOUSE_INSTALL_ORIGIN: '' },
      });
      const printedHelp = help.stdout ?? '';
      const header = headerComment(text);
      if (help.status !== 0 || printedHelp !== header) {
        const missing = header
          .split('\n')
          .filter((line) => line.trim() && !printedHelp.includes(line))
          .slice(0, 3);
        failures.push(
          `${platform.padEnd(6)} --help does not reprint the whole header comment of ${file}` +
            (help.status === 0 ? '' : ` (bash exited ${help.status}: ${(help.stderr ?? '').trim()})`) +
            (missing.length ? `\n    first missing line(s): ${missing.join(' / ')}` : ''),
        );
      }

      const allCases = cases(platform, env, definitions);
      const stagePath = join(fixtureDir, `stage-${platform}`);
      const quotedStage = sq(stagePath);
      allCases.push([
        'create_release_stage: collision preserves an existing release',
        `create_release_stage ${quotedStage}; printf keep > ${quotedStage}/marker; if create_release_stage ${quotedStage} 2>/dev/null; then echo overwritten; else cat ${quotedStage}/marker; fi`,
        'keep',
      ]);
      // GNU `mktemp -t` refuses a template without XXX, so macOS names BSD's.
      if (platform === 'macOS') {
        checked += 1;
        const bare = text.split('\n').filter((line) => /(?<![\w/])mktemp (?:-d )?-t /.test(line));
        if (bare.length) failures.push(`macOS  mktemp -t by bare name:\n    ${bare.join('\n    ')}`);
      }
      // `purge` deletes state only once `uninstall` has removed bin/run-relay:
      // a Relay still registered keeps its setup password and recreates state/.
      const purgeRoot = sq(join(fixtureDir, `purge-${platform}`));
      const purge = (installed) =>
        `ROOT=${purgeRoot}/${installed ? 'installed' : 'uninstalled'}; STATE_DIR="$ROOT/state"; ` +
        'LOG_DIR="$ROOT/logs"; LOG_ROOT="$LOG_DIR"; C_RED=""; C_OFF=""; ' +
        'mkdir -p "$ROOT/bin" "$STATE_DIR" "$ROOT/config" "$ROOT/run"; ' +
        (installed ? ': > "$ROOT/bin/run-relay"; ' : '') +
        "if cmd_purge <<< 'DELETE DORMOUSE STATE' > /dev/null 2>&1; then r=purged; else r=refused; fi; " +
        'if [ -d "$STATE_DIR" ]; then echo "$r kept"; else echo "$r deleted"; fi';
      // `rollback` swaps with the target release's own runtime and reports a
      // failed restart. The service manager and the health wait are stubbed;
      // the swap runs the real `atomic_symlink` under the node running this.
      const rollbackRoot = sq(join(fixtureDir, `rollback-${platform}`));
      const rollback = (name, { targetRuntime, restart }) =>
        `ROOT=${rollbackRoot}/${name}; C_RED=""; C_GRN=""; C_OFF=""; LABEL=label; UNIT=unit; ` +
        `launchctl() { return ${restart}; }; systemctl() { return ${restart}; }; wait_for_health() { return 0; }; ` +
        'mkdir -p "$ROOT/releases/old/runtime" "$ROOT/releases/new/runtime"; ' +
        `ln -s ${sq(process.execPath)} "$ROOT/releases/new/runtime/node"; ` +
        (targetRuntime ? `ln -s ${sq(process.execPath)} "$ROOT/releases/old/runtime/node"; ` : '') +
        'ln -s "$ROOT/releases/new" "$ROOT/current"; ln -s "$ROOT/releases/old" "$ROOT/previous"; ' +
        'if cmd_rollback > /dev/null 2>&1; then r=ok; else r=refused; fi; ' +
        'echo "$r $(basename "$(readlink "$ROOT/current")")"';
      allCases.push(
        ['cmd_rollback: swaps to a target with its own runtime', rollback('healthy', { targetRuntime: true, restart: 0 }), 'ok old'],
        ['cmd_rollback: refuses a target with no runtime, links untouched', rollback('noRuntime', { targetRuntime: false, restart: 0 }), 'refused new'],
        ['cmd_rollback: a failed restart is a failure', rollback('restartFails', { targetRuntime: true, restart: 1 }), 'refused old'],
      );
      // The install's own restore after a failed update: a restart the service
      // manager refuses is reported at once, not waited out and then read as
      // health. The restored release answers in every case, so only the restart
      // decides. `loaded` is macOS's `launchctl print`: an unloaded agent is
      // bootstrapped by the wait instead, which no kickstart failure may cut short.
      const restoreRoot = sq(join(fixtureDir, `restore-${platform}`));
      const restore = (name, { loaded = 0, restart }) =>
        `ROOT=${restoreRoot}/${name}; STAGE="$ROOT/releases/new"; OLD_RELEASE="$ROOT/releases/old"; ` +
        'CURRENT_LINK="$ROOT/current"; PREVIOUS_LINK="$ROOT/previous"; ' +
        'TEST_MODE=0; LABEL=label; UNIT=unit; LOOPBACK_PORT=3100; PLIST=plist; LOG_DIR=logs; ' +
        'mkdir -p "$OLD_RELEASE" "$STAGE/runtime"; ' +
        `ln -s ${sq(process.execPath)} "$STAGE/runtime/node"; ` +
        'ln -s "$STAGE" "$CURRENT_LINK"; ln -s "$OLD_RELEASE" "$PREVIOUS_LINK"; ' +
        'warn() { :; }; sleep() { :; }; curl() { return 0; }; listening_release() { echo old; }; ' +
        'service_healthy() { [ "$1" = old ]; }; systemctl() { return ' + restart + '; }; ' +
        `launchctl() { case "$1" in print) return ${loaded} ;; kickstart) return ${restart} ;; *) return 0 ;; esac; }; ` +
        'if rollback_release > /dev/null 2>&1; then r=healthy; else r=failed; fi; ' +
        'echo "$r $(basename "$(readlink "$CURRENT_LINK")")"';
      allCases.push(
        ['rollback_release: a restored release that restarts is healthy', restore('restarts', { restart: 0 }), 'healthy old'],
        ['rollback_release: a failed restart is reported, not waited out', restore('restartFails', { restart: 1 }), 'failed old'],
      );
      // A `pnpm exec` that fails takes the `die` before the runtime-path file is
      // read, so only the EXIT trap can remove it. `seen` lists what existed
      // when pnpm ran, proving the file was made; the second field is what the
      // trap left behind.
      const leakDir = join(fixtureDir, `execpath-${platform}`);
      allCases.push([
        'cleanup: a failed pnpm exec leaves no runtime-path file',
        `TMPDIR=${sq(join(leakDir, 'tmp'))}; SEEN=${sq(join(leakDir, 'seen'))}; mkdir -p "$TMPDIR"; ` +
          'TS_STATUS_JSON=""; TS_PREFS_JSON=""; WS_STATE_BACKUP=""; EXECPATH_FILE=""; PROBE_STATE=""; PROBE_LOG=""; ' +
          'mktemp_file() { mktemp "$TMPDIR/dormouse-$1.XXXXXX"; }; bsd_mktemp() { mktemp "$TMPDIR/$1.XXXXXX"; }; ' +
          '( trap cleanup EXIT; pnpm() { ls "$TMPDIR" > "$SEEN"; return 1; }; die() { exit 1; }; resolve_runtime ) || true; ' +
          'seen="$(cat "$SEEN")"; echo "[${seen%%.*}|$(ls -A "$TMPDIR")]"',
        '[dormouse-execpath|]',
      ]);
      if (platform === 'macOS') {
        allCases.push([
          'rollback_release: an unloaded agent is bootstrapped, not failed on kickstart',
          restore('unloaded', { loaded: 1, restart: 1 }),
          'healthy old',
        ]);
      }
      // Both runners must spell a JSON boolean the way callers compare it.
      const tsStatus = join(fixtureDir, 'ts-status.json');
      writeFileSync(tsStatus, '{"CurrentTailnet":{"MagicDNSEnabled":true}}');
      // The python3 runner is the one each installer falls back to: macOS
      // names /usr/bin/python3, Linux takes it from PATH. Skipped where absent.
      const python = platform === 'macOS' ? '/usr/bin/python3' : 'python3';
      const hasPython = spawnSync(python, ['-c', '']).status === 0;
      for (const runner of hasPython ? ['node', 'python3'] : ['node']) {
        allCases.push([
          `json_query: the ${runner} runner prints a boolean as true`,
          `JSON_RUNNER=${runner}; json_query ${sq(tsStatus)} CurrentTailnet.MagicDNSEnabled`,
          'true',
        ]);
      }
      allCases.push(
        ['cmd_purge: refuses while the Relay is still installed', purge(true), 'refused kept'],
        ['cmd_purge: deletes state once uninstalled', purge(false), 'purged deleted'],
      );
      if ((platform === 'macOS' && process.platform === 'darwin') ||
          (platform === 'Linux' && process.platform === 'linux')) {
        for (const [path, expected] of [[protectedDir, 'pass'], [publicDir, 'fail']]) {
          const quoted = sq(path);
          allCases.push([
            `owner_only: native stat on ${expected === 'pass' ? '0700' : '0755'} directory`,
            `pass() { echo pass; }; fail() { echo fail; }; owner_only ${quoted} 700 secret`,
            expected,
          ]);
        }
      }
      // A GNU coreutils `stat` first on PATH, as Homebrew documents for its
      // gnubin, must not change the macOS answer.
      if (platform === 'macOS' && process.platform === 'darwin') {
        const gnubin = join(fixtureDir, 'gnubin');
        mkdirSync(gnubin);
        writeFileSync(join(gnubin, 'stat'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
        allCases.push([
          'owner_only: a foreign stat first on PATH',
          `PATH=${sq(gnubin)}:"$PATH"; pass() { echo pass; }; fail() { echo fail; }; owner_only ${sq(protectedDir)} 700 secret`,
          'pass',
        ]);
      }
      for (const [label, body, expected] of allCases) {
        checked += 1;
        // The same options `manage` sets. `pipefail` is not incidental here: it
        // is the setting that turns an early `grep -q` into a wrong answer.
        const script = `set -euo pipefail\n${helpers}\n${body}\n`;
        const res = spawnSync('bash', ['-c', script], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
        const got = (res.stdout ?? '').trim();
        if (res.status !== 0 || got !== expected) {
          failures.push(
            `${platform.padEnd(6)} ${label}\n    expected ${expected}, got ${got || '(nothing)'}` +
              (res.status === 0 ? '' : ` (bash exited ${res.status}: ${(res.stderr ?? '').trim()})`),
          );
        }
      }
    }
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }

  return { failures, checked };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { failures, checked } = run();
  if (failures.length > 0) {
    console.error('installer-verify-test: an installer decision came out wrong\n');
    for (const f of failures) console.error(`  ${f}\n`);
    console.error(
      'The listener verdict must be taken over captured text, never a pipe into\n' +
        '`grep -q`: under `set -o pipefail` the early exit SIGPIPEs the writer and 141\n' +
        'reads as "no match" (docs/specs/security-remote.md -> "Network posture (self-hosted)").\n' +
        '`env_missing_keys` must name every installer-owned key a half-written\n' +
        'config/relay.env lacks, so the install says `rm` rather than "fix it"\n' +
        '(docs/specs/security-remote.md -> "Credentials at rest").\n' +
        '`--help` must print the whole header comment, derived from the file rather\n' +
        'than a hardcoded last line, so documenting a new option cannot silently\n' +
        'leave it out of the help text.',
    );
    process.exit(1);
  }
  console.log(`installer-verify-test: OK (${checked} checks)`);
}
