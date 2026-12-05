import { readFileSync } from 'node:fs';
import { CHANNEL_CLIENT_PROOF, CHANNEL_SERVER_PROOF, TOOL_HOST_ENV, TOOL_MESSAGE_METHOD } from '@dor-tools/api/protocol';
import { TOOL_CONTROL_METHODS } from '../../../dor/src/protocol';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, win32 } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PAIRING_OUTCOME_COPY,
  PAIRING_OUTCOME_LABEL,
} from '../components/RemoteControlSection';
import { RELAY_LEVEL_PREFIX } from '../components/NetworkSettings';
import { enrollmentOfferPath } from '../host/remote/enroll-offer';
import { SETUP_CODE_DEAD_MESSAGE } from '../remote/client/pocket-client';
import { PAIRING_CODE_LABEL } from '../remote/pocket-app/views';
import { SCAN_REJECTED_MESSAGE } from '../remote/pocket-app/ScanInvitation';
import { SCAN_LABEL, SETUP_BUTTON } from '../remote/setup-copy';
import { ITERM2_COMPAT_VERSION } from './terminal-protocol';
import { OPEN_PORT_TIMEOUT_MS, OPEN_PORT_TIMEOUT_PER_ID_MS, openPortRequestTimeoutMs, TERMINAL_CONTEXT_CHILD_TIMEOUT_MS } from './platform/types';
import { TOOL_SAVE_BRIDGE_TIMEOUT_MS } from './platform/tool-types';
import { BROWSER_REQUEST_TIMEOUT_MS } from 'dor-lib-common/browser-providers';
import { DEFAULT_RECOVERY_WAIT_MS } from '../host/recovery-capture';
import { RESUME_TOKEN_RE } from '../host/program-resume';

// Pins for constants defined in more than one language/runtime, where an
// import is impossible (the sidecar is plain CJS, the Tauri backend is Rust,
// the installers are sh and PowerShell) and only a "keep in sync" comment tied
// the copies together. Each test
// fs-reads the sibling definition and compares values, so drifting one copy
// fails loudly.
const here = dirname(fileURLToPath(import.meta.url));
const readRepoFile = (rel: string) => readFileSync(resolve(here, '../../..', rel), 'utf8');

function extract(source: string, file: string, re: RegExp): string {
  const m = source.match(re);
  if (!m) throw new Error(`Could not locate ${re} in ${file}`);
  return m[1];
}

const rs = 'standalone/src-tauri/src/lib.rs';
const rsSrc = readRepoFile(rs);
/** A `const NAME: u64` millisecond value in the Tauri backend, `_` digit separators allowed. */
const rustMs = (name: string) =>
  Number(extract(rsSrc, rs, new RegExp(`^const ${name}: u64 = ([\\d_]+);$`, 'm')).replace(/_/g, ''));

// docs/specs/transport.md -> "iTerm2 identity"
describe('ITERM2_COMPAT_VERSION mirrors', () => {
  it('matches the sidecar copy in standalone/sidecar/pty-core.js', () => {
    const file = 'standalone/sidecar/pty-core.js';
    const version = extract(readRepoFile(file), file, /^const ITERM2_COMPAT_VERSION = '([^']+)';$/m);
    expect(version).toBe(ITERM2_COMPAT_VERSION);
  });
});

// docs/compatible-agents.md -> "Program resume reports": a PTY core copy narrower
// than the host's would silently drop every token it issues.
describe('program resume token mirrors', () => {
  it('matches the PTY core copy in standalone/sidecar/pty-core.js', () => {
    const file = 'standalone/sidecar/pty-core.js';
    expect(extract(readRepoFile(file), file, /^const RESUME_TOKEN_RE = \/(.+)\/;$/m)).toBe(RESUME_TOKEN_RE.source);
  });
});

// docs/specs/dor-cli.md names the Tool channel's environment; the PTY core, plain
// CJS with no build against the api, sets each name and strips an inherited one.
describe('Tool channel environment mirrors', () => {
  it('names every variable the api names, in standalone/sidecar/pty-core.js', () => {
    const src = readRepoFile('standalone/sidecar/pty-core.js');
    for (const name of Object.values(TOOL_HOST_ENV)) {
      expect(src, name).toContain(`childEnv.${name} = `);
      expect(src.match(/^const FOREIGN_TERMINAL_ENV = [\s\S]*?^\]\.join/m)?.[0], name).toContain(`'${name}'`);
    }
  });
});

// docs/specs/security-local.md -> "The dor control socket": the handshake. The CLI is a bundled ESM
// binary with no shared build against the CJS server module, so the proof
// domains are duplicated — and drift is silent: the server's own test builds
// its client frames from the server's copy, so only a failed handshake at
// runtime would notice.
describe('dor control-socket proof-domain mirrors', () => {
  const client = 'dor/src/control-client.ts';
  const server = 'standalone/sidecar/dor-control-server.js';
  const clientSrc = readRepoFile(client);
  const serverSrc = readRepoFile(server);

  for (const name of ['CLIENT_PROOF_DOMAIN', 'SERVER_PROOF_DOMAIN'] as const) {
    it(`${name} matches between the dor CLI and the sidecar server`, () => {
      const re = new RegExp(`^const ${name} = '([^']+)';$`, 'm');
      expect(extract(clientSrc, client, re)).toBe(extract(serverSrc, server, re));
    });
  }

  // A Tool speaks the same handshake and method over the same socket, from
  // the api's names (dor-tools PROTOCOL.md -> The channel).
  it('matches the Tool channel the api names', () => {
    const re = (name: string) => new RegExp(`^const ${name} = '([^']+)';$`, 'm');
    expect(CHANNEL_CLIENT_PROOF).toBe(extract(serverSrc, server, re('CLIENT_PROOF_DOMAIN')));
    expect(CHANNEL_SERVER_PROOF).toBe(extract(serverSrc, server, re('SERVER_PROOF_DOMAIN')));
    expect(TOOL_CONTROL_METHODS.message).toBe(TOOL_MESSAGE_METHOD);
  });
});

// docs/specs/relay.md -> "Remote control, in the Settings dialog". The Burrow
// reads the installer's enrollment offer from the path each installer writes it
// to, and nothing links the two sides at build time — a drift is a one-click
// enrollment that silently never appears. The whole path is followed, root and
// leaf: the file name is as much of a shared constant as the directory.
describe('enrollment-offer path mirrors the installers', () => {
  const HOME = '/home/ned';

  /** The shell forms the installers' path variables use, and nothing else. */
  const expand = (expr: string, vars: Record<string, string>) =>
    expr
      .replace(/\$\{(\w+):-([^}]*)\}/g, (_, name: string, fallback: string) => vars[name] || fallback)
      .replace(/\$(\w+)/g, (whole: string, name: string) => vars[name] ?? whole);

  /** `ENROLL_OFFER_FILE` as one of the `sh` installers assembles it. */
  const shellOfferFile = (file: string, env: Record<string, string> = {}) => {
    const source = readRepoFile(file);
    const vars: Record<string, string> = { HOME, ...env };
    let resolved = '';
    // Each one is defined in terms of the one before it, so they resolve in order.
    for (const name of ['INSTALL_ROOT', 'RUN_DIR', 'ENROLL_OFFER_FILE'] as const) {
      resolved = expand(extract(source, file, new RegExp(`^${name}="([^"]+)"$`, 'm')), vars);
      vars[name] = resolved;
    }
    return resolved;
  };

  it('follows the macOS offer path', () => {
    expect(enrollmentOfferPath('darwin', {}, HOME)).toBe(
      shellOfferFile('deploy/local/install-macos.sh'),
    );
  });

  it('follows the Linux offer path, XDG_DATA_HOME set or not', () => {
    const file = 'deploy/local/install-linux.sh';
    const env = { XDG_DATA_HOME: '/data' };
    expect(enrollmentOfferPath('linux', env, HOME)).toBe(shellOfferFile(file, env));
    expect(enrollmentOfferPath('linux', {}, HOME)).toBe(shellOfferFile(file));
  });

  it('follows the Windows offer path', () => {
    const file = 'deploy/local/install-windows.ps1';
    const source = readRepoFile(file);
    const variable = extract(source, file, /^\$INSTALL_ROOT = Join-Path \$env:(\w+) '[^']+'$/m);
    const local = 'C:\\Users\\ned\\AppData\\Local';
    const root = win32.join(
      local,
      extract(source, file, /^\$INSTALL_ROOT = Join-Path \$env:\w+ '([^']+)'$/m),
    );
    const run = win32.join(root, extract(source, file, /^\$RUN_DIR = Join-Path \$INSTALL_ROOT '([^']+)'$/m));
    const offerFile = win32.join(
      run,
      extract(source, file, /^\$ENROLL_OFFER_FILE = Join-Path \$RUN_DIR '([^']+)'$/m),
    );
    expect(enrollmentOfferPath('win32', { [variable]: local }, HOME)).toBe(offerFile);
  });
});

// scripts/pairing-walkthrough/README.md -> Steps. The walkthrough drives the
// laptop and Pocket from plain Node, so it cannot import the copy it clicks; a drift
// is not a failed build but a run that stalls against a live Chrome and a real
// Relay, saying only that it never found the control.
describe('the pairing walkthrough mirrors the copy it clicks', () => {
  const file = 'scripts/pairing-walkthrough/steps.mjs';
  const source = readRepoFile(file);

  it('presses the scan button by its shipped label', () => {
    expect(extract(source, file, /^const SCAN_LABEL = '([^']+)';$/m)).toBe(SCAN_LABEL);
  });

  it('presses the setup button by its shipped label', () => {
    expect(extract(source, file, /^const SETUP_BUTTON = '([^']+)';$/m)).toBe(SETUP_BUTTON);
  });

  it('picks the self-host network level by its shipped title', () => {
    expect(extract(source, file, /^const RELAY_LEVEL_PREFIX = '([^']+)';$/m)).toBe(RELAY_LEVEL_PREFIX);
  });

  it('finds the two digits by the live region’s shipped accessible name', () => {
    const selector = extract(source, file, /^const PAIRING_CODE_REGION = '([^']+)';$/m);
    expect(selector).toBe(`[role="status"][aria-label="${PAIRING_CODE_LABEL}"]`);
  });

  it('finds the pairing report by the live region’s shipped accessible name', () => {
    const selector = extract(source, file, /^const PAIRING_OUTCOME_REGION = '([^']+)';$/m);
    expect(selector).toBe(`[role="status"][aria-label="${PAIRING_OUTCOME_LABEL}"]`);
  });

  // Not copy but a log line: the harness prints where the Burrow keeps its
  // state and the walkthrough parses it back out. Rendered with a stand-in path
  // rather than compared as text, so the two only have to agree on what the
  // line looks like — the `[innerdogfood]` prefix `log()` adds is free to
  // change, and the capture group has to survive.
  it('parses the state directory the harness actually logs', () => {
    const harness = 'standalone/scripts/dev-agent-browser.mjs';
    const template = extract(
      readRepoFile(harness),
      harness,
      /^\s*log\(`([^`]*\$\{stateDir\})`\);$/m,
    );
    const prefix = extract(
      readRepoFile(harness),
      harness,
      /^\s*console\.error\(`(.*)\$\{message\}`\);$/m,
    );
    const pattern = extract(source, file, /^const BURROW_STATE_DIR_LINE = \/(.+)\/;$/m);

    const dir = '/tmp/dormouse-123-browser-state';
    const logged = prefix + template.replace('${stateDir}', dir);
    expect(logged.match(new RegExp(pattern))?.[1]).toBe(dir);
  });

  // The same contract for the two OS-assigned origins a run has to learn, and
  // cannot learn any other way: Vite's, which the harness logs, and the Relay's,
  // which the Relay itself logs from inside its listen callback.
  it('parses the app URL the harness actually logs', () => {
    const harness = 'standalone/scripts/dev-agent-browser.mjs';
    const template = extract(
      readRepoFile(harness),
      harness,
      /^\s*log\(`([^`]*\$\{viteOrigin\})`\);$/m,
    );
    const pattern = extract(source, file, /^const APP_URL_LINE = \/(.+)\/;$/m);

    const origin = 'http://localhost:15540';
    expect(template.replace('${viteOrigin}', origin).match(new RegExp(pattern))?.[1]).toBe(origin);
  });

  it('parses the listening line the Relay actually logs', () => {
    const relay = 'relay/src/start.ts';
    const template = extract(
      readRepoFile(relay),
      relay,
      /^\s*`(relay listening on [^`]*)`,$/m,
    );
    const pattern = extract(source, file, /^const RELAY_LISTENING_LINE = \/(.+)\/;$/m);

    const origin = 'http://localhost:51310';
    const logged = template
      .replace("${bindHost ?? 'localhost'}", '127.0.0.1')
      .replace('${boundPort}', '51310')
      .replace('${origin}', origin);
    expect(logged.match(new RegExp(pattern))?.[1]).toBe(origin);
  });

  // The screens' structure says only that a ceremony ended or a code was
  // refused; the scenarios turn on *which* one, so these prefixes are the
  // harness's one match on copy. What has to hold is not the wording but that
  // each prefix still picks out exactly one of the shipped sentences — a
  // rewrite that let two of them share an opening would otherwise leave
  // `--scenario wrong-code` passing on a run that paired a phone.
  const REFUSALS = { dead: SETUP_CODE_DEAD_MESSAGE, rejected: SCAN_REJECTED_MESSAGE };
  it.each([
    ['OUTCOME_PAIRED', PAIRING_OUTCOME_COPY],
    ['OUTCOME_CODE_MISMATCH', PAIRING_OUTCOME_COPY],
    ['OUTCOME_CANCELLED', PAIRING_OUTCOME_COPY],
    // `--scenario expired-code` turns on which refusal a pasted code earns.
    ['REFUSED_EXPIRED', REFUSALS],
    ['REFUSED_NOT_A_CODE', REFUSALS],
  ] as const)('%s names exactly one shipped sentence', (name, sentences) => {
    const prefix = extract(source, file, new RegExp(`^const ${name} = '([^']+)';$`, 'm'));
    const matched = Object.values(sentences).filter((sentence) => sentence.startsWith(prefix));
    expect(matched).toHaveLength(1);
  });
});

// docs/specs/standalone.md -> "Rust ↔ sidecar bridge"
describe('OPEN_PORT_TIMEOUT_MS mirrors', () => {
  it('matches the sidecar copy in standalone/sidecar/pty-core.js', () => {
    const file = 'standalone/sidecar/pty-core.js';
    const ms = extract(readRepoFile(file), file, /^const OPEN_PORT_TIMEOUT_MS = (\d+);$/m);
    expect(Number(ms)).toBe(OPEN_PORT_TIMEOUT_MS);
  });

  it('matches the Rust copy in standalone/src-tauri/src/lib.rs', () => {
    const file = 'standalone/src-tauri/src/lib.rs';
    const ms = extract(readRepoFile(file), file, /^const OPEN_PORT_TIMEOUT_MS: u64 = (\d+);$/m);
    expect(Number(ms)).toBe(OPEN_PORT_TIMEOUT_MS);
  });
});

// docs/specs/standalone.md -> "Rust ↔ sidecar bridge"
describe('OPEN_PORT_TIMEOUT_PER_ID_MS mirrors', () => {
  it('matches the sidecar copy in standalone/sidecar/pty-core.js', () => {
    const file = 'standalone/sidecar/pty-core.js';
    const ms = extract(readRepoFile(file), file, /^const OPEN_PORT_TIMEOUT_PER_ID_MS = (\d+);$/m);
    expect(Number(ms)).toBe(OPEN_PORT_TIMEOUT_PER_ID_MS);
  });

  it('matches the Rust copy in standalone/src-tauri/src/lib.rs', () => {
    const file = 'standalone/src-tauri/src/lib.rs';
    const ms = extract(readRepoFile(file), file, /^const OPEN_PORT_TIMEOUT_PER_ID_MS: u64 = (\d+);$/m);
    expect(Number(ms)).toBe(OPEN_PORT_TIMEOUT_PER_ID_MS);
  });
});

// docs/specs/standalone.md -> "Quit flow" (Teardown ordering). The webview's
// teardown ceiling is derived from its step budgets, two of which carry the
// margin Rust adds to a sidecar round trip; Rust's per-phase watchdog is what
// actually forces the exit and has to sit above the whole derivation. Neither
// side can import the other, so the derivation is read out of `quit.ts` as
// written — every `NAME_MS` resolves to its own `const`, the one lib import to
// the lib export — and summed here, so a budget raised on one side without the
// other fails loudly instead of aborting the final save.
describe('quit teardown budget mirrors', () => {
  const ts = 'standalone/src/quit.ts';
  const tsSrc = readRepoFile(ts);

  /** A `quit.ts` millisecond constant, following its derivation term by term. */
  const valueOf = (name: string): number => {
    if (name === 'DEFAULT_RECOVERY_WAIT_MS') return DEFAULT_RECOVERY_WAIT_MS;
    const expr = extract(tsSrc, ts, new RegExp(`^(?:export )?const ${name} =\\s*([^;]+);`, 'm'));
    return expr
      .replace(/[()\s]/g, '')
      .split('+')
      .map((term) => {
        if (/^\d+$/.test(term)) return Number(term);
        if (/^[A-Z_]+_MS$/.test(term)) return valueOf(term);
        throw new Error(`${name} in ${ts} is not a sum: unexpected term ${JSON.stringify(term)}`);
      })
      .reduce((sum, term) => sum + term, 0);
  };

  it('keeps the webview ceiling under the Rust per-phase watchdog', () => {
    const ceiling = valueOf('QUIT_TEARDOWN_CEILING_MS');
    expect(ceiling).toBeGreaterThan(valueOf('STEP_BUDGET_TOTAL_MS'));
    // Leave time for quit_proceed beyond the Rust watchdog's polling granularity.
    expect(rustMs('QUIT_PHASE_TIMEOUT_MS') - ceiling).toBeGreaterThan(rustMs('QUIT_POLL_STEP_MS'));
  });

  it('counts every bounded teardown operation and both sidecar margins', () => {
    const teardown = extract(tsSrc, ts, /(async function runQuitTeardown\([^]*?\n})/);
    const calls = [...teardown.matchAll(/await adapter\.(captureAgentRecovery|requestSessionFlush|gracefulKillPtys|drainSessionSaves)\(([A-Z_]+_MS)/g)];
    expect(calls).toHaveLength(5);
    const work = calls.reduce((total, [, method, budget]) => total + valueOf(budget)
      + (['captureAgentRecovery', 'gracefulKillPtys'].includes(method) ? valueOf('SIDECAR_ROUND_TRIP_MARGIN_MS') : 0), 0);
    const windowBudget = extract(teardown, ts, /flushWindowSession\(\),\s*([A-Z_]+_MS)/);
    expect(valueOf('STEP_BUDGET_TOTAL_MS')).toBe(work + valueOf(windowBudget));
  });

  it.each(['capture_agent_recovery', 'pty_graceful_kill'])(
    'counts the round-trip margin Rust adds in %s',
    (command) => {
      const body = extract(rsSrc, rs, new RegExp(`\\n(?:async )?fn ${command}\\(([^]*?)\\n}`));
      const margin = extract(body, `${rs} (${command})`, /Duration::from_millis\(timeout \+ (\d+)\)/);
      expect(Number(margin)).toBe(valueOf('SIDECAR_ROUND_TRIP_MARGIN_MS'));
    },
  );
});

// `dor`'s surface kill and the webview size their deadlines from the shared
// terminal-context bound, which standalone's Rust backend spells as a literal.
describe('terminal-context bound mirrors', () => {
  it('matches the Rust pty_context timeout', () => {
    const body = extract(rsSrc, rs, /\nfn pty_context\(([^]*?)\n}/);
    const seconds = extract(body, `${rs} (pty_context)`, /Duration::from_secs\((\d+)\)/);
    expect(Number(seconds) * 1000).toBe(TERMINAL_CONTEXT_CHILD_TIMEOUT_MS);
  });
});

// docs/specs/transport.md -> "Port scan deadlines"
describe('port request deadline derivation mirrors', () => {
  const body = extract(rsSrc, rs, /fn open_ports_many_timeout\([^)]*\) -> Duration \{([\s\S]*?)\n\}/);
  const expression = extract(body, rs, /Duration::from_millis\(([^)]+)\)/);
  const constants = Object.fromEntries(['OPEN_PORT_TIMEOUT_MS', 'OPEN_PORT_TIMEOUT_PER_ID_MS', 'OPEN_PORT_ROUND_TRIP_MARGIN_MS']
    .map((name) => [name, rustMs(name)]));

  it.each([0, 1, 20, 100])('matches the Rust request budget for %i terminals', (count) => {
    const values: Record<string, number> = { ...constants, count };
    // Evaluate Rust's actual sum/products, rather than duplicate its formula.
    // Unknown terms fail so changing the derivation cannot silently weaken the pin.
    const rustBudget = expression.replace(/\s+as\s+u64/g, '').split('+').reduce((sum, term) =>
      sum + term.split('*').reduce((product, factor) => {
        const token = factor.trim();
        const value = /^\d+$/.test(token) ? Number(token) : values[token];
        if (value === undefined) throw new Error(`Unknown Rust port budget term: ${token}`);
        return product * value;
      }, 1), 0);
    expect(openPortRequestTimeoutMs(count)).toBe(rustBudget);
  });
});

/** A `const NAME: Duration = Duration::from_secs(N)` in the Tauri backend, in milliseconds. */
const rustDurationSecsMs = (name: string) =>
  Number(extract(rsSrc, rs, new RegExp(`^const ${name}: Duration = Duration::from_secs\\((\\d+)\\);$`, 'm'))) * 1000;

// The Tauri command must wait as long as the webview's transport, or it gives
// up before the host's own timeout answer arrives.
describe('browser request timeout mirrors', () => {
  it('matches the Rust browser_request wait in standalone/src-tauri/src/lib.rs', () => {
    expect(rustDurationSecsMs('BROWSER_REQUEST_TIMEOUT')).toBe(BROWSER_REQUEST_TIMEOUT_MS);
  });
});

describe('tool save bridge timeout mirrors', () => {
  it('matches the Rust tool_save wait: one port request plus TOOL_SAVE_EXCHANGE_AND_IPC', () => {
    expect(openPortRequestTimeoutMs(1) + rustDurationSecsMs('TOOL_SAVE_EXCHANGE_AND_IPC')).toBe(TOOL_SAVE_BRIDGE_TIMEOUT_MS);
  });
});
