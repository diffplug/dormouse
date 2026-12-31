const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  create,
  detectAvailableShells,
  parseCwdsFromLsof,
  getCwdsForPids,
  resolveSpawnConfig,
  withPrependedPath,
  canonicalizeWindowsCwd,
  buildDescendantSet,
  parseProcStatPpid,
  parsePsPairs,
  parseHexIpv4,
  parseHexIpv6,
  parseProcNetTcp,
  parseLsofListening,
  withConnectAddresses,
  parseNetTcpConnections,
  parseNetstatListening,
  parseMsysPs,
  parseWindowsPortScan,
  WINDOWS_PORT_SCAN_SCRIPT,
  getListeningPortsForPids,
  shellHasWork,
  findAgentProcess,
  readProcessTable,
  getOpenPortsForPids,
  openPortScanTimeoutMs,
  OPEN_PORT_TIMEOUT_MS,
  OPEN_PORT_TIMEOUT_PER_ID_MS,
  pacedTextRuns,
  WSL_CLI_ENV,
} = require('./pty-core');

// The `-Command` text that loads the PowerShell integration script, given the
// path as it appears inside the single-quoted literal.
const pwshLoad = (quoted) => `try { . ([scriptblock]::Create([IO.File]::ReadAllText('${quoted}'))) } catch {}`;

test('resolveSpawnConfig uses POSIX shell and home defaults', () => {
  const config = resolveSpawnConfig(undefined, {
    platform: 'linux',
    env: {},
    osModule: {
      homedir: () => '/home/tester',
      tmpdir: () => '/tmp/fallback',
    },
  });

  assert.equal(config.shell, '/bin/sh');
  assert.equal(config.cwd, '/home/tester');
  assert.equal(config.cwdWarning, null);
  assert.equal(config.cols, 80);
  assert.equal(config.rows, 30);
  assert.equal(config.env.TERM_PROGRAM, 'iTerm.app');
  assert.equal(config.env.TERM_PROGRAM_VERSION, '3.6.6');
  assert.equal(config.env.LC_TERMINAL, 'iTerm2');
  assert.equal(config.env.LC_TERMINAL_VERSION, '3.6.6');
  assert.equal(config.env.COLORTERM, 'truecolor');
  assert.deepEqual(config.shellArgs, ['-l']);
});

test('resolveSpawnConfig gives a localeless macOS pane the system locale in UTF-8', () => {
  const locales = new Set(['/usr/share/locale/zh_CN.UTF-8', '/usr/share/locale/en_US.UTF-8']);
  const fsModule = {
    statSync(p) {
      if (!locales.has(p)) throw new Error('ENOENT');
      return { isDirectory: () => true };
    },
  };
  const lang = (env, appleLocale, platform = 'darwin') => resolveSpawnConfig(undefined, {
    platform,
    env: { SHELL: '/bin/bash', ...env },
    appleLocale,
    fsModule,
    osModule: { homedir: () => '/Users/tester', tmpdir: () => '/tmp' },
  }).env.LANG;

  assert.equal(lang({}, 'zh-Hans_CN'), 'zh_CN.UTF-8');
  assert.equal(lang({}, 'en_US@rg=gbzzzz'), 'en_US.UTF-8');
  // A language and region the system has no locale for, or no answer yet.
  assert.equal(lang({}, 'en_DE'), 'en_US.UTF-8');
  assert.equal(lang({}, null), 'en_US.UTF-8');
  // A locale the user set is theirs.
  assert.equal(lang({ LANG: 'de_DE.UTF-8' }, 'zh-Hans_CN'), 'de_DE.UTF-8');
  assert.equal(lang({ LC_ALL: 'C' }, 'zh-Hans_CN'), undefined);
  assert.equal(lang({ LC_CTYPE: 'UTF-8' }, 'zh-Hans_CN'), undefined);
  assert.equal(lang({}, 'zh-Hans_CN', 'linux'), undefined);
});

test('resolveSpawnConfig prepends dor CLI bin and injects surface id', () => {
  const config = resolveSpawnConfig(
    { surfaceId: 'pane-1' },
    {
      platform: 'linux',
      env: {
        PATH: '/usr/bin',
        DORMOUSE_CLI_BIN: '/Applications/Dormouse/dor-cli/bin',
      },
      osModule: {
        homedir: () => '/home/tester',
        tmpdir: () => '/tmp/fallback',
      },
    },
  );

  assert.equal(config.env.PATH, '/Applications/Dormouse/dor-cli/bin:/usr/bin');
  assert.equal(config.env.DORMOUSE_CLI_BIN, undefined);
  assert.equal(config.env.DORMOUSE_SURFACE_ID, 'pane-1');
});

test('resolveSpawnConfig passes only the host-issued OSC7577_TOKEN', () => {
  const runtime = (env, platform = 'linux') => ({
    platform,
    env: { PATH: '/usr/bin', ...env },
    osModule: { homedir: () => '/home/tester', tmpdir: () => '/tmp/fallback' },
  });
  const token = 'abcdefghijklmnopqrstuvwxyz012345';
  // A launching terminal's token signs for that terminal, never this pane.
  assert.equal(resolveSpawnConfig({ surfaceId: 'pane-1' }, runtime({ OSC7577_TOKEN: token })).env.OSC7577_TOKEN, undefined);
  assert.equal(resolveSpawnConfig({ surfaceId: 'pane-1' }, runtime({ osc7577_token: token }, 'win32')).env.osc7577_token, undefined);
  assert.equal(resolveSpawnConfig({ surfaceId: 'pane-1', resumeToken: token }, runtime({})).env.OSC7577_TOKEN, token);
  assert.equal(resolveSpawnConfig({ surfaceId: 'pane-1', resumeToken: 'short' }, runtime({})).env.OSC7577_TOKEN, undefined);
  // Only the option: a token in the spawn's `env` is dropped like an inherited one.
  assert.equal(resolveSpawnConfig({ surfaceId: 'pane-1', env: { OSC7577_TOKEN: token } }, runtime({})).env.OSC7577_TOKEN, undefined);
});

test('resolveSpawnConfig passes no Tool key into a pane', () => {
  const runtime = (env, platform = 'linux') => ({
    platform,
    env: { PATH: '/usr/bin', ...env },
    osModule: { homedir: () => '/home/tester', tmpdir: () => '/tmp/fallback' },
  });
  // A launching Tool run's key would let a Tool in the pane sign for that run.
  assert.equal(resolveSpawnConfig({ surfaceId: 'pane-1' }, runtime({ DOR_TOOL_KEY: 'k' })).env.DOR_TOOL_KEY, undefined);
  assert.equal(resolveSpawnConfig({ surfaceId: 'pane-1' }, runtime({ dor_tool_key: 'k' }, 'win32')).env.dor_tool_key, undefined);
  assert.equal(resolveSpawnConfig({ surfaceId: 'pane-1', env: { DOR_TOOL_KEY: 'k' } }, runtime({})).env.DOR_TOOL_KEY, undefined);
});

test('resolveSpawnConfig keeps the sidecar storage roots out of the pane', () => {
  const config = resolveSpawnConfig(
    { surfaceId: 'pane-1' },
    {
      platform: 'linux',
      env: {
        PATH: '/usr/bin',
        DORMOUSE_STATE_DIR: '/Users/me/Library/Application Support/sh.dormouse.standalone',
        DORMOUSE_RECOVERY_DIR: '/Users/me/Library/Application Support/sh.dormouse.standalone',
      },
      osModule: {
        homedir: () => '/home/tester',
        tmpdir: () => '/tmp/fallback',
      },
    },
  );

  assert.equal(config.env.DORMOUSE_STATE_DIR, undefined);
  assert.equal(config.env.DORMOUSE_RECOVERY_DIR, undefined);
});

test('resolveSpawnConfig applies per-spawn dor CLI env overrides', () => {
  const config = resolveSpawnConfig(
    {
      surfaceId: 'pane-1',
      env: {
        DORMOUSE_CLI_BIN: '/extension/dor-cli/bin',
        DORMOUSE_CLI_JS: '/extension/dor-cli/dist/dor.js',
        DORMOUSE_CONTROL_SOCKET: '/tmp/dor.sock',
        DORMOUSE_CONTROL_TOKEN: 'token',
        DORMOUSE_NODE: '/usr/bin/node',
      },
    },
    {
      platform: 'linux',
      env: {
        PATH: '/usr/bin',
      },
      osModule: {
        homedir: () => '/home/tester',
        tmpdir: () => '/tmp/fallback',
      },
    },
  );

  assert.equal(config.env.PATH, '/extension/dor-cli/bin:/usr/bin');
  assert.equal(config.env.DORMOUSE_CLI_BIN, undefined);
  assert.equal(config.env.DORMOUSE_CLI_JS, '/extension/dor-cli/dist/dor.js');
  assert.equal(config.env.DORMOUSE_CONTROL_SOCKET, '/tmp/dor.sock');
  assert.equal(config.env.DORMOUSE_CONTROL_TOKEN, 'token');
  assert.equal(config.env.DORMOUSE_NODE, '/usr/bin/node');
  assert.equal(config.env.DORMOUSE_SURFACE_ID, 'pane-1');
});

test('Windows panes carry dor context through WSL and back without translating pipe or runtime paths', () => {
  for (const shell of ['wsl.exe', 'powershell.exe', 'cmd.exe', 'bash.exe'].map(name => `C:\\Windows\\System32\\${name}`)) {
    const env = {
      Path: 'C:\\Windows\\System32',
      WSLENV: 'USER_FILES/lp:USER_FLAG/u:DORMOUSE_NODE/p:DORMOUSE_CONTROL_SOCKET/p:pwd/u',
      DORMOUSE_NODE: 'C:\\Program Files\\Dormouse\\node.exe',
      DORMOUSE_CLI_JS: 'C:\\Program Files\\Dormouse\\dor-cli\\dist\\dor.js',
      DORMOUSE_CONTROL_SOCKET: '\\\\.\\pipe\\test-dor',
      DORMOUSE_CONTROL_TOKEN: 'test-token',
      DORMOUSE_HOST: 'standalone',
    };
    const config = resolveSpawnConfig({ shell, surfaceId: 'surface:42' }, {
      platform: 'win32', env,
      osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
      fsModule: { statSync() { throw new Error('ENOENT'); } },
    });
    const entries = config.env.WSLENV.split(':');
    assert.deepEqual(entries, ['USER_FILES/lp', 'USER_FLAG/u',
      'DORMOUSE_NODE', 'DORMOUSE_CLI_JS', 'DORMOUSE_SURFACE_ID', 'DORMOUSE_HOST', 'DORMOUSE_CONTROL_SOCKET', 'DORMOUSE_CONTROL_TOKEN',
      // The terminal identity every pane carries, which the distro's programs read too.
      'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'LC_TERMINAL', 'LC_TERMINAL_VERSION', 'COLORTERM', 'DOR_TOOL_KEY']);
    for (const key of ['DORMOUSE_NODE', 'DORMOUSE_CLI_JS', 'DORMOUSE_CONTROL_SOCKET', 'DORMOUSE_CONTROL_TOKEN']) {
      assert.equal(config.env[key], env[key]);
    }
    assert.equal(config.env.DORMOUSE_SURFACE_ID, 'surface:42');
    assert.equal(env.WSLENV, 'USER_FILES/lp:USER_FLAG/u:DORMOUSE_NODE/p:DORMOUSE_CONTROL_SOCKET/p:pwd/u');
    const again = resolveSpawnConfig({ shell, surfaceId: 'surface:42' }, { platform: 'win32', env: config.env });
    assert.equal(again.env.WSLENV, config.env.WSLENV);
  }
});

test('WSLENV merges an inherited entry of any casing and leaves the launcher entries to dor/bin/dor', () => {
  const config = resolveSpawnConfig({}, {
    platform: 'win32',
    env: { WslEnv: 'USER_FLAG/u:PWD/pw:ELECTRON_RUN_AS_NODE/w:TERM_PROGRAM/u:DOR_TOOL_KEY/u' },
  });
  assert.equal(config.env.WslEnv, undefined);
  assert.deepEqual(config.env.WSLENV.split(':'), ['USER_FLAG/u', 'DORMOUSE_SURFACE_ID', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'LC_TERMINAL', 'LC_TERMINAL_VERSION', 'COLORTERM', 'DOR_TOOL_KEY']);
});

test('WSLENV lists no name the pane lacks, which WSL would set empty in the distro, but the run key', () => {
  const spawn = (options, env) => resolveSpawnConfig(options, { platform: 'win32', env }).env;
  const plain = spawn({ shell: 'C:\\Windows\\System32\\wsl.exe', surfaceId: 'surface:1' }, {});
  // A launch line sets the key in the distro; a Windows `dor` Tool reads it back.
  assert.equal(plain.WSLENV.split(':').at(-1), 'DOR_TOOL_KEY');
  for (const name of plain.WSLENV.split(':').slice(0, -1)) assert.ok(Object.hasOwn(plain, name), `${name} is listed but unset`);
  // A CLI variable this pane has no value for does not cross.
  assert.ok(!plain.WSLENV.split(':').includes('DORMOUSE_HOST_WORKSPACE'));
  const hosted = spawn({ surfaceId: 'surface:2' }, { DORMOUSE_HOST_WORKSPACE: 'w' });
  assert.ok(hosted.WSLENV.split(':').includes('DORMOUSE_HOST_WORKSPACE'));
});

test('WSLENV forwards every DORMOUSE_* variable the dor CLI reads', () => {
  const fs = require('node:fs');
  const root = path.join(__dirname, '..', '..');
  const forwarded = new Set(WSL_CLI_ENV);
  // Set by dor and the builtin Tools for their own PowerShell child, never read from the pane.
  const notFromPane = new Set(['DORMOUSE_HELD_FILES', 'DORMOUSE_SAVE_SIBLING', 'DORMOUSE_SAVE_TARGET', 'DORMOUSE_SAVE_BACKUP']);
  // dor and the packages it bundles or loads at runtime.
  for (const dir of ['dor/src', 'dor-lib-common/src', 'dor-tools/api/src', 'dor-tools/scaffold/src', 'dor-tools/suite/src']) {
    for (const file of fs.readdirSync(path.join(root, dir), { recursive: true })) {
      if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) continue;
      const source = fs.readFileSync(path.join(root, dir, file), 'utf8');
      for (const [name] of source.matchAll(/DORMOUSE_[A-Z0-9_]+/g)) {
        if (notFromPane.has(name)) continue;
        assert.ok(forwarded.has(name), `${dir}/${file} reads ${name}; add it to WSL_CLI_ENV so dor sees it from WSL`);
      }
    }
  }
});

test('WSL forwarding does not synthesize credentials or change native POSIX environments', () => {
  for (const platform of ['win32', 'linux', 'darwin']) {
    const config = resolveSpawnConfig({}, { platform, env: { WSLENV: 'USER_FLAG/u' } });
    assert.equal(config.env.DORMOUSE_CONTROL_SOCKET, undefined);
    assert.equal(config.env.DORMOUSE_CONTROL_TOKEN, undefined);
    if (platform !== 'win32') assert.equal(config.env.WSLENV, 'USER_FLAG/u');
  }
});

test('resolveSpawnConfig drops inherited Git Bash ORIGINAL_PATH on win32', () => {
  // ORIGINAL_PATH leaks in when the host was launched from Git Bash; if left in
  // place, /etc/profile rebuilds PATH from it and drops the dor-cli prepend.
  const config = resolveSpawnConfig(
    { surfaceId: 'pane-1' },
    {
      platform: 'win32',
      env: {
        Path: 'C:\\Windows\\System32',
        ORIGINAL_PATH: '/mingw64/bin:/usr/bin:/c/Windows/System32',
        DORMOUSE_CLI_BIN: 'C:\\Dormouse\\dor-cli\\bin',
      },
      osModule: {
        homedir: () => 'C:\\Users\\tester',
        tmpdir: () => 'C:\\Temp',
      },
    },
  );

  assert.equal(config.env.Path, 'C:\\Dormouse\\dor-cli\\bin;C:\\Windows\\System32');
  assert.equal(config.env.ORIGINAL_PATH, undefined);
});

test('resolveSpawnConfig keeps ORIGINAL_PATH on non-win32', () => {
  const config = resolveSpawnConfig(
    { surfaceId: 'pane-1' },
    {
      platform: 'linux',
      env: {
        PATH: '/usr/bin',
        ORIGINAL_PATH: '/whatever',
        DORMOUSE_CLI_BIN: '/opt/dor-cli/bin',
      },
      osModule: {
        homedir: () => '/home/tester',
        tmpdir: () => '/tmp/fallback',
      },
    },
  );

  assert.equal(config.env.ORIGINAL_PATH, '/whatever');
});

// Inherited from whatever terminal launched the host. Each changes what tools
// emit into the pane: vte.sh's per-command OSC 777, cargo's OSC 9;4, a tmux or
// screen passthrough meant for a multiplexer that is not there.
const FOREIGN_TERMINAL_IDENTITY = {
  VTE_VERSION: '7803',
  WT_SESSION: '8e3f0c1e-0000-0000-0000-000000000000',
  WT_PROFILE_ID: '{61c54bbd-c2c6-5271-96e7-009a87ff44bf}',
  TERM_FEATURES: 'T3LrMSc7UUw9Ts3BFGsSyHNoSxFP',
  TERM_SESSION_ID: 'w0t0p0:1234',
  ITERM_SESSION_ID: 'w0t0p0:1234',
  ITERM_PROFILE: 'Default',
  ConEmuANSI: 'ON',
  ConEmuPID: '4242',
  KONSOLE_VERSION: '240802',
  KONSOLE_DBUS_SERVICE: ':1.42',
  KONSOLE_DBUS_SESSION: '/Sessions/1',
  KONSOLE_DBUS_WINDOW: '/Windows/1',
  PTYXIS_VERSION: '47.0',
  KITTY_WINDOW_ID: '1',
  KITTY_PID: '4242',
  KITTY_PUBLIC_KEY: '1:abc',
  KITTY_INSTALLATION_DIR: '/Applications/kitty.app/Contents/Resources/kitty',
  GHOSTTY_RESOURCES_DIR: '/Applications/Ghostty.app/Contents/Resources/ghostty',
  GHOSTTY_BIN_DIR: '/Applications/Ghostty.app/Contents/MacOS',
  GHOSTTY_SHELL_FEATURES: 'cursor,title',
  WEZTERM_PANE: '0',
  WEZTERM_UNIX_SOCKET: '/tmp/wezterm.sock',
  ALACRITTY_WINDOW_ID: '1',
  ALACRITTY_SOCKET: '/tmp/alacritty.sock',
  ALACRITTY_LOG: '/tmp/alacritty.log',
  TERMINAL_EMULATOR: 'JetBrains-JediTerm',
  TERMINATOR_UUID: 'urn:uuid:1',
  TILIX_ID: '1',
  TMUX: '/private/tmp/tmux-501/default,4242,0',
  TMUX_PANE: '%3',
  STY: '4242.pts-0.host',
  COLORFGBG: '15;0',
  CURSOR_TRACE_ID: 'abc123',
  // A Claude Code session the host was launched from (Claude Code 2.1.302).
  CLAUDECODE: '1',
  CLAUDE_PID: '4242',
  CLAUDE_CODE_ENTRYPOINT: 'cli',
  CLAUDE_CODE_EXECPATH: '/opt/claude/bin/claude',
  CLAUDE_CODE_SESSION_ID: '00000000-0000-0000-0000-000000000000',
  CLAUDE_CODE_CHILD_SESSION: '1',
  CLAUDE_CODE_SESSION_ATTENDED: '1',
  CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/claude-messaging.sock',
  CLAUDE_CODE_MESSAGING_TOKEN: 'secret',
};

test('resolveSpawnConfig strips another terminal\'s inherited identity', () => {
  const config = resolveSpawnConfig(
    { surfaceId: 'pane-1' },
    {
      platform: 'darwin',
      env: {
        ...FOREIGN_TERMINAL_IDENTITY,
        PATH: '/usr/bin',
        HOME: '/Users/tester',
        VSCODE_PID: '4242',
        TERMINAL: 'kitty',
        MY_TMUX_SETTING: 'kept',
        CLAUDE_CODE_USE_BEDROCK: '1',
        // What the VS Code pty-host runs with, as Electron run as Node.
        ELECTRON_RUN_AS_NODE: '1',
        ELECTRON_NO_ATTACH_CONSOLE: '1',
      },
      osModule: { homedir: () => '/Users/tester', tmpdir: () => '/tmp' },
    },
  );

  for (const key of Object.keys(FOREIGN_TERMINAL_IDENTITY)) assert.equal(config.env[key], undefined, key);
  assert.equal(config.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(config.env.ELECTRON_NO_ATTACH_CONSOLE, undefined);
  // Dormouse's own identity still goes on after the strip.
  assert.equal(config.env.TERM_PROGRAM, 'iTerm.app');
  assert.equal(config.env.LC_TERMINAL, 'iTerm2');
  assert.equal(config.env.DORMOUSE_SURFACE_ID, 'pane-1');
  // Unrelated variables, including one that merely contains a stripped name.
  assert.equal(config.env.VSCODE_PID, '4242');
  assert.equal(config.env.TERMINAL, 'kitty');
  assert.equal(config.env.MY_TMUX_SETTING, 'kept');
  // A Claude Code setting, not a session marker.
  assert.equal(config.env.CLAUDE_CODE_USE_BEDROCK, '1');
  assert.equal(config.env.PATH, '/usr/bin');
});

// What the v1.3.0 AppImage's launcher handed the app, measured 2026-11-10,
// over a user environment of PATH, LD_LIBRARY_PATH=/opt/mine/lib, and
// XDG_DATA_DIRS=/usr/local/share:/usr/share.
const APPDIR = '/tmp/.mount_DormoXYZ';
const APPIMAGE_ENV = {
  APPDIR, APPIMAGE: '/home/u/Dormouse.AppImage', ARGV0: '/home/u/Dormouse.AppImage', OWD: '/home/u',
  PYTHONHOME: `${APPDIR}/usr/`, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: `${APPDIR}/usr/share/pyshared/:`,
  GDK_PIXBUF_MODULE_FILE: `${APPDIR}/usr/lib/gdk-pixbuf-2.0/loaders.cache`, GIO_MODULE_DIR: `${APPDIR}/usr/lib/gio/modules`,
  GI_TYPELIB_PATH: `${APPDIR}/usr/lib/girepository-1.0`, GTK_DATA_PREFIX: APPDIR, GTK_EXE_PREFIX: APPDIR,
  GTK_IM_MODULE_FILE: `${APPDIR}/usr/lib/gtk-3.0/immodules.cache`, GTK_PATH: `${APPDIR}/usr/lib/gtk-3.0`, GTK_THEME: 'Adwaita:dark',
  PATH: `${APPDIR}/usr/bin/:${APPDIR}/usr/sbin/:${APPDIR}/usr/games/:${APPDIR}/bin/:${APPDIR}/sbin/:/usr/local/bin:/usr/bin`,
  LD_LIBRARY_PATH: `${APPDIR}//usr/lib/:${APPDIR}/usr/lib/x86_64-linux-gnu/:${APPDIR}/lib/:/opt/mine/lib`,
  XDG_DATA_DIRS: `${APPDIR}/usr/share/:/usr/local/share:/usr/share`,
  PERLLIB: `${APPDIR}/usr/share/perl5/:${APPDIR}/usr/lib/perl5/:`, QT_PLUGIN_PATH: `${APPDIR}/usr/lib/qt4/plugins/:`,
  GSETTINGS_SCHEMA_DIR: `${APPDIR}/usr/share/glib-2.0/schemas`, GST_PLUGIN_SYSTEM_PATH: `${APPDIR}/usr/lib/gstreamer`,
  GST_PLUGIN_SYSTEM_PATH_1_0: `${APPDIR}/usr/lib/gstreamer-1.0`,
  HOME: '/home/u', USER: 'u',
};
const linuxSpawn = (env) => resolveSpawnConfig({ shell: '/bin/bash', surfaceId: 'pane-1' }, {
  platform: 'linux', env, osModule: { homedir: () => '/home/u', tmpdir: () => '/tmp' },
}).env;

test('resolveSpawnConfig drops the AppImage launcher\'s environment and keeps the user\'s own', () => {
  const env = linuxSpawn(APPIMAGE_ENV);
  for (const key of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD', 'PYTHONHOME', 'PYTHONDONTWRITEBYTECODE', 'PYTHONPATH', 'PERLLIB',
    'QT_PLUGIN_PATH', 'GDK_PIXBUF_MODULE_FILE', 'GIO_MODULE_DIR', 'GI_TYPELIB_PATH', 'GTK_DATA_PREFIX', 'GTK_EXE_PREFIX',
    'GTK_IM_MODULE_FILE', 'GTK_PATH', 'GTK_THEME', 'GSETTINGS_SCHEMA_DIR', 'GST_PLUGIN_SYSTEM_PATH', 'GST_PLUGIN_SYSTEM_PATH_1_0']) {
    assert.equal(env[key], undefined, key);
  }
  assert.equal(env.LD_LIBRARY_PATH, '/opt/mine/lib');
  assert.equal(env.XDG_DATA_DIRS, '/usr/local/share:/usr/share');
  assert.equal(env.PATH, '/usr/local/bin:/usr/bin');
  assert.equal(env.HOME, '/home/u');
});

test('resolveSpawnConfig keeps a GTK theme the launcher did not set', () => {
  assert.equal(linuxSpawn({ ...APPIMAGE_ENV, GTK_THEME: 'Yaru-dark' }).GTK_THEME, 'Yaru-dark');
  assert.equal(linuxSpawn({ ...APPIMAGE_ENV, PYTHONDONTWRITEBYTECODE: 'x' }).PYTHONDONTWRITEBYTECODE, 'x');
});

test('resolveSpawnConfig changes nothing outside an AppImage, as in VS Code', () => {
  const own = { PATH: '/opt/py/bin:/usr/bin', PYTHONHOME: '/opt/py', LD_LIBRARY_PATH: '/opt/mine/lib:', GTK_THEME: 'Adwaita:dark', HOME: '/home/u' };
  const env = linuxSpawn(own);
  for (const [key, value] of Object.entries(own)) assert.equal(env[key], value, key);
});

test('resolveSpawnConfig strips foreign terminal identity case-insensitively on win32', () => {
  const env = {
    Path: 'C:\\Windows\\System32',
    Wt_Session: 'abc',
    CONEMUANSI: 'ON',
    tmux: '/tmp/tmux',
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
  };
  const osModule = { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' };
  const win32 = resolveSpawnConfig({ surfaceId: 'pane-1' }, { platform: 'win32', env, osModule });
  for (const key of ['Wt_Session', 'CONEMUANSI', 'tmux']) assert.equal(win32.env[key], undefined, key);
  assert.equal(win32.env.ComSpec, 'C:\\Windows\\System32\\cmd.exe');

  // POSIX names are case-sensitive: a lowercase `tmux` is some other variable.
  const linux = resolveSpawnConfig({ surfaceId: 'pane-1' }, { platform: 'linux', env, osModule });
  assert.equal(linux.env.tmux, '/tmp/tmux');
});

test('resolveSpawnConfig drops the GUI node directory from a pane PATH on win32', () => {
  // `cargo run` puts the dev app's target dir on PATH, and the node.exe there
  // is patched to the GUI subsystem, so it never attaches to the pane's
  // inherited console. The target entry is spelled with `/`, a trailing
  // separator and a different case, pinning that matching ignores all three;
  // `debug\deps` is a sibling, pinning that this is not prefix matching.
  const config = resolveSpawnConfig(
    { surfaceId: 'pane-1' },
    {
      platform: 'win32',
      env: {
        Path: [
          'C:/Repo/Target/Debug\\',
          'C:\\repo\\target\\debug\\deps',
          'C:\\Windows\\System32',
        ].join(';'),
        DORMOUSE_GUI_NODE_DIR: 'C:\\repo\\target\\debug',
        DORMOUSE_CLI_BIN: 'C:\\Dormouse\\dor-cli\\bin',
      },
      osModule: {
        homedir: () => 'C:\\Users\\tester',
        tmpdir: () => 'C:\\Temp',
      },
    },
  );

  assert.equal(
    config.env.Path,
    ['C:\\Dormouse\\dor-cli\\bin', 'C:\\repo\\target\\debug\\deps', 'C:\\Windows\\System32'].join(';'),
  );
  assert.equal(config.env.DORMOUSE_GUI_NODE_DIR, undefined);
});

test('resolveSpawnConfig keeps the GUI node directory on non-win32', () => {
  // Only the standalone host sets the variable, always to the bundled node's
  // directory — but on macOS and Linux the app's directory is never on PATH,
  // so the strip would be a no-op at best and is gated off.
  const config = resolveSpawnConfig(
    { surfaceId: 'pane-1' },
    {
      platform: 'linux',
      env: {
        PATH: '/usr/bin:/bin',
        DORMOUSE_GUI_NODE_DIR: '/usr/bin',
      },
      osModule: {
        homedir: () => '/home/tester',
        tmpdir: () => '/tmp/fallback',
      },
    },
  );

  assert.equal(config.env.PATH, '/usr/bin:/bin');
  assert.equal(config.env.DORMOUSE_GUI_NODE_DIR, undefined);
});

test('withPrependedPath preserves Windows Path casing', () => {
  const env = withPrependedPath(
    { Path: 'C:\\Windows\\System32' },
    'C:\\Dormouse\\dor-cli\\bin',
    'win32',
  );

  assert.deepEqual(env, {
    Path: 'C:\\Dormouse\\dor-cli\\bin;C:\\Windows\\System32',
  });
});

test('resolveSpawnConfig uses Windows shell and profile defaults', () => {
  const config = resolveSpawnConfig(undefined, {
    platform: 'win32',
    env: {},
    osModule: {
      homedir: () => 'C:\\Users\\tester',
      tmpdir: () => 'C:\\Temp',
    },
  });

  assert.equal(config.shell, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(config.cwd, 'C:\\Users\\tester');
  assert.equal(config.cwdWarning, null);
  assert.equal(config.env.TERM_PROGRAM, 'iTerm.app');
  assert.equal(config.env.TERM_PROGRAM_VERSION, '3.6.6');
  assert.equal(config.env.LC_TERMINAL, 'iTerm2');
  assert.equal(config.env.LC_TERMINAL_VERSION, '3.6.6');
  assert.equal(config.env.COLORTERM, 'truecolor');
  assert.deepEqual(config.shellArgs, []);
});

test('resolveSpawnConfig preserves explicit cwd', () => {
  const config = resolveSpawnConfig(
    { cwd: '/workspace', cols: 120, rows: 40 },
    {
      platform: 'linux',
      env: { SHELL: '/bin/bash' },
      fsModule: {
        statSync: () => ({ isDirectory: () => true }),
      },
      osModule: {
        homedir: () => '/home/tester',
        tmpdir: () => '/tmp/fallback',
      },
    },
  );

  assert.equal(config.shell, '/bin/bash');
  assert.equal(config.cwd, '/workspace');
  assert.equal(config.cwdWarning, null);
  assert.equal(config.cols, 120);
  assert.equal(config.rows, 40);
  assert.deepEqual(config.shellArgs, ['-l']);
});

test('canonicalizeWindowsCwd folds MSYS drive, slashes, and drive-letter case', () => {
  assert.equal(canonicalizeWindowsCwd('/c/Users/me/app'), 'C:\\Users\\me\\app');
  assert.equal(canonicalizeWindowsCwd('c:/Users/me/app'), 'C:\\Users\\me\\app');
  assert.equal(canonicalizeWindowsCwd('c:\\Users\\me\\app'), 'C:\\Users\\me\\app');
  assert.equal(canonicalizeWindowsCwd('C:\\Users\\me\\app'), 'C:\\Users\\me\\app');
  // At a drive root Git Bash reports a bare `/c`.
  assert.equal(canonicalizeWindowsCwd('/c'), 'C:\\');
  assert.equal(canonicalizeWindowsCwd('/c/'), 'C:\\');
  // Non-drive paths (POSIX dirs, UNC, empty) pass through unchanged.
  assert.equal(canonicalizeWindowsCwd('/home/me/app'), '/home/me/app');
  assert.equal(canonicalizeWindowsCwd('\\\\server\\share'), '\\\\server\\share');
  assert.equal(canonicalizeWindowsCwd(undefined), undefined);
});

test('resolveSpawnConfig canonicalizes a Git Bash POSIX cwd on Windows', () => {
  let checkedPath = null;
  const config = resolveSpawnConfig(
    { cwd: '/c/Users/me/app', cols: 80, rows: 24 },
    {
      platform: 'win32',
      env: { COMSPEC: 'C:\\Windows\\System32\\cmd.exe' },
      fsModule: { statSync: (p) => { checkedPath = p; return { isDirectory: () => true }; } },
      osModule: { homedir: () => 'C:\\Users\\me', tmpdir: () => 'C:\\Temp' },
    },
  );
  // The POSIX form is resolved to a real Windows path before the directory check,
  // so the shell starts in the requested dir instead of silently falling back.
  assert.equal(checkedPath, 'C:\\Users\\me\\app');
  assert.equal(config.cwd, 'C:\\Users\\me\\app');
  assert.equal(config.cwdWarning, null);
});

test('resolveSpawnConfig upper-cases a lowercase Windows drive so child cwd casing is stable', () => {
  const config = resolveSpawnConfig(
    { cwd: 'c:\\Users\\me\\app' },
    {
      platform: 'win32',
      env: {},
      fsModule: { statSync: () => ({ isDirectory: () => true }) },
      osModule: { homedir: () => 'C:\\Users\\me', tmpdir: () => 'C:\\Temp' },
    },
  );
  assert.equal(config.cwd, 'C:\\Users\\me\\app');
});

test('resolveSpawnConfig leaves a POSIX cwd untouched off Windows', () => {
  const config = resolveSpawnConfig(
    { cwd: '/c/Users/me/app' },
    {
      platform: 'linux',
      env: { SHELL: '/bin/bash' },
      fsModule: { statSync: () => ({ isDirectory: () => true }) },
      osModule: { homedir: () => '/home/me', tmpdir: () => '/tmp' },
    },
  );
  // `/c/Users/me/app` is a legitimate path on Linux; never rewrite it.
  assert.equal(config.cwd, '/c/Users/me/app');
});

test('resolveSpawnConfig skips -l for csh-style shells that reject it', () => {
  const config = resolveSpawnConfig(undefined, {
    platform: 'linux',
    env: { SHELL: '/bin/tcsh' },
    osModule: {
      homedir: () => '/home/tester',
      tmpdir: () => '/tmp/fallback',
    },
  });

  assert.equal(config.shell, '/bin/tcsh');
  assert.deepEqual(config.shellArgs, []);
});

test('resolveSpawnConfig falls back to the default directory when explicit cwd is missing', () => {
  const config = resolveSpawnConfig(
    { cwd: '/gone', cols: 120, rows: 40 },
    {
      platform: 'linux',
      env: { SHELL: '/bin/bash' },
      fsModule: {
        statSync: () => { throw new Error('ENOENT'); },
      },
      osModule: {
        homedir: () => '/home/tester',
        tmpdir: () => '/tmp/fallback',
      },
    },
  );

  assert.equal(config.shell, '/bin/bash');
  assert.equal(config.cwd, '/home/tester');
  assert.equal(config.cwdWarning, 'unable to restore because directory /gone was removed');
  assert.equal(config.cols, 120);
  assert.equal(config.rows, 40);
});

test('resolveSpawnConfig treats empty args array as no-override and applies -l', () => {
  // Regression: detectAvailableShells returns args:[] on Unix, which used to
  // suppress the -l fallback (empty array is truthy). That caused the login
  // shell to skip ~/.zprofile, leaving Homebrew/asdf off PATH and producing
  // "asdf_update_java_home: command not found: asdf" on every prompt.
  const config = resolveSpawnConfig(
    { args: [] },
    {
      platform: 'darwin',
      env: { SHELL: '/bin/zsh' },
      osModule: {
        homedir: () => '/Users/tester',
        tmpdir: () => '/tmp/fallback',
      },
    },
  );

  assert.equal(config.shell, '/bin/zsh');
  assert.deepEqual(config.shellArgs, ['-l']);
});

test('resolveSpawnConfig skips -l for csh', () => {
  const config = resolveSpawnConfig(undefined, {
    platform: 'darwin',
    env: { SHELL: '/bin/csh' },
    osModule: {
      homedir: () => '/Users/tester',
      tmpdir: () => '/tmp/fallback',
    },
  });

  assert.equal(config.shell, '/bin/csh');
  assert.deepEqual(config.shellArgs, []);
});

// The real shared owner, with only node-pty replaced: every local and remote
// resize and write reaches this manager, so these races must be decided here.
// Writes from a respawned generation are prefixed with its number.
function ptyHarness(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const resizes = [];
  const writes = [];
  const exits = [];
  const dead = new Set();
  let serial = 0;
  const mgr = create(() => {}, {
    spawn() {
      const generation = ++serial;
      return {
        pid: generation,
        onData() {},
        onExit(handler) { exits.push(handler); },
        resize(cols, rows) { resizes.push({ generation, cols, rows }); },
        write(data) {
          if (dead.has(generation)) throw new Error('write EOF');
          writes.push(generation === 1 ? data : `${generation}:${data}`);
        },
        kill() {},
      };
    },
  });
  mgr.spawn('pane-1');
  // `dead` makes the PTY throw on write without going through `onExit`, the
  // window in which node-pty rejects a write to a process that is already gone.
  return { mgr, resizes, writes, exits, dead };
}

for (const rows of [1, 24]) {
  test(`PTY owner restores a ${rows}-row repaint without a live Viewer`, (t) => {
    const { mgr, resizes } = ptyHarness(t);
    mgr.resize('pane-1', 80, rows, true);
    assert.deepEqual(resizes, [{ generation: 1, cols: 80, rows: rows > 1 ? rows - 1 : 2 }]);
    // A Viewer can detach/dispose; restoring the owner's temporary size still
    // completes. No Viewer callback or subscription owns this timer.
    t.mock.timers.tick(60);
    assert.deepEqual(resizes.at(-1), { generation: 1, cols: 80, rows });
  });
}

for (const repaint of [false, true]) {
  test(`a later ${repaint ? 'Viewer repaint' : 'local resize'} supersedes PTY restoration`, (t) => {
    const { mgr, resizes } = ptyHarness(t);
    mgr.resize('pane-1', 80, 24, true);
    t.mock.timers.tick(30);
    mgr.resize('pane-1', 120, 40, repaint);
    const written = resizes.length;
    t.mock.timers.tick(30);
    assert.equal(resizes.length, written, 'the first Viewer must never restore its old size');
    t.mock.timers.tick(30);
    assert.deepEqual(resizes.at(-1), { generation: 1, cols: 120, rows: 40 });
  });
}

for (const retire of ['exit', 'kill', 'killAll', 'replace']) {
  test(`PTY repaint restoration stops on ${retire}`, (t) => {
    const { mgr, resizes, exits } = ptyHarness(t);
    mgr.resize('pane-1', 80, 24, true);
    if (retire === 'exit') exits[0]({ exitCode: 0 });
    else if (retire === 'replace') mgr.spawn('pane-1');
    else mgr[retire]('pane-1');
    t.mock.timers.tick(60);
    assert.deepEqual(resizes, [{ generation: 1, cols: 80, rows: 23 }]);
  });
}

test('pacedTextRuns splits text by UTF-8 bytes and never cuts a code point or reads a key', () => {
  assert.deepEqual(pacedTextRuns(`${'a'.repeat(255)}é\tline\n😀\r\x1b[B\x7f\x03`), [
    'a'.repeat(255), // é would be byte 257
    'é\tline\n😀\r\x1b[B\x7f\x03',
  ]);
  assert.deepEqual(pacedTextRuns('😀'.repeat(65)), ['😀'.repeat(64), '😀']);
  assert.deepEqual(pacedTextRuns(''), []);
});

test('paced input writes bounded text runs apart and settles before a key', async (t) => {
  const { mgr, writes } = ptyHarness(t);
  const sent = mgr.sendInput('pane-1', [{ kind: 'text', data: 'a'.repeat(600) }, { kind: 'key', data: '\r' }]);
  assert.deepEqual(writes, ['a'.repeat(256)]);
  t.mock.timers.tick(10);
  t.mock.timers.tick(10);
  assert.deepEqual(writes, ['a'.repeat(256), 'a'.repeat(256), 'a'.repeat(88)]);
  t.mock.timers.tick(99);
  assert.equal(writes.length, 3);
  t.mock.timers.tick(1);
  await sent;
  assert.equal(writes.at(-1), '\r');
});

test('input written during a pace joins it in order', async (t) => {
  const { mgr, writes } = ptyHarness(t);
  const sent = mgr.sendInput('pane-1', [{ kind: 'text', data: 'b'.repeat(300) }]);
  mgr.write('pane-1', 'typed');
  assert.deepEqual(writes, ['b'.repeat(256)]);
  t.mock.timers.tick(10);
  await sent;
  assert.deepEqual(writes, ['b'.repeat(256), 'b'.repeat(44), 'typed']);
  mgr.write('pane-1', 'free');
  assert.equal(writes.at(-1), 'free');
});

test('a PTY that throws mid-drain drops the rest instead of throwing from the timer', async (t) => {
  const { mgr, writes, dead } = ptyHarness(t);
  const sent = assert.rejects(mgr.sendInput('pane-1', [{ kind: 'text', data: 'f'.repeat(300) }, { kind: 'key', data: '\r' }]), /cancelled/);
  assert.deepEqual(writes, ['f'.repeat(256)]);
  dead.add(1);
  t.mock.timers.tick(1000);
  await sent;
  assert.deepEqual(writes, ['f'.repeat(256)]);
  dead.delete(1);
  mgr.write('pane-1', 'after');
  assert.deepEqual(writes, ['f'.repeat(256), 'after'], 'the dropped queue leaves later input unblocked');
});

test('a key sent by a later request still settles after earlier text', async (t) => {
  const { mgr, writes } = ptyHarness(t);
  await mgr.sendInput('pane-1', [{ kind: 'text', data: 'prompt' }]);
  t.mock.timers.tick(50);
  const key = mgr.sendInput('pane-1', [{ kind: 'key', data: '\r' }]);
  assert.deepEqual(writes, ['prompt']);
  t.mock.timers.tick(50);
  await key;
  assert.deepEqual(writes, ['prompt', '\r']);
  t.mock.timers.tick(1000);
  await mgr.sendInput('pane-1', [{ kind: 'text', data: 'next' }]);
  assert.equal(writes.at(-1), 'next');
});

test('create forwards PTY data and observes natural exit', () => {
  const events = [];
  const listeners = {};
  const fakePty = {
    pid: 123,
    onData(handler) { listeners.data = handler; },
    onExit(handler) { listeners.exit = handler; },
    resize() {},
    write() {},
    kill() {},
  };

  const mgr = create((event, data) => {
    events.push({ event, data });
  }, {
    spawn() {
      return fakePty;
    },
  });

  assert.equal(mgr.shellOf('pane-1'), undefined);
  mgr.spawn('pane-1');
  assert.notEqual(mgr.shellOf('pane-1'), undefined);
  listeners.data?.('hello');
  listeners.data?.(' world');
  listeners.exit?.({ exitCode: 0, signal: undefined });
  assert.equal(mgr.shellOf('pane-1'), undefined);
  assert.deepEqual(events, [
    { event: 'data', data: { id: 'pane-1', data: 'hello' } },
    { event: 'data', data: { id: 'pane-1', data: ' world' } },
    { event: 'exit', data: { id: 'pane-1', exitCode: 0, signal: undefined } },
  ]);
});

test('list reports the resolved launch shell for live reconnects', () => {
  const events = [];
  const fakePty = {
    pid: 123,
    onData() {},
    onExit() {},
    resize() {},
    write() {},
    kill() {},
  };
  const mgr = create((event, data) => events.push({ event, data }), {
    spawn() { return fakePty; },
  });

  mgr.spawn('pane-pwsh', { shell: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' });
  mgr.list();

  assert.deepEqual(events.findLast(item => item.event === 'list'), {
    event: 'list',
    data: {
      ptys: [{
        id: 'pane-pwsh',
        alive: true,
        shell: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      }],
    },
  });
});

test('a Windows shell goes by an absolute path, a bare name by the PATH file, else not at all', () => {
  const osModule = { homedir: () => 'C:\\Users\\me', tmpdir: () => 'C:\\Temp' };
  const looked = [];
  const resolveBinary = (name) => { looked.push(name); return name === 'pwsh.exe' ? 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' : name === 'dot.exe' ? '.\\dot.exe' : undefined; };
  const shellOf = (shell, env = {}, platform = 'win32') => resolveSpawnConfig({ shell }, { platform, env, osModule, resolveBinary }).shell;
  assert.equal(shellOf('pwsh.exe'), 'C:\\Program Files\\PowerShell\\7\\pwsh.exe');
  assert.throws(() => shellOf('evil.exe'), /not found on PATH/);
  // Found through a relative PATH entry: still the host's working directory.
  assert.throws(() => shellOf('dot.exe'), /not found on PATH/);
  // Only the host's working directory could resolve a relative path.
  for (const relative of ['tools\\evil.exe', './evil.exe', 'C:evil.exe']) assert.throws(() => shellOf(relative), /not found on PATH/, relative);
  assert.deepEqual(looked, ['pwsh.exe', 'evil.exe', 'dot.exe']);
  assert.equal(shellOf('D:\\bin\\bash.exe'), 'D:\\bin\\bash.exe');
  assert.equal(shellOf('zsh', {}, 'darwin'), 'zsh');
  // The default is cmd.exe by `ComSpec`, else under `%SystemRoot%`.
  assert.equal(shellOf(undefined, { ComSpec: 'cmd.exe', SystemRoot: 'D:\\Win' }), 'D:\\Win\\System32\\cmd.exe');
  assert.equal(shellOf(undefined, { ComSpec: 'E:\\cmd.exe' }), 'E:\\cmd.exe');
  // Read in any case, as Windows reads its environment.
  assert.equal(shellOf(undefined, { Systemroot: 'D:\\Win' }), 'D:\\Win\\System32\\cmd.exe');
  assert.equal(shellOf(undefined, { comspec: 'E:\\cmd.exe' }), 'E:\\cmd.exe');
});

test('a spawn runs the shell the host resolver finds, and one it finds nowhere never reaches the PTY', () => {
  const events = [];
  const spawned = [];
  const fakePty = { pid: 1, onData() {}, onExit() {}, resize() {}, write() {}, kill() {} };
  const resolveBinary = (name) => (name === 'pwsh.exe' ? 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' : undefined);
  const mgr = create((event, data) => events.push({ event, data }), { spawn(file) { spawned.push(file); return fakePty; } }, { platform: 'win32', resolveBinary });
  mgr.spawn('pane-pwsh', { shell: 'pwsh.exe' });
  mgr.spawn('pane-x', { shell: 'evil.exe' });
  assert.deepEqual(spawned, ['C:\\Program Files\\PowerShell\\7\\pwsh.exe']);
  assert.deepEqual(events.find(item => item.event === 'exit'), { event: 'exit', data: { id: 'pane-x', exitCode: 1, signal: undefined } });
});

test('a PTY reports the shell it started, a default one included, while it lives', () => {
  let exit;
  const fakePty = { pid: 1, onData() {}, onExit(handler) { exit = handler; }, resize() {}, write() {}, kill() {} };
  const mgr = create(() => {}, { spawn: () => fakePty }, { platform: 'linux' });
  mgr.spawn('pane-default');
  assert.equal(mgr.shellOf('pane-default'), process.env.SHELL || '/bin/sh');
  exit({ exitCode: 0 });
  assert.equal(mgr.shellOf('pane-default'), undefined);
});

test('interrupt writes one ^C to every live PTY and forwards recovery output', async () => {
  const events = [];
  const writes = [];
  const killSignals = [];
  const listeners = {};
  const fakePty = {
    pid: 7,
    onData(handler) { listeners.data = handler; },
    onExit(handler) { listeners.exit = handler; },
    resize() {},
    write(data) { writes.push(data); },
    kill(signal) { killSignals.push(signal); },
  };

  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const mgr = create((event, data) => {
    events.push({ event, data });
    if (event === 'interruptDone') resolveDone();
  }, { spawn() { return fakePty; } });

  mgr.spawn('pane-1');
  mgr.interrupt(undefined, 'req-7');
  await done;

  // ONE press. A blanket second press destroys codex's hint, so whether to press
  // again is the host's per-PTY decision after it sees what came back.
  assert.deepEqual(writes, ['\x03']);
  // The interrupt is input, never a signal — the tty resolves the foreground
  // process group, which is why this reaches an agent where SIGTERM does not.
  assert.deepEqual(killSignals, []);
  assert.deepEqual(events.at(-1), { event: 'interruptDone', data: { requestId: 'req-7' } });

  // Forward the agent's recovery hint to the host that captures it.
  listeners.data?.('claude --resume abc123\n');
  assert.deepEqual(events.at(-1), {
    event: 'data',
    data: { id: 'pane-1', data: 'claude --resume abc123\n' },
  });
});

test('interrupt with no live PTYs still reports done', async () => {
  const events = [];
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const mgr = create((event, data) => {
    events.push({ event, data });
    if (event === 'interruptDone') resolveDone();
  }, { spawn() { throw new Error('should not spawn'); } });

  mgr.interrupt(undefined, 'req-empty');
  await done;

  assert.deepEqual(events.at(-1), { event: 'interruptDone', data: { requestId: 'req-empty' } });
});

test('gracefulKill hangs up the named PTYs, kills what outlives the deadline, echoes requestId, forwards final output', async () => {
  const events = [];
  const killSignals = [];
  const listeners = {};
  const fakePty = {
    pid: 7,
    onData(handler) { listeners.data = handler; },
    onExit(handler) { listeners.exit = handler; },
    resize() {},
    write() {},
    kill(signal) { killSignals.push(signal); },
  };

  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const mgr = create((event, data) => {
    events.push({ event, data });
    if (event === 'gracefulKillDone') resolveDone();
  }, { spawn() { return fakePty; } }, { platform: 'linux' });

  mgr.spawn('pane-1');
  mgr.gracefulKill(['pane-1'], 1, 'req-42');
  listeners.data?.('final output');
  await done;

  // node-pty's default SIGHUP, then SIGKILL for a PTY still there at the
  // deadline; the done event carries the caller's requestId.
  assert.deepEqual(killSignals, [undefined, 'SIGKILL']);
  assert.deepEqual(events.at(-1), {
    event: 'gracefulKillDone',
    data: { requestId: 'req-42' },
  });

  assert.deepEqual(events.at(-2), {
    event: 'data',
    data: { id: 'pane-1', data: 'final output' },
  });
});

for (const exitAfter of [200, null]) test(`gracefulKill acknowledges a SIGKILLed target ${exitAfter === null ? 'that never exits at the cap' : 'after its exit, which Linux reports 200 ms late'}`, async () => {
  const events = [];
  const listeners = {};
  let killedAt = 0;
  const mgr = create((event, data) => events.push({ event, data, at: Date.now() }), { spawn: () => ({
    pid: 7,
    onData(handler) { listeners.data = handler; },
    onExit(handler) { listeners.exit = handler; },
    resize() {},
    write() {},
    kill(signal) {
      if (signal !== 'SIGKILL') return;
      killedAt = Date.now();
      // node-pty's socket-close fallback, when a child holds the slave.
      if (exitAfter !== null) setTimeout(() => listeners.exit({ exitCode: 0, signal: 9 }), exitAfter);
    },
  }) }, { platform: 'linux' });
  mgr.spawn('pane-1');
  const acknowledged = new Promise((resolve) => {
    const check = setInterval(() => { if (events.some(({ event }) => event === 'gracefulKillDone')) { clearInterval(check); resolve(); } }, 5);
  });
  mgr.gracefulKill(['pane-1'], 1, 'req');
  await acknowledged;
  const done = events.find(({ event }) => event === 'gracefulKillDone');
  const exit = events.find(({ event }) => event === 'exit');
  if (exitAfter === null) {
    assert.equal(exit, undefined);
    assert.ok(done.at - killedAt >= 500, `acknowledged ${done.at - killedAt} ms after the SIGKILL`);
  } else {
    assert.ok(exit && events.indexOf(exit) < events.indexOf(done), 'the exit reaches the host first');
    assert.ok(done.at - killedAt < 500, `acknowledged ${done.at - killedAt} ms after the SIGKILL`);
  }
});

test('gracefulKill resolves early after exits and a final output grace tick', async () => {
  const listeners = {};
  const events = [];
  const fakePty = {
    pid: 7,
    onData(handler) { listeners.data = handler; },
    onExit(handler) { listeners.exit = handler; },
    resize() {},
    write() {},
    kill() {},
  };

  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const mgr = create((event, data) => {
    events.push({ event, data });
    if (event === 'gracefulKillDone') resolveDone();
  }, { spawn() { return fakePty; } });

  mgr.spawn('pane-1');
  const started = Date.now();
  mgr.gracefulKill(['pane-1'], 60_000, 'req-1');
  listeners.exit({ exitCode: 0, signal: 15 }); // empties the live-PTY map
  // ConPTY can flush after exit. Deliver on a later tick to exercise the grace.
  setTimeout(() => listeners.data('final output'), 10);
  await done;
  assert.deepEqual(events.slice(-2), [
    { event: 'data', data: { id: 'pane-1', data: 'final output' } },
    { event: 'gracefulKillDone', data: { requestId: 'req-1' } },
  ]);
  // Resolved on the exit-driven early path, nowhere near the 60s bound.
  assert.ok(Date.now() - started < 5_000);
});

test('gracefulKill stops a PTY whose kill(signal) throws, as node-pty does on Windows', async () => {
  // Models node-pty's WindowsTerminal: `kill(signal)` throws "Signals not
  // supported on windows.", and only the argument-less ConPTY close stops it.
  const listeners = {};
  const closes = [];
  const fakePty = {
    pid: 7,
    onData(handler) { listeners.data = handler; },
    onExit(handler) { listeners.exit = handler; },
    resize() {},
    write() {},
    kill(signal) {
      if (signal) throw new Error('Signals not supported on windows.');
      closes.push(signal);
      setTimeout(() => listeners.exit({ exitCode: 0 }), 10);
    },
  };

  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const mgr = create((event) => {
    if (event === 'gracefulKillDone') resolveDone('done');
  }, { spawn() { return fakePty; } }, { platform: 'win32' });

  mgr.spawn('pane-1');
  mgr.gracefulKill(['pane-1'], 60_000, 'req-1');
  const outcome = await Promise.race([
    done,
    new Promise((resolve) => setTimeout(() => resolve('still waiting'), 2_000)),
  ]);

  // The PTY got a stop it accepts, and the wait ended on its exit rather than
  // sitting out the timeout.
  assert.equal(closes.length, 1);
  assert.equal(outcome, 'done');
});

test('gracefulKill with nothing live waits one grace tick', async () => {
  const events = [];
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const mgr = create((event, data) => {
    events.push({ event, data });
    if (event === 'gracefulKillDone') resolveDone();
  }, {
    spawn() { throw new Error('nothing should spawn'); },
  });

  mgr.gracefulKill(['pane-1'], 60_000, 'req-1');
  assert.deepEqual(events, []);

  await done;

  assert.deepEqual(events, [{ event: 'gracefulKillDone', data: { requestId: 'req-1' } }]);
});

// ── resolveSpawnConfig shell/args override ──────────────────────────────

test('resolveSpawnConfig uses explicit shell and args when provided', () => {
  const config = resolveSpawnConfig(
    { shell: '/usr/bin/xonsh', args: ['--private'] },
    {
      platform: 'linux',
      env: { SHELL: '/bin/bash' },
      osModule: {
        homedir: () => '/home/tester',
        tmpdir: () => '/tmp/fallback',
      },
    },
  );

  assert.equal(config.shell, '/usr/bin/xonsh');
  assert.deepEqual(config.shellArgs, ['--private']);
});

test('resolveSpawnConfig uses explicit shell with default args fallback', () => {
  const config = resolveSpawnConfig(
    { shell: '/bin/zsh' },
    {
      platform: 'linux',
      env: { SHELL: '/bin/bash' },
      osModule: {
        homedir: () => '/home/tester',
        tmpdir: () => '/tmp/fallback',
      },
    },
  );

  assert.equal(config.shell, '/bin/zsh');
  assert.deepEqual(config.shellArgs, ['-l']);
});

test('resolveSpawnConfig honors non-empty explicit args (e.g. WSL distro flags)', () => {
  const config = resolveSpawnConfig(
    { args: ['-d', 'Ubuntu'] },
    {
      platform: 'win32',
      env: {},
      osModule: {
        homedir: () => 'C:\\Users\\tester',
        tmpdir: () => 'C:\\Temp',
      },
    },
  );

  assert.deepEqual(config.shellArgs, ['-d', 'Ubuntu']);
});

// ── OSC 633 shell-integration injection ─────────────────────────────────

// Pretend the shipped integration scripts exist on disk.
const integrationFsModule = {
  statSync(filePath) {
    const p = String(filePath);
    if (p.endsWith('.zshrc') || p.endsWith('shellIntegration.bash') || p.endsWith('shellIntegration.ps1')) {
      return { isFile: () => true };
    }
    throw new Error(`ENOENT: ${filePath}`);
  },
};

test('resolveSpawnConfig injects zsh integration via ZDOTDIR and preserves the user ZDOTDIR', () => {
  const config = resolveSpawnConfig(undefined, {
    platform: 'linux',
    env: {
      SHELL: '/bin/zsh',
      HOME: '/home/tester',
      ZDOTDIR: '/home/tester/.config/zsh',
      DORMOUSE_SHELL_INTEGRATION_DIR: '/opt/dormouse/shell-integration',
    },
    osModule: { homedir: () => '/home/tester', tmpdir: () => '/tmp/fallback' },
    fsModule: integrationFsModule,
  });

  assert.equal(config.env.ZDOTDIR, '/opt/dormouse/shell-integration/zsh');
  assert.equal(config.env.USER_ZDOTDIR, '/home/tester/.config/zsh');
  // Login flag is unaffected — integration is env-only for zsh.
  assert.deepEqual(config.shellArgs, ['-l']);
  // The internal pointer is not leaked to the shell.
  assert.equal(config.env.DORMOUSE_SHELL_INTEGRATION_DIR, undefined);
});

test('resolveSpawnConfig zsh integration falls back to HOME when the user has no ZDOTDIR', () => {
  const config = resolveSpawnConfig(undefined, {
    platform: 'linux',
    env: {
      SHELL: '/bin/zsh',
      HOME: '/home/tester',
      DORMOUSE_SHELL_INTEGRATION_DIR: '/opt/dormouse/shell-integration',
    },
    osModule: { homedir: () => '/home/tester', tmpdir: () => '/tmp/fallback' },
    fsModule: integrationFsModule,
  });

  assert.equal(config.env.ZDOTDIR, '/opt/dormouse/shell-integration/zsh');
  assert.equal(config.env.USER_ZDOTDIR, '/home/tester');
});

test('resolveSpawnConfig injects bash integration via --init-file and drops the login flag', () => {
  const config = resolveSpawnConfig(undefined, {
    platform: 'linux',
    env: {
      SHELL: '/bin/bash',
      HOME: '/home/tester',
      DORMOUSE_SHELL_INTEGRATION_DIR: '/opt/dormouse/shell-integration',
    },
    osModule: { homedir: () => '/home/tester', tmpdir: () => '/tmp/fallback' },
    fsModule: integrationFsModule,
  });

  assert.deepEqual(config.shellArgs, [
    '--init-file',
    '/opt/dormouse/shell-integration/bash/shellIntegration.bash',
  ]);
  // bash injection is args-only; no zsh env leaks in.
  assert.equal(config.env.ZDOTDIR, undefined);
});

test('resolveSpawnConfig leaves bash login args alone when the caller passed explicit args', () => {
  const config = resolveSpawnConfig(
    { args: ['-c', 'echo hi'] },
    {
      platform: 'linux',
      env: {
        SHELL: '/bin/bash',
        HOME: '/home/tester',
        DORMOUSE_SHELL_INTEGRATION_DIR: '/opt/dormouse/shell-integration',
      },
      osModule: { homedir: () => '/home/tester', tmpdir: () => '/tmp/fallback' },
      fsModule: integrationFsModule,
    },
  );

  assert.deepEqual(config.shellArgs, ['-c', 'echo hi']);
});

test('resolveSpawnConfig injects bash integration for Git Bash despite its --login -i args', () => {
  const integrationDir = 'C:\\Program Files\\Dormouse\\shell-integration';
  const config = resolveSpawnConfig(
    { shell: 'C:\\Program Files\\Git\\bin\\bash.exe', args: ['--login', '-i'] },
    {
      platform: 'win32',
      env: {
        USERPROFILE: 'C:\\Users\\tester',
        DORMOUSE_SHELL_INTEGRATION_DIR: integrationDir,
      },
      osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
      fsModule: integrationFsModule,
    },
  );

  // The --login -i defaults are subsumed by the init-file script, which sources
  // the login profile itself.
  const script = path.win32.join(integrationDir, 'bash', 'shellIntegration.bash');
  assert.deepEqual(config.shellArgs, ['--init-file', script]);
});

test('resolveSpawnConfig keeps Git Bash login args when the script is not present', () => {
  const config = resolveSpawnConfig(
    { shell: 'C:\\Program Files\\Git\\bin\\bash.exe', args: ['--login', '-i'] },
    {
      platform: 'win32',
      env: {
        USERPROFILE: 'C:\\Users\\tester',
        DORMOUSE_SHELL_INTEGRATION_DIR: 'C:\\Program Files\\Dormouse\\shell-integration',
      },
      osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
      fsModule: { statSync() { throw new Error('ENOENT'); } },
    },
  );

  // Fail-safe: no script on disk → the original login/interactive args survive.
  assert.deepEqual(config.shellArgs, ['--login', '-i']);
});

test('resolveSpawnConfig falls back to the bash login flag when the script is not present', () => {
  const config = resolveSpawnConfig(undefined, {
    platform: 'linux',
    env: {
      SHELL: '/bin/bash',
      HOME: '/home/tester',
      DORMOUSE_SHELL_INTEGRATION_DIR: '/opt/dormouse/shell-integration',
    },
    osModule: { homedir: () => '/home/tester', tmpdir: () => '/tmp/fallback' },
    fsModule: { statSync() { throw new Error('ENOENT'); } },
  });

  assert.deepEqual(config.shellArgs, ['-l']);
});

test('resolveSpawnConfig injects pwsh integration via -NoExit -Command dot-source', () => {
  const integrationDir = 'C:\\Program Files\\Dormouse\\shell-integration';
  const config = resolveSpawnConfig(
    { shell: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' },
    {
      platform: 'win32',
      env: {
        HOME: 'C:\\Users\\tester',
        USERPROFILE: 'C:\\Users\\tester',
        DORMOUSE_SHELL_INTEGRATION_DIR: integrationDir,
      },
      osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
      fsModule: integrationFsModule,
    },
  );

  const script = path.win32.join(integrationDir, 'pwsh', 'shellIntegration.ps1');
  assert.deepEqual(config.shellArgs, ['-NoExit', '-Command', pwshLoad(script)]);
});

test('resolveSpawnConfig injects pwsh as the login shell on macOS and Linux, keeping -l first', () => {
  for (const platform of ['darwin', 'linux']) {
    const config = resolveSpawnConfig(undefined, {
      platform,
      env: { SHELL: '/usr/local/bin/pwsh', HOME: '/home/tester', DORMOUSE_SHELL_INTEGRATION_DIR: '/opt/dormouse/shell-integration' },
      osModule: { homedir: () => '/home/tester', tmpdir: () => '/tmp/fallback' },
      fsModule: integrationFsModule,
    });
    // pwsh honors -l only as its first argument.
    assert.deepEqual(config.shellArgs, ['-l', '-NoExit', '-Command', pwshLoad("/opt/dormouse/shell-integration/pwsh/shellIntegration.ps1")], platform);
  }
  const explicit = (args) => resolveSpawnConfig({ args }, {
    platform: 'linux',
    env: { SHELL: '/usr/bin/pwsh', HOME: '/home/tester', DORMOUSE_SHELL_INTEGRATION_DIR: '/opt/d' },
    osModule: { homedir: () => '/home/tester', tmpdir: () => '/tmp' },
    fsModule: integrationFsModule,
  }).shellArgs;
  assert.deepEqual(explicit(['-Login', '-NoExit', '-NoLogo']), ['-Login', '-NoExit', '-NoLogo', '-Command', pwshLoad("/opt/d/pwsh/shellIntegration.ps1")]);
  assert.deepEqual(explicit(['-l', '-Command', 'Get-Process']), ['-l', '-Command', 'Get-Process']);
});

test('resolveSpawnConfig injects Windows PowerShell (powershell.exe) too', () => {
  const integrationDir = 'C:\\Program Files\\Dormouse\\shell-integration';
  const config = resolveSpawnConfig(
    {
      shell: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    },
    {
      platform: 'win32',
      env: {
        USERPROFILE: 'C:\\Users\\tester',
        DORMOUSE_SHELL_INTEGRATION_DIR: integrationDir,
      },
      osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
      fsModule: integrationFsModule,
    },
  );

  const script = path.win32.join(integrationDir, 'pwsh', 'shellIntegration.ps1');
  assert.deepEqual(config.shellArgs, ['-NoExit', '-Command', pwshLoad(script)]);
});

test('resolveSpawnConfig merges integration into an interactive pwsh -Command (e.g. Developer PowerShell)', () => {
  const integrationDir = 'C:\\Program Files\\Dormouse\\shell-integration';
  const config = resolveSpawnConfig(
    {
      shell: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      args: ['-NoExit', '-Command', '& { Import-Module "C:\\VS\\Launch-VsDevShell.ps1" }'],
    },
    {
      platform: 'win32',
      env: {
        USERPROFILE: 'C:\\Users\\tester',
        DORMOUSE_SHELL_INTEGRATION_DIR: integrationDir,
      },
      osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
      fsModule: integrationFsModule,
    },
  );

  // The dev-shell command runs first, then our dot-source installs the prompt wrapper.
  const script = path.win32.join(integrationDir, 'pwsh', 'shellIntegration.ps1');
  assert.deepEqual(config.shellArgs, [
    '-NoExit',
    '-Command',
    `& { Import-Module "C:\\VS\\Launch-VsDevShell.ps1" }; ${pwshLoad(script)}`,
  ]);
});

test('resolveSpawnConfig adds a -Command to an interactive pwsh launch that has none', () => {
  const integrationDir = 'C:\\Program Files\\Dormouse\\shell-integration';
  const config = resolveSpawnConfig(
    { shell: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', args: ['-NoExit', '-NoLogo'] },
    {
      platform: 'win32',
      env: {
        USERPROFILE: 'C:\\Users\\tester',
        DORMOUSE_SHELL_INTEGRATION_DIR: integrationDir,
      },
      osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
      fsModule: integrationFsModule,
    },
  );

  const script = path.win32.join(integrationDir, 'pwsh', 'shellIntegration.ps1');
  assert.deepEqual(config.shellArgs, ['-NoExit', '-NoLogo', '-Command', pwshLoad(script)]);
});

test('resolveSpawnConfig leaves a non-interactive pwsh one-off alone (-Command without -NoExit)', () => {
  const config = resolveSpawnConfig(
    {
      shell: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      args: ['-Command', 'Get-Process'],
    },
    {
      platform: 'win32',
      env: {
        USERPROFILE: 'C:\\Users\\tester',
        DORMOUSE_SHELL_INTEGRATION_DIR: 'C:\\Program Files\\Dormouse\\shell-integration',
      },
      osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
      fsModule: integrationFsModule,
    },
  );

  assert.deepEqual(config.shellArgs, ['-Command', 'Get-Process']);
});

test('resolveSpawnConfig leaves a pwsh -File invocation alone', () => {
  const config = resolveSpawnConfig(
    {
      shell: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      args: ['-NoExit', '-File', 'C:\\scripts\\do.ps1'],
    },
    {
      platform: 'win32',
      env: {
        USERPROFILE: 'C:\\Users\\tester',
        DORMOUSE_SHELL_INTEGRATION_DIR: 'C:\\Program Files\\Dormouse\\shell-integration',
      },
      osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
      fsModule: integrationFsModule,
    },
  );

  assert.deepEqual(config.shellArgs, ['-NoExit', '-File', 'C:\\scripts\\do.ps1']);
});

test('resolveSpawnConfig falls back to no args when the pwsh script is not present', () => {
  const config = resolveSpawnConfig(
    { shell: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' },
    {
      platform: 'win32',
      env: {
        USERPROFILE: 'C:\\Users\\tester',
        DORMOUSE_SHELL_INTEGRATION_DIR: 'C:\\Program Files\\Dormouse\\shell-integration',
      },
      osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
      fsModule: { statSync() { throw new Error('ENOENT'); } },
    },
  );

  // No injection: win32 has no login flag, so shellArgs stays empty.
  assert.deepEqual(config.shellArgs, []);
});

test('resolveSpawnConfig injects WSL bash integration via a sh -c detector', () => {
  const config = resolveSpawnConfig(
    { shell: 'C:\\Windows\\System32\\wsl.exe', args: ['-d', 'Ubuntu'] },
    {
      platform: 'win32',
      env: {
        USERPROFILE: 'C:\\Users\\tester',
        DORMOUSE_SHELL_INTEGRATION_DIR: 'C:\\Program Files\\Dormouse\\shell-integration',
      },
      osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
      fsModule: integrationFsModule,
    },
  );

  // -d Ubuntu is preserved; the detector execs bash with our init-file (referenced
  // by its /mnt path, single-quoted so the "Program Files" space survives).
  // `-e`, never `--`: the distro's default shell would expand the detector first.
  const detector =
    'u=$(whoami 2>/dev/null); '
    + 'login=$(grep "^$u:" /etc/passwd 2>/dev/null | cut -d: -f7); '
    + 'case "$login" in *zsh) exec "$login" -l;; '
    + "*fish) exec \"$login\" -l --init-command 'function __dormouse_tool_key --on-event fish_prompt; set -eg DOR_TOOL_KEY; end';; esac; "
    + 'if command -v bash >/dev/null 2>&1; then exec bash --init-file '
    + "'/mnt/c/Program Files/Dormouse/shell-integration/bash/shellIntegration.bash' -i; fi; "
    + 'exec "${login:-/bin/sh}" -l';
  assert.deepEqual(config.shellArgs, ['-d', 'Ubuntu', '-e', 'sh', '-c', detector]);
});

// The integration scripts live under the user's profile directory, and a
// Windows user name may hold an apostrophe.
test('resolveSpawnConfig quotes an apostrophe in the integration path for PowerShell and WSL', () => {
  const runtime = (integrationDir) => ({
    platform: 'win32',
    env: { USERPROFILE: 'C:\\Users\\tester', DORMOUSE_SHELL_INTEGRATION_DIR: integrationDir },
    osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
    fsModule: integrationFsModule,
  });
  const pwsh = (name) => resolveSpawnConfig(
    { shell: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' },
    runtime(`C:\\Users\\${name}\\AppData\\Local\\Dormouse Terminal\\shell-integration`),
  ).shellArgs;
  assert.deepEqual(pwsh("O'Brien"), ['-NoExit', '-Command',
    pwshLoad("C:\\Users\\O''Brien\\AppData\\Local\\Dormouse Terminal\\shell-integration\\pwsh\\shellIntegration.ps1")]);
  // PowerShell also closes a single-quoted string at U+2018–U+201B.
  assert.deepEqual(pwsh('O\u2019Brien'), ['-NoExit', '-Command',
    pwshLoad("C:\\Users\\O\u2019\u2019Brien\\AppData\\Local\\Dormouse Terminal\\shell-integration\\pwsh\\shellIntegration.ps1")]);

  const detector = apostropheWslDetector();
  assert.ok(detector.includes(
    "exec bash --init-file '/mnt/c/Users/O'\\''Brien/AppData/Local/Dormouse Terminal/shell-integration/bash/shellIntegration.bash' -i;",
  ), detector);
});

function apostropheWslDetector() {
  const wsl = resolveSpawnConfig(
    { shell: 'C:\\Windows\\System32\\wsl.exe', args: ['-d', 'Ubuntu'] },
    {
      platform: 'win32',
      env: { USERPROFILE: 'C:\\Users\\tester', DORMOUSE_SHELL_INTEGRATION_DIR: "C:\\Users\\O'Brien\\AppData\\Local\\Dormouse Terminal\\shell-integration" },
      osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
      fsModule: integrationFsModule,
    },
  ).shellArgs;
  return wsl[wsl.length - 1];
}

// An `sh` to parse with: PATH's, else Git for Windows' copy, since Windows has
// none of its own.
const SH = (() => {
  if (!spawnSync('sh', ['-c', ':']).error) return 'sh';
  if (process.platform !== 'win32') return null;
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
  return roots.flatMap((root) => ['usr\\bin\\sh.exe', 'bin\\sh.exe'].map((rel) => path.win32.join(root, 'Git', rel)))
    .find((candidate) => require('node:fs').existsSync(candidate)) ?? null;
})();

test('the WSL detector with an apostrophe in its path is still one sh program', {
  skip: SH ? false : 'no sh on PATH or under Git for Windows',
}, () => {
  const parsed = spawnSync(SH, ['-n', '-c', apostropheWslDetector()], { encoding: 'utf8' });
  assert.equal(parsed.status, 0, parsed.stderr);
});

// A distro without bash (Alpine) still recognises a fish or zsh login shell,
// so fish keeps the handler that unsets a Tool's key.
test('the WSL detector gives a fish login shell its key handler when the distro has no bash', {
  skip: SH === 'sh' && process.platform !== 'win32' ? false : 'needs a POSIX sh',
}, () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'wsl-nobash-'));
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  try {
    stub('whoami', 'echo tester');
    stub('grep', `echo "tester:x:1000:1000::/home/tester:${bin}/fish"`);
    stub('cut', 'IFS= read -r line; echo "${line##*:}"');
    stub('fish', `printf '%s\\n' "$0" "$@"`);
    const detector = resolveSpawnConfig(
      { shell: 'C:\\Windows\\System32\\wsl.exe', args: ['-d', 'Alpine'] },
      {
        platform: 'win32',
        env: { USERPROFILE: 'C:\\Users\\tester', DORMOUSE_SHELL_INTEGRATION_DIR: 'C:\\Dormouse\\shell-integration' },
        osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
        fsModule: integrationFsModule,
      },
    ).shellArgs.at(-1);
    // PATH holds only the stubs, so `command -v bash` finds nothing.
    const run = spawnSync('/bin/sh', ['-c', detector], { encoding: 'utf8', env: { PATH: bin } });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.stdout.trim().split('\n'), [`${bin}/fish`, '-l', '--init-command',
      'function __dormouse_tool_key --on-event fish_prompt; set -eg DOR_TOOL_KEY; end']);
  } finally {
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test('resolveSpawnConfig starts a WSL shell in its Linux directory, which Windows cannot resolve', () => {
  const runtime = {
    platform: 'win32',
    env: { USERPROFILE: 'C:\\Users\\tester', DORMOUSE_SHELL_INTEGRATION_DIR: 'C:\\Program Files\\Dormouse\\shell-integration' },
    osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
    fsModule: integrationFsModule,
  };
  const wsl = (cwd) => resolveSpawnConfig({ shell: 'C:\\Windows\\System32\\wsl.exe', args: ['-d', 'Ubuntu'], cwd }, runtime);
  const config = wsl('/home/me/projects/app');
  // Integration still recognizes the launch; the distro resolves the directory.
  assert.deepEqual(config.shellArgs.slice(0, 6), ['--cd', '/home/me/projects/app', '-d', 'Ubuntu', '-e', 'sh']);
  assert.equal(config.cwd, 'C:\\Users\\tester');
  assert.equal(config.cwdWarning, null);
  // A Windows directory is still the PTY's own, with no `--cd`.
  assert.equal(wsl(undefined).shellArgs[0], '-d');
  assert.equal(resolveSpawnConfig({ shell: 'C:\\Windows\\System32\\cmd.exe', cwd: '/home/me' }, runtime).shellArgs.includes('--cd'), false);
});

test('resolveSpawnConfig leaves a non-standard WSL invocation untouched', () => {
  const config = resolveSpawnConfig(
    { shell: 'C:\\Windows\\System32\\wsl.exe', args: ['-d', 'Ubuntu', '--', 'htop'] },
    {
      platform: 'win32',
      env: {
        USERPROFILE: 'C:\\Users\\tester',
        DORMOUSE_SHELL_INTEGRATION_DIR: 'C:\\Program Files\\Dormouse\\shell-integration',
      },
      osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
      fsModule: integrationFsModule,
    },
  );

  assert.deepEqual(config.shellArgs, ['-d', 'Ubuntu', '--', 'htop']);
});

test('resolveSpawnConfig leaves other shells untouched (keystroke fallback)', () => {
  const config = resolveSpawnConfig(undefined, {
    platform: 'linux',
    env: {
      SHELL: '/bin/ksh',
      HOME: '/home/tester',
      DORMOUSE_SHELL_INTEGRATION_DIR: '/opt/dormouse/shell-integration',
    },
    osModule: { homedir: () => '/home/tester', tmpdir: () => '/tmp/fallback' },
    fsModule: integrationFsModule,
  });

  assert.equal(config.env.ZDOTDIR, undefined);
  assert.deepEqual(config.shellArgs, ['-l']);
});

test('resolveSpawnConfig gives fish only a prompt handler that unsets a Tool launch key, whatever its args', () => {
  const handler = ['--init-command', 'function __dormouse_tool_key --on-event fish_prompt; set -eg DOR_TOOL_KEY; end'];
  for (const [args, shellArgs] of [[undefined, ['-l']], [['--interactive'], ['--interactive']]]) {
    const config = resolveSpawnConfig({ args }, {
      platform: 'linux',
      env: { SHELL: '/usr/bin/fish', HOME: '/home/tester', DORMOUSE_SHELL_INTEGRATION_DIR: '/opt/dormouse/shell-integration' },
      osModule: { homedir: () => '/home/tester', tmpdir: () => '/tmp/fallback' },
      fsModule: integrationFsModule,
    });
    assert.deepEqual(config.shellArgs, [...handler, ...shellArgs]);
  }
});

test('resolveSpawnConfig skips zsh integration when the scripts are not present', () => {
  const config = resolveSpawnConfig(undefined, {
    platform: 'linux',
    env: {
      SHELL: '/bin/zsh',
      HOME: '/home/tester',
      ZDOTDIR: '/home/tester/.config/zsh',
      DORMOUSE_SHELL_INTEGRATION_DIR: '/opt/dormouse/shell-integration',
    },
    osModule: { homedir: () => '/home/tester', tmpdir: () => '/tmp/fallback' },
    fsModule: { statSync() { throw new Error('ENOENT'); } },
  });

  // ZDOTDIR is left exactly as the user had it; no injection occurred.
  assert.equal(config.env.ZDOTDIR, '/home/tester/.config/zsh');
  assert.equal(config.env.USER_ZDOTDIR, undefined);
});

// ── detectAvailableShells ───────────────────────────────────────────────

// No other common shells exist on disk → just $SHELL.
const noOtherShellsFsModule = { statSync() { throw new Error('ENOENT'); } };

test('detectAvailableShells returns $SHELL on non-Windows', async () => {
  const shells = await detectAvailableShells({
    platform: 'linux',
    env: { SHELL: '/bin/zsh' },
    fsModule: noOtherShellsFsModule,
  });

  assert.deepEqual(shells, [{ name: 'zsh', path: '/bin/zsh', args: [] }]);
});

test('detectAvailableShells falls back to /bin/sh when $SHELL is unset', async () => {
  const shells = await detectAvailableShells({
    platform: 'darwin',
    env: {},
    fsModule: noOtherShellsFsModule,
  });

  assert.deepEqual(shells, [{ name: 'sh', path: '/bin/sh', args: [] }]);
});

test('detectAvailableShells also offers common shells that exist on disk, $SHELL first', async () => {
  const present = new Set(['/bin/zsh', '/bin/bash', '/bin/sh']);
  const shells = await detectAvailableShells({
    platform: 'darwin',
    env: { SHELL: '/bin/zsh' },
    fsModule: { statSync(p) { if (present.has(String(p))) return { isFile: () => true }; throw new Error('ENOENT'); } },
  });

  // $SHELL (zsh) leads; bash and sh follow; one entry per shell name.
  assert.deepEqual(shells, [
    { name: 'zsh', path: '/bin/zsh', args: [] },
    { name: 'bash', path: '/bin/bash', args: [] },
    { name: 'sh', path: '/bin/sh', args: [] },
  ]);
});

test('detectAvailableShells detects PowerShell and cmd on Windows', async () => {
  const existingFiles = new Set([
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    'C:\\Windows\\System32\\cmd.exe',
  ]);

  const shells = await detectAvailableShells({
    platform: 'win32',
    env: {
      SystemRoot: 'C:\\Windows',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    },
    fsModule: {
      statSync(p) {
        if (existingFiles.has(p)) return { isFile: () => true, isDirectory: () => false };
        throw new Error('ENOENT');
      },
      readdirSync() { throw new Error('ENOENT'); },
    },
  });

  assert.equal(shells.length, 2);
  assert.equal(shells[0].name, 'Windows PowerShell');
  assert.equal(shells[1].name, 'Command Prompt');
});

for (const [installed, chosen] of [[['6', '7', '7-preview'], '7'], [['7', '10'], '10'], [['7-preview'], '7-preview']]) {
  test(`detectAvailableShells offers PowerShell ${chosen} from ${installed.join(', ')}`, async () => {
    const root = 'C:\\Program Files\\PowerShell';
    const shells = await detectAvailableShells({
      platform: 'win32',
      env: { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' },
      fsModule: {
        statSync(p) {
          if (installed.some((ver) => p === `${root}\\${ver}\\pwsh.exe`)) return { isFile: () => true, isDirectory: () => false };
          throw new Error('ENOENT');
        },
        readdirSync(dir) {
          if (dir === root) return [...installed];
          throw new Error('ENOENT');
        },
      },
    });
    assert.deepEqual(shells.filter((s) => s.name === 'PowerShell').map((s) => s.path), [`${root}\\${chosen}\\pwsh.exe`]);
  });
}

test('detectAvailableShells detects Git Bash on Windows', async () => {
  const existingFiles = new Set([
    'C:\\Windows\\System32\\cmd.exe',
    'C:\\Program Files\\Git\\bin\\bash.exe',
  ]);

  const shells = await detectAvailableShells({
    platform: 'win32',
    env: {
      SystemRoot: 'C:\\Windows',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    },
    fsModule: {
      statSync(p) {
        if (existingFiles.has(p)) return { isFile: () => true, isDirectory: () => false };
        throw new Error('ENOENT');
      },
      readdirSync() { throw new Error('ENOENT'); },
    },
  });

  const gitBash = shells.find((s) => s.name === 'Git Bash');
  assert.ok(gitBash, 'Git Bash should be detected');
  assert.equal(gitBash.path, 'C:\\Program Files\\Git\\bin\\bash.exe');
  assert.deepEqual(gitBash.args, ['--login', '-i']);
});

test('detectAvailableShells detects WSL distros from the registry on Windows', async () => {
  const existingFiles = new Set([
    'C:\\Windows\\System32\\cmd.exe',
    'C:\\Windows\\System32\\wsl.exe',
  ]);

  const shells = await detectAvailableShells({
    platform: 'win32',
    env: {
      SystemRoot: 'C:\\Windows',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    },
    fsModule: {
      statSync(p) {
        if (existingFiles.has(p)) return { isFile: () => true, isDirectory: () => false };
        throw new Error('ENOENT');
      },
      readdirSync() { throw new Error('ENOENT'); },
    },
    execFile(file, args) {
      // `reg query ...\Lxss /s /v DistributionName` output shape.
      if (String(file).endsWith('reg.exe')) {
        return [
          'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{guid-1}',
          '    DistributionName    REG_SZ    Ubuntu',
          '',
          'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{guid-2}',
          '    DistributionName    REG_SZ    Debian',
          '',
          'End of search: 2 match(es) found.',
        ].join('\r\n');
      }
      throw new Error(`unexpected execFile: ${file} ${args}`);
    },
  });

  const ubuntu = shells.find((s) => s.name === 'Ubuntu');
  assert.ok(ubuntu, 'Ubuntu WSL should be detected');
  assert.equal(ubuntu.path, 'C:\\Windows\\System32\\wsl.exe');
  assert.deepEqual(ubuntu.args, ['-d', 'Ubuntu']);

  const debian = shells.find((s) => s.name === 'Debian');
  assert.ok(debian, 'Debian WSL should be detected');
});

test('detectAvailableShells omits WSL when no distros are registered', async () => {
  const shells = await detectAvailableShells({
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    fsModule: {
      statSync(p) {
        if (p === 'C:\\Windows\\System32\\wsl.exe' || p === 'C:\\Windows\\System32\\cmd.exe') {
          return { isFile: () => true, isDirectory: () => false };
        }
        throw new Error('ENOENT');
      },
      readdirSync() { throw new Error('ENOENT'); },
    },
    // reg.exe exits non-zero when the Lxss key is absent → execFile throws.
    execFile() { throw new Error('reg: key not found'); },
  });

  assert.equal(shells.find((s) => s.path.endsWith('wsl.exe')), undefined);
});

// ── Open-port discovery ──────────────────────────────────────────────────────

test('buildDescendantSet walks the process tree from the root', () => {
  // 100 → 200 → 400, 100 → 300; 999 is unrelated.
  const pairs = [
    [200, 100],
    [300, 100],
    [400, 200],
    [999, 1],
  ];
  const set = buildDescendantSet(pairs, 100);
  assert.deepEqual([...set].sort((a, b) => a - b), [100, 200, 300, 400]);
  assert.ok(!set.has(999));
});

test('buildDescendantSet tolerates cycles without looping forever', () => {
  const pairs = [[200, 100], [100, 200]];
  const set = buildDescendantSet(pairs, 100);
  assert.deepEqual([...set].sort((a, b) => a - b), [100, 200]);
});

test('parseProcStatPpid handles comm containing spaces and parens', () => {
  // comm = "(weird ) name)" — ppid is the second token after the final ')'.
  const content = '4242 (weird ) name) S 4200 4242 4242 0 -1 4194304 100 0';
  assert.equal(parseProcStatPpid(content), 4200);
});

test('parseProcStatPpid returns null on garbage', () => {
  assert.equal(parseProcStatPpid('no parens here'), null);
});

test('parsePsPairs parses pid/ppid columns', () => {
  const out = '  100   1\n  200 100\n 400  200\nheader junk\n';
  assert.deepEqual(parsePsPairs(out), [[100, 1], [200, 100], [400, 200]]);
  assert.deepEqual(parsePsPairs('  100   1 -zsh\n  200 100 /Applications/My App.app/x\n'), [[100, 1, '-zsh'], [200, 100, '/Applications/My App.app/x']]);
});

test('parseHexIpv4 decodes little-endian /proc address', () => {
  assert.equal(parseHexIpv4('0100007F'), '127.0.0.1'); // loopback
  assert.equal(parseHexIpv4('00000000'), '0.0.0.0');   // all interfaces
});

test('parseHexIpv6 decodes and compresses', () => {
  assert.equal(parseHexIpv6('00000000000000000000000000000000'), '::');  // any
  assert.equal(parseHexIpv6('00000000000000000000000001000000'), '::1'); // loopback
});

test('parseProcNetTcp keeps only LISTEN rows, with their owning pid', () => {
  const content = [
    '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
    '   0: 0100007F:1538 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 55501 1 ffff 100',
    '   1: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 55502 1 ffff 100',
    '   2: 0100007F:E07A AB07007F:1538 01 00000000:00000000 00:00000000 00000000  1000        0 55503 1 ffff 100',
  ].join('\n');
  const inodeToPid = new Map([['55501', 4242], ['55502', 4242], ['55503', 4242]]);
  const ports = parseProcNetTcp(content, 'IPv4', inodeToPid);
  // Row 2 is ESTABLISHED (st 01) so it is dropped; only the two LISTEN rows remain.
  assert.deepEqual(ports, [
    { protocol: 'tcp', family: 'IPv4', address: '127.0.0.1', port: 5432, pid: 4242 },
    { protocol: 'tcp', family: 'IPv4', address: '0.0.0.0', port: 8080, pid: 4242 },
  ]);
});

test('parseProcNetTcp leaves the pid of an untracked inode undefined', () => {
  const content = [
    'header',
    '   0: 0100007F:1538 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000  0 77777 1 ffff 100',
  ].join('\n');
  assert.deepEqual(parseProcNetTcp(content, 'IPv4', new Map()), [
    { protocol: 'tcp', family: 'IPv4', address: '127.0.0.1', port: 5432, pid: undefined },
  ]);
});

test('parseLsofListening parses *, IPv4, and bracketed IPv6 names', () => {
  const output = [
    'p4242',
    'cnode',
    'tIPv4',
    'n*:3000',
    'tIPv4',
    'n127.0.0.1:5432',
    'p4300',
    'cpython3',
    'tIPv6',
    'n[::1]:8080',
    'tIPv6',
    'n*:5173',
  ].join('\n');
  assert.deepEqual(parseLsofListening(output), [
    { protocol: 'tcp', family: 'IPv4', address: '0.0.0.0', port: 3000, pid: 4242, processName: 'node' },
    { protocol: 'tcp', family: 'IPv4', address: '127.0.0.1', port: 5432, pid: 4242, processName: 'node' },
    { protocol: 'tcp', family: 'IPv6', address: '::1', port: 8080, pid: 4300, processName: 'python3' },
    { protocol: 'tcp', family: 'IPv6', address: '::', port: 5173, pid: 4300, processName: 'python3' },
  ]);
});

test('parseNetTcpConnections keeps the owning pid and detects family', () => {
  const json = JSON.stringify([
    { LocalAddress: '0.0.0.0', LocalPort: 3000, OwningProcess: 4242 },
    { LocalAddress: '::', LocalPort: 8080, OwningProcess: 1 },
  ]);
  const ports = parseNetTcpConnections(json);
  assert.deepEqual(ports, [
    { protocol: 'tcp', family: 'IPv4', address: '0.0.0.0', port: 3000, pid: 4242 },
    { protocol: 'tcp', family: 'IPv6', address: '::', port: 8080, pid: 1 },
  ]);
});

test('parseNetTcpConnections accepts a single (non-array) JSON object', () => {
  const json = JSON.stringify({ LocalAddress: '0.0.0.0', LocalPort: 3000, OwningProcess: 4242 });
  const ports = parseNetTcpConnections(json);
  assert.equal(ports.length, 1);
  assert.equal(ports[0].port, 3000);
});

test('parseNetstatListening parses LISTENING TCP rows', () => {
  const output = [
    'Active Connections',
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    0.0.0.0:3000           0.0.0.0:0              LISTENING       4242',
    '  TCP    [::]:8080              [::]:0                 LISTENING       4242',
    '  TCP    127.0.0.1:54000        127.0.0.1:5432         ESTABLISHED     4242',
    '  TCP    0.0.0.0:9999           0.0.0.0:0              LISTENING       1',
  ].join('\n');
  const ports = parseNetstatListening(output);
  assert.deepEqual(ports, [
    { protocol: 'tcp', family: 'IPv4', address: '0.0.0.0', port: 3000, pid: 4242 },
    { protocol: 'tcp', family: 'IPv6', address: '::', port: 8080, pid: 4242 },
    { protocol: 'tcp', family: 'IPv4', address: '0.0.0.0', port: 9999, pid: 1 },
  ]);
});

test('the linux process table reads ppid from /proc/<pid>/stat', async () => {
  const procStat = {
    '100': '100 (zsh) S 1 100 100 0',
    '200': '200 (node) S 100 200 200 0',
    '400': '400 (esbuild) S 200 400 400 0',
    '999': '999 (other) S 1 999 999 0',
  };
  const fsModule = {
    readdirSync(p) {
      if (p === '/proc') return ['100', '200', '400', '999', 'cpuinfo'];
      throw new Error('ENOENT');
    },
    readFileSync(p) {
      const m = /^\/proc\/(\d+)\/stat$/.exec(p);
      if (m && procStat[m[1]]) return procStat[m[1]];
      throw new Error('ENOENT');
    },
  };
  const runtime = { platform: 'linux', fsModule };
  assert.equal(await shellHasWork(200, '/bin/zsh', runtime), true);
  assert.equal(await shellHasWork(400, '/bin/zsh', runtime), false);
  assert.equal(await shellHasWork(999, '/bin/zsh', runtime), false);
});

test('wildcard loopback selection excludes more-specific listeners before process filtering', () => {
  const wildcard = { protocol: 'tcp', family: 'IPv6', address: '::', port: 5173, pid: 200 };
  const ipv6 = { ...wildcard, address: '::1', pid: 999 };
  const ipv4 = { ...wildcard, family: 'IPv4', address: '127.0.0.1', pid: 998 };
  assert.equal(withConnectAddresses([wildcard])[0].connectAddress, '::1');
  assert.equal(withConnectAddresses([wildcard, ipv6])[0].connectAddress, '127.0.0.1');
  assert.equal(withConnectAddresses([wildcard, ipv6, ipv4])[0].connectAddress, null);
  assert.equal(withConnectAddresses([wildcard, ipv6, { ...ipv6, address: '::ffff:7f00:1' }])[0].connectAddress, null);
  assert.equal(withConnectAddresses([wildcard, ipv6, { ...ipv4, address: '0.0.0.0' }])[0].connectAddress, null);
  assert.equal(withConnectAddresses([wildcard, { ...ipv6, port: 6006 }])[0].connectAddress, '::1');
  assert.equal(withConnectAddresses([{ ...ipv4, address: '0.0.0.0', pid: 200 }, ipv4])[0].connectAddress, null);
});

test('macOS scan keeps the wildcard server distinct from an unrelated IPv6 localhost server', async () => {
  const execFile = (cmd, args) => {
    if (cmd === 'ps') return '100 1\n200 100\n999 1\n';
    assert.equal(cmd, 'lsof');
    assert.ok(!args.includes('-p'));
    return ['p200', 'cnode', 'tIPv6', 'n*:5173', 'p999', 'cpridm', 'tIPv6', 'n[::1]:5173'].join('\n');
  };
  const result = await getOpenPortsForPids([{ pid: 100 }], { platform: 'darwin', execFile });
  assert.deepEqual(result.get(100), [{
    protocol: 'tcp', family: 'IPv6', address: '::', port: 5173, pid: 200,
    processName: 'node', connectAddress: '127.0.0.1',
  }]);
});

test('Linux includes unowned socket-table rows when choosing a wildcard destination', async () => {
  const fsModule = {
    readdirSync: () => ['3'],
    readlinkSync: () => 'socket:[55501]',
    readFileSync(file) {
      if (file === '/proc/net/tcp') return 'header\n';
      if (file === '/proc/net/tcp6') return [
        'header',
        '0: 00000000000000000000000000000000:1435 0:0 0A 0 0 0 1000 0 55501',
        '1: 00000000000000000000000001000000:1435 0:0 0A 0 0 0 1000 0 99999',
      ].join('\n');
      if (file === '/proc/200/comm') return 'node';
      throw new Error('unexpected file');
    },
  };
  const ports = await getListeningPortsForPids([200], { platform: 'linux', fsModule });
  assert.equal(ports.length, 1);
  assert.equal(ports[0].pid, 200);
  assert.equal(ports[0].connectAddress, '127.0.0.1');
});

for (const fallback of [false, true]) test(`Windows checks unrelated listeners before filtering (netstat=${fallback})`, async () => {
  const execFile = (cmd) => {
    if (cmd === POWERSHELL) {
      if (fallback) throw new Error('cmdlet unavailable');
      return JSON.stringify([
        { LocalAddress: '::', LocalPort: 5173, OwningProcess: 200 },
        { LocalAddress: '::1', LocalPort: 5173, OwningProcess: 999 },
      ]);
    }
    assert.equal(cmd, NETSTAT);
    return 'TCP [::]:5173 [::]:0 LISTENING 200\nTCP [::1]:5173 [::]:0 LISTENING 999\n';
  };
  const ports = await getListeningPortsForPids([200], { platform: 'win32', env: WINDOWS_ENV, execFile });
  assert.equal(ports.length, 1);
  assert.equal(ports[0].pid, 200);
  assert.equal(ports[0].connectAddress, '127.0.0.1');
});

test('getListeningPortsForPids (linux) maps fd inodes to /proc/net/tcp ports', async () => {
  const fdLinks = {
    '/proc/200/fd/3': 'socket:[55501]',
    '/proc/200/fd/4': '/dev/null',
    '/proc/200/fd/5': 'socket:[55502]',
  };
  const tcp = [
    'header',
    '   0: 0100007F:1538 00000000:0000 0A 0 0 0  1000 0 55501 1 ffff 100',
    '   1: 00000000:1F90 00000000:0000 0A 0 0 0  1000 0 55502 1 ffff 100',
  ].join('\n');
  const fsModule = {
    readdirSync(p) {
      if (p === '/proc/200/fd') return ['3', '4', '5'];
      throw new Error('ENOENT');
    },
    readlinkSync(p) {
      if (fdLinks[p]) return fdLinks[p];
      throw new Error('ENOENT');
    },
    readFileSync(p) {
      if (p === '/proc/net/tcp') return tcp;
      if (p === '/proc/200/comm') return 'node\n';
      throw new Error('ENOENT'); // no tcp6
    },
  };
  const ports = await getListeningPortsForPids([200], { platform: 'linux', fsModule });
  assert.deepEqual(ports, [
    { protocol: 'tcp', family: 'IPv4', address: '127.0.0.1', port: 5432, pid: 200, processName: 'node' },
    { protocol: 'tcp', family: 'IPv4', address: '0.0.0.0', connectAddress: '127.0.0.1', port: 8080, pid: 200, processName: 'node' },
  ]);
});

test('getListeningPortsForPids (darwin) scans all listeners then filters to descendant pids', async () => {
  let capturedArgs;
  const execFile = (cmd, args) => {
    assert.equal(cmd, 'lsof');
    capturedArgs = args;
    return ['p4242', 'cnode', 'tIPv4', 'n*:3000'].join('\n');
  };
  const ports = await getListeningPortsForPids([100, 4242], { platform: 'darwin', execFile });
  assert.ok(capturedArgs.includes('-sTCP:LISTEN'));
  assert.ok(!capturedArgs.includes('-p'));
  assert.deepEqual(ports, [
    { protocol: 'tcp', family: 'IPv4', address: '0.0.0.0', connectAddress: '127.0.0.1', port: 3000, pid: 4242, processName: 'node' },
  ]);
});

test('getListeningPortsForPids (darwin) keeps the live pids when lsof exits non-zero over a dead one', async () => {
  // A batched scan covers every descendant of every terminal, so one child
  // exiting between `ps` and `lsof` is the common case, not the odd one; the
  // stdout lsof printed before its non-zero exit is the answer.
  const execFile = () => {
    const err = new Error('lsof exited 1');
    err.status = 1;
    err.stdout = ['p4242', 'cnode', 'tIPv4', 'n*:3000', ''].join('\n');
    throw err;
  };
  const ports = await getListeningPortsForPids([100, 4242, 999_999], { platform: 'darwin', execFile });
  assert.deepEqual(ports.map((p) => [p.pid, p.port]), [[4242, 3000]]);
});

// Windows helpers run by their absolute System32 path, never a bare name that
// Windows would look up in the working directory first.
const WINDOWS_ENV = { SystemRoot: 'D:\\Win' };
const POWERSHELL = 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const NETSTAT = 'D:\\Win\\System32\\netstat.exe';

/** What `WINDOWS_PORT_SCAN_SCRIPT` prints: each query's JSON behind its tag,
 *  and no line for one that failed (`undefined`). */
function windowsTables(processes, sockets) {
  return [
    processes === undefined ? null : `P${JSON.stringify(processes)}`,
    sockets === undefined ? null : `S${JSON.stringify(sockets)}`,
  ].filter((line) => line !== null).join('\r\n') + '\r\n';
}

test('getListeningPortsForPids (win32) prefers Get-NetTCPConnection', async () => {
  const execFile = (cmd, args) => {
    assert.equal(cmd, POWERSHELL);
    const script = args[args.length - 1];
    if (script.includes('Get-NetTCPConnection')) {
      return JSON.stringify([{ LocalAddress: '0.0.0.0', LocalPort: 3000, OwningProcess: 4242 }]);
    }
    throw new Error(`unexpected script: ${script}`);
  };
  const ports = await getListeningPortsForPids([4242], { platform: 'win32', env: WINDOWS_ENV, execFile }, new Map([[4242, 'node.exe']]));
  assert.deepEqual(ports, [
    { protocol: 'tcp', family: 'IPv4', address: '0.0.0.0', connectAddress: '127.0.0.1', port: 3000, pid: 4242, processName: 'node.exe' },
  ]);
});

test('getListeningPortsForPids (win32) falls back to netstat when the cmdlet fails', async () => {
  const execFile = (cmd, args) => {
    if (cmd === POWERSHELL) {
      throw new Error('Get-NetTCPConnection: not recognized');
    }
    if (cmd === NETSTAT) {
      return '  TCP    0.0.0.0:3000   0.0.0.0:0   LISTENING   4242\n';
    }
    throw new Error('unexpected');
  };
  const ports = await getListeningPortsForPids([4242], { platform: 'win32', env: WINDOWS_ENV, execFile });
  assert.deepEqual(ports, [
    { protocol: 'tcp', family: 'IPv4', address: '0.0.0.0', connectAddress: '127.0.0.1', port: 3000, pid: 4242, processName: undefined },
  ]);
});

test('Windows port subprocesses share the socket budget, including netstat fallback', async () => {
  let now = 0;
  const timeouts = [];
  const execFile = (cmd, args, options) => {
    timeouts.push(options.timeout);
    if (cmd === POWERSHELL) {
      assert.equal(args.at(-1), WINDOWS_PORT_SCAN_SCRIPT);
      now += OPEN_PORT_TIMEOUT_MS;
      // The process table answered; the cmdlet printed nothing.
      return windowsTables([{ ProcessId: 4242, ParentProcessId: 1, Name: 'node.exe' }], undefined);
    }
    assert.equal(cmd, NETSTAT);
    now += 500;
    return '  TCP    0.0.0.0:3000   0.0.0.0:0   LISTENING   4242\n';
  };
  const result = await getOpenPortsForPids([{ pid: 4242 }], { platform: 'win32', env: WINDOWS_ENV, execFile, now: () => now });
  const budget = OPEN_PORT_TIMEOUT_MS + openPortScanTimeoutMs(1);
  assert.deepEqual(timeouts, [budget, budget - OPEN_PORT_TIMEOUT_MS]);
  assert.equal(now, OPEN_PORT_TIMEOUT_MS + 500);
  assert.equal(result.get(4242)[0].processName, 'node.exe');
});

test('Windows does not start netstat after the socket deadline expires', async () => {
  let now = 0;
  const commands = [];
  const execFile = (cmd, args, options) => {
    commands.push(cmd);
    now += options.timeout;
    throw new Error('timed out');
  };
  assert.deepEqual(await getListeningPortsForPids([4242], {
    platform: 'win32', env: WINDOWS_ENV, execFile, now: () => now, scanTimeoutMs: 3100,
  }), []);
  assert.deepEqual(commands, [POWERSHELL]);
  assert.equal(now, 3100);
});

test('getOpenPortsForPids de-duplicates and sorts by port', async () => {
  // darwin path: lsof returns a duplicate (same family/addr/port) plus an
  // out-of-order pair to exercise sorting.
  const execFile = (cmd) => {
    if (cmd === 'ps') return '100 1\n200 100\n';
    if (cmd === 'lsof') {
      return [
        'p200', 'cnode', 'tIPv4', 'n*:8080',
        'tIPv4', 'n*:3000',
        'tIPv4', 'n*:8080', // duplicate
      ].join('\n');
    }
    throw new Error('unexpected');
  };
  const ports = (await getOpenPortsForPids([{ pid: 100 }], { platform: 'darwin', execFile })).get(100);
  assert.deepEqual(ports.map((p) => p.port), [3000, 8080]);
});

test('getOpenPortsForPids skips a non-integer pid', async () => {
  assert.equal((await getOpenPortsForPids([{ pid: undefined }], { platform: 'linux' })).size, 0);
});

test('getOpenPortsForPids answers per root pid from ONE process table and ONE socket scan', async () => {
  // Two terminals, each with a child serving a port. A listing that spans them
  // must not pay for a `ps` + `lsof` pair per terminal.
  const spawns = [];
  const execFile = (cmd, args, options) => {
    spawns.push(cmd);
    if (cmd === 'ps') return '100 1\n200 100\n300 1\n400 300\n';
    if (cmd === 'lsof') {
      assert.ok(!args.includes('-p'), 'competing listeners outside the requested trees must be visible');
      // The socket scan is budgeted for the batch, not for one terminal.
      assert.equal(options.timeout, openPortScanTimeoutMs(2));
      assert.equal(options.timeout, OPEN_PORT_TIMEOUT_MS + 2 * OPEN_PORT_TIMEOUT_PER_ID_MS);
      return [
        'p200', 'cnode', 'tIPv4', 'n*:3000',
        'p400', 'cnode', 'tIPv4', 'n*:5173',
      ].join('\n');
    }
    throw new Error(`unexpected spawn: ${cmd}`);
  };

  const ports = await getOpenPortsForPids([{ pid: 100 }, { pid: 300 }], { platform: 'darwin', execFile });

  assert.deepEqual(spawns, ['ps', 'lsof']);
  // Each root owns only what its own descendants opened.
  assert.deepEqual(ports.get(100).map((p) => p.port), [3000]);
  assert.deepEqual(ports.get(300).map((p) => p.port), [5173]);
});

test('getOpenPortsForPids (win32) follows Git Bash across MSYS execs and finds WSL listeners in the distro', async () => {
  const WSL = 'D:\\Win\\System32\\wsl.exe';
  const MSYS_PS = 'C:\\Git\\usr\\bin\\ps.exe';
  const roots = [
    { pid: 100, shell: 'C:\\Git\\bin\\bash.exe', surfaceId: 'surface:gb' },
    { pid: 500, shell: 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', surfaceId: 'surface:wsl' },
  ];
  const scripts = [];
  const execFile = (cmd, args) => {
    const script = args[args.length - 1];
    if (cmd === POWERSHELL) {
      return windowsTables([
        [100, 1, 'bash.exe'], [101, 100, 'bash.exe'],
        // `node` exec'd through winpty: its MSYS parent's Windows process is gone.
        [300, 299, 'winpty.exe'], [301, 300, 'winpty-agent.exe'], [302, 301, 'node.exe'],
        [500, 1, 'powershell.exe'], [501, 500, 'wsl.exe'],
        [900, 1, 'node.exe'],
      ].map(([ProcessId, ParentProcessId, Name]) => ({ ProcessId, ParentProcessId, Name })),
      [{ LocalAddress: '::', LocalPort: 3000, OwningProcess: 302 }, { LocalAddress: '::', LocalPort: 9000, OwningProcess: 900 }]);
    }
    if (cmd === MSYS_PS) {
      return [
        '      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND',
        '    14835       1   14835        101  cons0       4096 13:24:18 /usr/bin/bash',
        'I   14869   14835   14869        300  cons0       4096 13:24:37 /usr/bin/winpty',
      ].join('\n');
    }
    if (cmd === WSL && args[0] === '--list') return 'U\0b\0u\0n\0t\0u\0\r\0\n\0';
    if (cmd === WSL) {
      assert.deepEqual(args.slice(0, 4), ['-d', 'Ubuntu', '-e', 'sh']);
      scripts.push(script);
      return [
        '/proc/2609/environ:DORMOUSE_SURFACE_ID=surface:wsl',
        '@2609 python3',
        'lrwx------ 1 me me 64 Oct 21 13:24 3 -> socket:[55555]',
        '#tcp',
        '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
        '   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 55555 1 0 100 0 0 10 0',
        // Another Surface's listener in the same distro.
        '   1: 0100007F:1388 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 66666 1 0 100 0 0 10 0',
        '#tcp6',
        '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      ].join('\n');
    }
    throw new Error(`unexpected spawn: ${cmd} ${args.join(' ')}`);
  };
  const fsModule = { statSync: (file) => { if (file === MSYS_PS) return { isFile: () => true }; throw new Error('ENOENT'); } };

  const ports = await getOpenPortsForPids(roots, { platform: 'win32', env: WINDOWS_ENV, execFile, fsModule });

  assert.deepEqual(ports.get(100), [{ protocol: 'tcp', family: 'IPv6', address: '::', connectAddress: '::1', port: 3000, pid: 302, processName: 'node.exe' }]);
  assert.deepEqual(ports.get(500), [{ protocol: 'tcp', family: 'IPv4', address: '127.0.0.1', port: 8080, pid: 2609, processName: 'python3', wslDistro: 'Ubuntu' }]);
  // Only the Surface that runs wsl.exe is looked for in the distro.
  assert.equal(scripts.length, 1);
  assert.match(scripts[0], /DORMOUSE_SURFACE_ID=\(surface:wsl\)/);
});

test('getOpenPortsForPids (win32) starts PowerShell once, and neither extra read for a shell that needs none', async () => {
  const spawns = [];
  const execFile = (cmd) => {
    spawns.push(cmd);
    if (cmd === POWERSHELL) {
      return windowsTables([{ ProcessId: 100, ParentProcessId: 1, Name: 'cmd.exe' }, { ProcessId: 101, ParentProcessId: 100, Name: 'node.exe' }],
        { LocalAddress: '127.0.0.1', LocalPort: 3000, OwningProcess: 101 });
    }
    throw new Error(`unexpected spawn: ${cmd}`);
  };
  const ports = await getOpenPortsForPids([{ pid: 100, shell: 'D:\\Win\\System32\\cmd.exe', surfaceId: 'surface:1' }], {
    platform: 'win32', env: WINDOWS_ENV, execFile,
  });
  assert.deepEqual(spawns, [POWERSHELL]);
  assert.deepEqual(ports.get(100), [{ protocol: 'tcp', family: 'IPv4', address: '127.0.0.1', port: 3000, pid: 101, processName: 'node.exe' }]);
});

test('parseWindowsPortScan keeps each answer when the other query failed', () => {
  const processes = [{ ProcessId: 4242, ParentProcessId: 1, Name: 'node.exe' }];
  const socket = { LocalAddress: '::', LocalPort: 3000, OwningProcess: 4242 };
  assert.deepEqual(parseWindowsPortScan(windowsTables(processes, socket)), {
    pairs: [[4242, 1, 'node.exe']],
    sockets: [{ protocol: 'tcp', family: 'IPv6', address: '::', port: 3000, pid: 4242 }],
  });
  assert.deepEqual(parseWindowsPortScan(windowsTables(undefined, [socket])).pairs, null);
  assert.deepEqual(parseWindowsPortScan(windowsTables(processes, undefined)).sockets, null);
  // A tag with nothing behind it, as a query whose pipeline was empty prints.
  assert.deepEqual(parseWindowsPortScan('P\r\nS\r\n'), { pairs: null, sockets: null });
  assert.deepEqual(parseWindowsPortScan(''), { pairs: null, sockets: null });
});

test('getOpenPortsMany answers a key for every requested id, [] for one with no PTY', async () => {
  const events = [];
  const mgr = create((event, data) => events.push({ event, data }), {
    spawn() {
      return { pid: 999_002, onData() {}, onExit() {}, resize() {}, write() {}, kill() {} };
    },
  }, { replay: true });
  mgr.spawn('pane-a');

  await mgr.getOpenPortsMany(['pane-a', 'pane-gone'], 'req-2');

  const answer = events.find((e) => e.event === 'openPortsMany');
  assert.equal(answer.data.requestId, 'req-2');
  assert.deepEqual(Object.keys(answer.data.ports).sort(), ['pane-a', 'pane-gone']);
  // A pane with no live PTY is never scanned for.
  assert.deepEqual(answer.data.ports['pane-gone'], []);
});

test('pending port scans allow PTY I/O and discard a replaced PTY\'s result', async () => {
  const events = [];
  const writes = [];
  let finishScan, output;
  const manager = create((event, data) => events.push({ event, data }), {
    spawn() {
      return { pid: 42, onData(fn) { output = fn; }, onExit() {}, resize() {},
        write(data) { writes.push(data); }, kill() {} };
    },
  }, { scanPorts: () => new Promise((resolve) => { finishScan = resolve; }) });
  manager.spawn('pane');
  const scan = manager.getOpenPortsMany(['pane'], 'request');
  manager.write('pane', 'typed');
  output('echo');
  assert.deepEqual(writes, ['typed']);
  assert.ok(events.some(({ event, data }) => event === 'data' && data.data === 'echo'));
  manager.kill('pane');
  manager.spawn('pane'); // Same pid too: object identity must fence the answer.
  finishScan(new Map([[42, [{ port: 1234 }]]]));
  await scan;
  const answer = events.find(({ event }) => event === 'openPortsMany');
  assert.equal(answer.data.requestId, 'request');
  assert.deepEqual(answer.data.ports.pane, []);
  manager.killAll();
});

// The clamping arithmetic itself lives in lib/src/host/replay-buffer.ts and is
// tested there; what belongs here is the buffer accounting this file owns and
// hands it.
test('receivedChars counts everything ever received, past a replay-buffer trim', () => {
  const listeners = {};
  const reads = [];
  const fakePty = {
    pid: 1,
    onData(handler) { listeners.data = handler; },
    onExit(handler) { listeners.exit = handler; },
    resize() {}, write() {}, kill() {},
  };
  const sliceSince = (chunks, held, received, mark) => {
    reads.push({ buffered: chunks.join(''), held, received, mark });
    return 'sliced';
  };
  const mgr = create(() => {}, { spawn() { return fakePty; } }, { replay: true, sliceSince });
  mgr.spawn('pane-1');

  assert.equal(mgr.receivedChars('pane-1'), 0);
  const mark = mgr.receivedChars('pane-1');
  listeners.data('hello');
  assert.equal(mgr.receivedChars('pane-1'), 5);
  assert.equal(mgr.outputSince('pane-1', mark), 'sliced');
  assert.deepEqual(reads.at(-1), { buffered: 'hello', held: 5, received: 5, mark: 0 });

  // Overflow the 200k replay cap: the buffer trims, but the counter is the mark
  // space and must not move backwards — so what the slicer is handed is a held
  // length capped at 200k beside a received count that keeps climbing.
  const before = mgr.receivedChars('pane-1');
  for (let i = 0; i < 30; i++) listeners.data('x'.repeat(10_000));
  const after = mgr.receivedChars('pane-1');
  assert.equal(after, before + 300_000);
  mgr.outputSince('pane-1', before);
  assert.equal(reads.at(-1).held, 200_000);
  assert.equal(reads.at(-1).received, after);
  assert.equal(reads.at(-1).buffered.length, 200_000);

  // An unknown pane never reaches the slicer at all.
  const seen = reads.length;
  assert.equal(mgr.outputSince('unknown-pane', 0), '');
  assert.equal(mgr.receivedChars('unknown-pane'), 0);
  assert.equal(reads.length, seen);
});

test('each generation\'s splitter takes Tool messages out before the replay buffer or any data event', () => {
  const events = [];
  let output;
  let made = 0;
  // A stand-in for `createToolMessageSplitter`: a message is `<…>`, whole in one read.
  const splitOutput = () => { made += 1; return (read) => read.split(/(<[^>]*>)/).filter(Boolean).map((part) => part.startsWith('<') ? { tool: part.slice(1, -1) } : part); };
  const mgr = create((event, data) => events.push({ event, data }), {
    spawn() { return { pid: 1, onData(fn) { output = fn; }, onExit() {}, resize() {}, write() {}, kill() {} }; },
  }, { replay: true, splitOutput });
  mgr.spawn('pane-1');
  output('a<m1>b<m2>');
  mgr.list(['pane-1']);
  assert.deepEqual(events.filter(({ event }) => event !== 'list').map(({ event, data }) => [event, data.data ?? data.body]), [
    ['data', 'a'], ['tool', 'm1'], ['data', 'b'], ['tool', 'm2'], ['replay', 'ab'],
  ]);
  assert.equal(made, 1);
});

test('a replay-buffer trim never leaves the buffer starting inside a surrogate pair', () => {
  const events = [];
  let output;
  const mgr = create((event, data) => events.push({ event, data }), {
    spawn() { return { pid: 1, onData(fn) { output = fn; }, onExit() {}, resize() {}, write() {}, kill() {} }; },
  }, { replay: true });
  mgr.spawn('pane-1');
  // One code unit over the cap: the trim lands between the two halves of 🦀.
  output('\u{1F980}');
  output('x'.repeat(199_999));
  mgr.list(['pane-1']);
  const replay = events.find((e) => e.event === 'replay');
  assert.ok(replay.data.data.isWellFormed());
  assert.equal(replay.data.data, 'x'.repeat(199_999));
  assert.equal(mgr.receivedChars('pane-1'), 200_001);
});

test('liveIds names every unexited PTY, and nothing after it exits', () => {
  const listeners = {};
  const fakePty = (id) => ({
    pid: 1,
    onData() {}, onExit(handler) { listeners[id] = handler; },
    resize() {}, write() {}, kill() {},
  });
  let next = 'a';
  const mgr = create(() => {}, { spawn() { return fakePty(next); } }, { replay: true });
  next = 'a'; mgr.spawn('a');
  next = 'b'; mgr.spawn('b');
  assert.deepEqual(mgr.liveIds().sort(), ['a', 'b']);

  listeners.a({ exitCode: 0, signal: undefined });
  assert.deepEqual(mgr.liveIds(), ['b']);
});

test('outputSince returns nothing without a replay buffer', () => {
  const listeners = {};
  const fakePty = {
    pid: 1,
    onData(handler) { listeners.data = handler; },
    onExit() {}, resize() {}, write() {}, kill() {},
  };
  // No `replay`, and so no slicer either: nothing is buffered to answer from.
  const mgr = create(() => {}, { spawn() { return fakePty; } });
  mgr.spawn('pane-1');
  listeners.data('hello');
  assert.equal(mgr.receivedChars('pane-1'), 0);
  assert.equal(mgr.outputSince('pane-1', 0), '');
});

test('parseCwdsFromLsof keys every process block by its pid', () => {
  const output = ['p100', 'fcwd', 'n/', 'p4242', 'fcwd', 'n/home/tester/project', ''].join('\n');
  assert.deepEqual([...parseCwdsFromLsof(output)], [[100, '/'], [4242, '/home/tester/project']]);
});

test('getCwdsForPids resolves every pid in ONE lsof call', async () => {
  const calls = [];
  const cwds = await getCwdsForPids([4242, 4243], {
    platform: 'darwin',
    fsModule: { readlinkSync: () => { throw new Error('ENOENT'); } },
    execFile(file, args, options) {
      calls.push({ file, args, options });
      return [
        'p4242', 'fcwd', 'n/home/tester/one',
        'p4243', 'fcwd', 'n/home/tester/two',
        '',
      ].join('\n');
    },
  });

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['-a', '-d', 'cwd', '-p', '4242,4243', '-Fn']);
  assert.deepEqual(calls[0].options, { timeout: OPEN_PORT_TIMEOUT_MS });
  assert.deepEqual([...cwds], [[4242, '/home/tester/one'], [4243, '/home/tester/two']]);
});

test('getCwdsForPids keeps the live pids when lsof exits non-zero over a dead one', async () => {
  // `lsof -p live,dead` exits 1 and still prints the live block on stdout.
  const err = new Error('Command failed: lsof');
  err.status = 1;
  err.stdout = ['p4242', 'fcwd', 'n/home/tester/one', ''].join('\n');
  const cwds = await getCwdsForPids([4242, 4243], {
    platform: 'darwin',
    fsModule: { readlinkSync: () => { throw new Error('ENOENT'); } },
    execFile() { throw err; },
  });

  assert.deepEqual([...cwds], [[4242, '/home/tester/one']]);
});

test('getCwdsForPids survives an lsof failure with no stdout at all', async () => {
  const cwds = await getCwdsForPids([4242], {
    platform: 'darwin',
    fsModule: { readlinkSync: () => { throw new Error('ENOENT'); } },
    execFile() { throw new Error('spawn ENOENT'); },
  });

  assert.equal(cwds.size, 0);
});

test('getCwdsForPids reads /proc where it can and never spawns for those pids', async () => {
  let spawned = false;
  const cwds = await getCwdsForPids([7, 8], {
    platform: 'linux',
    fsModule: { readlinkSync: (p) => `/proc-cwd-for${p}` },
    execFile() { spawned = true; return ''; },
  });
  assert.equal(spawned, false);
  assert.deepEqual([...cwds], [[7, '/proc-cwd-for/proc/7/cwd'], [8, '/proc-cwd-for/proc/8/cwd']]);
});

test('getCwds answers a key for every requested id, null for one with no PTY', async () => {
  const events = [];
  const fakePty = () => ({
    pid: 999_001,
    onData() {}, onExit() {}, resize() {}, write() {}, kill() {},
  });
  const mgr = create((event, data) => events.push({ event, data }), {
    spawn() { return fakePty(); },
  }, { replay: true });
  mgr.spawn('pane-a');

  await mgr.getCwds(['pane-a', 'pane-gone'], 'req-1');

  const answer = events.find((e) => e.event === 'cwds');
  assert.equal(answer.data.requestId, 'req-1');
  assert.deepEqual(Object.keys(answer.data.cwds).sort(), ['pane-a', 'pane-gone']);
  // A pane with no live PTY is never scanned for.
  assert.equal(answer.data.cwds['pane-gone'], null);
});


test('setParentWindow hands node-pty the HWND bytes and never lets a refusal escape', (t) => {
  t.mock.method(console, 'error', () => {});
  const handles = [];
  const answers = { a: true, b: false, c: 'throw' };
  const mgr = create(() => {}, {
    spawn(shell, args, opts) {
      const id = opts.env.DORMOUSE_SURFACE_ID;
      const p = { pid: 1, onData() {}, onExit() {}, resize() {}, write() {}, kill() {} };
      // Absent, as on a node-pty without the API (or a Unix terminal stub).
      if (id === 'd') return p;
      return { ...p, setParentWindow(handle) {
        handles.push([id, [...handle]]);
        if (answers[id] === 'throw') throw new Error('hwnd must be a Buffer the size of an HWND');
        return answers[id];
      } };
    },
  });
  for (const id of ['a', 'b', 'c', 'd']) mgr.spawn(id);
  console.error.mock.resetCalls();

  mgr.setParentWindow(['a', 'b', 'c', 'd', 'gone'], '0a0b0c0d00000000');
  mgr.setParentWindow(['a'], 'not hex');
  mgr.setParentWindow(['a'], 'abc');

  assert.deepEqual(handles, [
    ['a', [10, 11, 12, 13, 0, 0, 0, 0]],
    ['b', [10, 11, 12, 13, 0, 0, 0, 0]],
    ['c', [10, 11, 12, 13, 0, 0, 0, 0]],
  ]);
  assert.equal(console.error.mock.callCount(), 2);
});

// --- Per-window list / replay / kill (docs/specs/standalone.md -> "Windows") ---

function fakePtyModule() {
  const listeners = new Map();
  const killed = [];
  /** Every pause, resume and kill, in order, as `[id, call]`. */
  const calls = [];
  return {
    listeners,
    killed,
    calls,
    module: {
      spawn(shell, args, opts) {
        const id = opts?.env?.DORMOUSE_SURFACE_ID;
        const handlers = {};
        listeners.set(id, handlers);
        return {
          pid: 100 + listeners.size,
          onData(handler) { handlers.data = handler; },
          onExit(handler) { handlers.exit = handler; },
          resize() {},
          write() {},
          pause() { calls.push([id, 'pause']); },
          resume() { calls.push([id, 'resume']); },
          kill(signal) { killed.push([id, signal]); calls.push([id, 'kill']); },
        };
      },
    },
  };
}

// Output flow control (docs/specs/transport.md -> "Output flow control"): the
// host decides; pty-core pauses the generation it names and makes sure a
// paused one still exits and still stops.
test('pause and resume reach the current generation once each', () => {
  const pty = fakePtyModule();
  const mgr = create(() => {}, pty.module, { processAlive: () => true });
  mgr.spawn('a');
  mgr.pause('a');
  mgr.pause('a');
  mgr.resume('a');
  mgr.resume('a');
  mgr.pause('gone');
  assert.deepEqual(pty.calls, [['a', 'pause'], ['a', 'resume']]);
  mgr.killAll();
});

test('a paused PTY whose process has gone is resumed, so node-pty reads its tail and reports the exit, and never paused again', async () => {
  const pty = fakePtyModule();
  let alive = true;
  const mgr = create(() => {}, pty.module, { processAlive: () => alive });
  mgr.spawn('a');
  mgr.pause('a');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(pty.calls, [['a', 'pause']]);
  alive = false;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(pty.calls, [['a', 'pause'], ['a', 'resume']]);
  mgr.pause('a');
  assert.deepEqual(pty.calls, [['a', 'pause'], ['a', 'resume']]);
  mgr.killAll();
});

test('each slice of paced input is reported as it is written, not when it was asked for', async () => {
  const pty = fakePtyModule();
  const written = [];
  const mgr = create(() => {}, pty.module, { onInputWritten: (id) => written.push([id, Date.now()]) });
  mgr.spawn('a');
  const asked = Date.now();
  await mgr.sendInput('a', [{ kind: 'text', data: 'x'.repeat(600) }]);
  // 600 bytes in runs of 256: three slices, 10 ms apart.
  assert.equal(written.length, 3);
  assert.ok(written[2][1] - asked >= 15, `the last slice reported ${written[2][1] - asked} ms after the write`);
  mgr.killAll();
});

test('every stop resumes a paused PTY first, since node-pty finishes its teardown by reading', () => {
  const pty = fakePtyModule();
  const mgr = create(() => {}, pty.module, { platform: 'linux', processAlive: () => true });
  mgr.spawn('a');
  mgr.pause('a');
  mgr.kill('a');
  // A spawn over a paused live generation stops the old one the same way;
  // the new one starts unpaused.
  mgr.spawn('b');
  mgr.pause('b');
  mgr.spawn('b');
  mgr.pause('b');
  assert.deepEqual(pty.calls, [
    ['a', 'pause'], ['a', 'resume'], ['a', 'kill'],
    ['b', 'pause'], ['b', 'resume'], ['b', 'kill'], ['b', 'pause'],
  ]);
  mgr.killAll();
});

test('list(ids) lists and replays only those ids, naming the window that asked', () => {
  const events = [];
  const pty = fakePtyModule();
  const mgr = create((event, data) => events.push({ event, data }), pty.module, { replay: true });
  mgr.spawn('a');
  mgr.spawn('b');
  pty.listeners.get('a').data('from a');
  pty.listeners.get('b').data('from b');

  events.length = 0;
  mgr.list(['a'], 'ws-2');

  assert.equal(events.length, 2);
  assert.equal(events[0].event, 'list');
  assert.equal(events[0].data.forWindow, 'ws-2');
  assert.deepEqual(events[0].data.ptys.map((entry) => entry.id), ['a']);
  assert.deepEqual(events[1], { event: 'replay', data: { id: 'a', data: 'from a', forWindow: 'ws-2' } });
});

// One window can have two collections outstanding — a boot and a Workspace
// arriving from another window — and every listener there sees every answer.
// The token is what tells them apart (docs/specs/transport.md -> "Reconnection").
test('list echoes the asking collector\'s token on the list and every replay', () => {
  const events = [];
  const pty = fakePtyModule();
  const mgr = create((event, data) => events.push({ event, data }), pty.module, { replay: true });
  mgr.spawn('a');
  pty.listeners.get('a').data('from a');

  events.length = 0;
  mgr.list(['a'], 'ws-2', 'init-7');
  assert.equal(events[0].data.requestId, 'init-7');
  assert.deepEqual(events[1], {
    event: 'replay',
    data: { id: 'a', data: 'from a', forWindow: 'ws-2', requestId: 'init-7' },
  });

  // A host with nothing to echo carries no field at all, which every adapter
  // that serves one webview relies on.
  events.length = 0;
  mgr.list(['a'], 'ws-2');
  assert.equal('requestId' in events[0].data, false);
  assert.equal('requestId' in events[1].data, false);
  events.length = 0;
  mgr.list(['a'], 'ws-2', null);
  assert.equal('requestId' in events[0].data, false);
});

test('list omitted is every PTY; list([]) is an empty list', () => {
  const events = [];
  const pty = fakePtyModule();
  const mgr = create((event, data) => events.push({ event, data }), pty.module, { replay: true });
  mgr.spawn('a');
  mgr.spawn('b');

  events.length = 0;
  mgr.list();
  assert.deepEqual(events[0].data.ptys.map((p) => p.id), ['a', 'b']);
  assert.equal('forWindow' in events[0].data, false);

  // "Omitted" means omitted, never "an empty list" — the same rule `interrupt`
  // carries. A caller forwarding a computed set that came out empty gets a
  // no-op, not every PTY in the process.
  events.length = 0;
  mgr.list([], 'ws-2');
  assert.deepEqual(events, [{ event: 'list', data: { ptys: [], forWindow: 'ws-2' } }]);
});

// The whole no-duplicate / no-loss argument for a Workspace transfer rests on
// this ordering: `onData` appends to the replay buffer synchronously before it
// emits, so a chunk the host suppressed the instant it saw the `data` event is
// already in the buffer the replay behind it is built from.
test('a chunk emitted just before list([id]) appears in the replay exactly once', () => {
  const events = [];
  const pty = fakePtyModule();
  let mgr;
  const mgrRef = () => mgr;
  mgr = create((event, data) => {
    events.push({ event, data });
    // The host, on seeing this chunk, reassigns ownership (suppressing further
    // output for this id) and immediately asks for the new owner's replay.
    if (event === 'data' && data.data === 'mid-transfer') mgrRef().list(['a'], 'ws-2');
  }, pty.module, { replay: true });
  mgr.spawn('a');
  pty.listeners.get('a').data('before\r\n');
  pty.listeners.get('a').data('mid-transfer');

  const replay = events.find((entry) => entry.event === 'replay');
  assert.ok(replay, 'the transfer asked for a replay');
  assert.equal(replay.data.data, 'before\r\nmid-transfer');
  // Exactly once: the chunk is in the replay, and it was emitted as `data`
  // exactly once — the host drops that copy, so the pane never renders it twice.
  assert.equal(events.filter((entry) => entry.event === 'data' && entry.data.data === 'mid-transfer').length, 1);
});

test('a live reload restores evicted input modes without changing the stream or a transfer', () => {
  const pty = fakePtyModule();
  const replays = [];
  const mgr = create((event, data) => {
    if (event === 'replay') replays.push(data.data);
  }, pty.module, {
    replay: true,
    sliceSince: (chunks, held, received, mark) => chunks.join('').slice(Math.max(0, held - (received - mark))),
  });
  mgr.spawn('a');
  const { data, exit } = pty.listeners.get('a');
  const modes = '\x1b[?2004h\x1b[>5u\x1b[?1004h';
  data(modes);
  const tail = 'x'.repeat(200_000);
  data(tail);
  const mark = mgr.receivedChars('a');
  assert.equal(mark, modes.length + tail.length);
  assert.equal(mgr.outputSince('a', 0), tail);
  mgr.list(['a']);
  assert.ok(replays.pop().endsWith(tail));
  mgr.list(['a']);
  const prefix = replays.pop().slice(0, -tail.length);
  assert.match(prefix, /\x1b\[>5u/);
  assert.match(prefix, /\x1b\[\?2004h/);
  assert.match(prefix, /\x1b\[\?1004h/);
  data('next');
  mgr.list(['a'], 'ws', 'transfer', { a: mark });
  assert.equal(replays.pop(), 'next');
  exit({ exitCode: 0 });
  mgr.list(['a']);
  assert.equal(replays.pop(), tail.slice(4) + 'next');
  mgr.spawn('a');
  pty.listeners.get('a').data('new shell');
  mgr.list(['a']);
  assert.equal(replays.pop(), 'new shell');
});

// A transfer's split point: everything a reader consumed before it saw the
// `marked` line is at or before the mark, and a replay since that mark is
// exactly the rest — so the two halves tile the stream with nothing lost and
// nothing twice, however the chunks fell around the request.
test('a mark is ordered in the stream and a since-mark replay is exactly the remainder', () => {
  const events = [];
  const pty = fakePtyModule();
  const sliceSince = (chunks, held, received, mark) => {
    const skip = Math.max(0, held - (received - mark));
    return chunks.join('').slice(skip);
  };
  const mgr = create((event, data) => { events.push({ event, data }); }, pty.module, { replay: true, sliceSince });
  mgr.spawn('a');
  pty.listeners.get('a').data('one');
  pty.listeners.get('a').data('two');
  mgr.mark(['a', 'gone'], 'req-1');
  pty.listeners.get('a').data('three');

  const order = events.map((entry) => entry.event === 'data' ? entry.data.data : entry.event);
  assert.deepEqual(order.slice(0, 5), ['one', 'two', 'marked', 'marked', 'three']);
  const marked = events.filter((entry) => entry.event === 'marked').map((entry) => entry.data);
  assert.deepEqual(marked, [{ id: 'a', mark: 6, requestId: 'req-1' }, { id: 'gone', mark: 0, requestId: 'req-1' }]);

  mgr.list(['a'], 'ws-2', 'init-1', { a: 6 });
  const replay = events.filter((entry) => entry.event === 'replay').at(-1);
  assert.deepEqual(replay.data, { id: 'a', data: 'three', forWindow: 'ws-2', requestId: 'init-1' });
  // An unmarked id in the same request still gets its whole buffer.
  mgr.list(['a'], 'ws-2', 'init-2', {});
  assert.equal(events.filter((entry) => entry.event === 'replay').at(-1).data.data, 'onetwothree');
});

test('a window\'s own ids list and replay its exited buffers; discovery does not', () => {
  const events = [];
  const pty = fakePtyModule();
  const mgr = create((event, data) => events.push({ event, data }), pty.module, {
    replay: true,
    sliceSince: (chunks, held, received, mark) => chunks.join('').slice(Math.max(0, held - (received - mark))),
  });
  mgr.spawn('a');
  pty.listeners.get('a').data('before');
  mgr.mark(['a'], 'mark-1');
  pty.listeners.get('a').data('after');
  pty.listeners.get('a').exit({ exitCode: 7 });
  assert.equal(mgr.shellOf('a'), undefined);
  events.length = 0;
  mgr.list(undefined, 'main', 'discovery');
  assert.deepEqual(events[0].data.ptys, []);
  assert.equal(events.length, 1);
  events.length = 0;
  mgr.list(['a'], 'main', 'handback-1', { a: 6 });
  assert.deepEqual(events[0].data.ptys.map(({ id, alive, exitCode }) => ({ id, alive, exitCode })), [{ id: 'a', alive: false, exitCode: 7 }]);
  assert.deepEqual(events[1], { event: 'replay', data: { id: 'a', data: 'after', forWindow: 'main', requestId: 'handback-1' } });
  // A reload's boot names the window's ids with no marks: the whole buffer.
  events.length = 0;
  mgr.list(['a'], 'main', 'boot');
  assert.deepEqual(events[0].data.ptys.map(({ id, alive, exitCode }) => ({ id, alive, exitCode })), [{ id: 'a', alive: false, exitCode: 7 }]);
  assert.deepEqual(events[1], { event: 'replay', data: { id: 'a', data: 'beforeafter', forWindow: 'main', requestId: 'boot' } });
  mgr.kill('a');
  events.length = 0;
  mgr.list(['a'], 'main', 'after-kill', { a: 6 });
  assert.deepEqual(events[0].data.ptys, []);
  assert.equal(events.length, 1);
});

for (const platform of ['linux', 'win32']) test(`gracefulKill targets only the named PTYs (${platform})`, async () => {
  const events = [];
  const pty = fakePtyModule();
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const mgr = create((event, data) => {
    events.push({ event, data });
    if (event === 'gracefulKillDone') resolveDone();
  }, pty.module, { platform, replay: true });
  mgr.spawn('a');
  mgr.spawn('b');

  mgr.gracefulKill(['a'], 1, 'req-1');
  await done;

  assert.deepEqual(pty.killed, platform === 'win32' ? [['a', undefined]] : [['a', undefined], ['a', 'SIGKILL']]);
  assert.deepEqual(events.at(-1), { event: 'gracefulKillDone', data: { requestId: 'req-1' } });
});

test('Windows cleanup closes each PTY once, including a replacement under the same id', async () => {
  const pty = fakePtyModule();
  let resolveDone;
  const done = new Promise(resolve => { resolveDone = resolve; });
  const mgr = create(event => { if (event === 'gracefulKillDone') resolveDone(); }, pty.module, { platform: 'win32' });
  mgr.spawn('a');
  mgr.spawn('b');
  mgr.gracefulKill(['a'], 1);
  mgr.kill('a');
  mgr.spawn('a');
  mgr.killAll();
  await done;
  assert.deepEqual(pty.killed, [['a', undefined], ['b', undefined], ['a', undefined]]);
});

test('gracefulKill([]) kills nothing and still answers', async () => {
  const pty = fakePtyModule();
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const mgr = create((event) => { if (event === 'gracefulKillDone') resolveDone(); }, pty.module);
  mgr.spawn('a');
  mgr.gracefulKill([], 1, 'req-1');
  await done;
  assert.deepEqual(pty.killed, []);
});

// A killed generation's exit lands after the kill; once a reaped Tool respawns
// under the id it would end the new Session (docs/specs/dor-tool.md -> Reaping).
test('a generation replaced under its id never reports its exit; a killed one does', () => {
  const events = [];
  const pty = fakePtyModule();
  const mgr = create((event, data) => events.push({ event, data }), pty.module);
  mgr.spawn('a');
  mgr.kill('a');
  pty.listeners.get('a').exit({ exitCode: 1 });
  assert.deepEqual(events.filter((e) => e.event === 'exit').map((e) => e.data.exitCode), [1]);
  events.length = 0;
  mgr.spawn('a');
  const killedGeneration = pty.listeners.get('a');
  mgr.kill('a');
  mgr.spawn('a');
  killedGeneration.exit({ exitCode: 0 });
  assert.deepEqual(events.filter((e) => e.event === 'exit'), []);
  assert.notEqual(mgr.shellOf('a'), undefined);
  pty.listeners.get('a').exit({ exitCode: 3 });
  assert.deepEqual(events.filter((e) => e.event === 'exit').map((e) => e.data.exitCode), [3]);
});

// A spawn over a live generation (a cold restore after a silent host) must not
// stream two shells into one Session, nor leak the one it displaced.
test('PTY owner streams only the current generation and stops the one a spawn displaced', () => {
  const sent = [];
  const generations = [];
  const mgr = create((type, msg) => sent.push([type, msg]), {
    spawn() {
      const generation = { number: generations.length + 1, onData: null, kills: [] };
      generations.push(generation);
      return {
        pid: generation.number,
        onData(handler) { generation.onData = handler; },
        onExit() {},
        resize() {},
        write() {},
        kill(signal) { generation.kills.push(signal); },
      };
    },
  }, { platform: 'darwin' });
  mgr.spawn('pane-1');
  mgr.spawn('pane-1');
  generations[0].onData('old shell');
  generations[1].onData('new shell');
  assert.deepEqual(sent.filter(([type]) => type === 'data').map(([, msg]) => msg.data), ['new shell']);
  // `kill()` with no argument is node-pty's SIGHUP, which an interactive shell
  // honours (it ignores SIGTERM).
  assert.deepEqual(generations[0].kills, [undefined]);
  assert.deepEqual(generations[1].kills, []);
  mgr.killAll();
});

// A failed spawn over a live generation (cmd's replacement in place, its
// configured shell gone) stops that generation: every layer above already
// retired it, so it must not run on unread. Its own exit ends the Session.
test('a spawn that fails over a live generation stops it, and its own exit reports', () => {
  const sent = [];
  let fails = false;
  const generations = [];
  const mgr = create((type, msg) => sent.push([type, msg]), {
    spawn() {
      if (fails) throw new Error('spawn ENOENT');
      const generation = { onExit: null, kills: [] };
      generations.push(generation);
      return {
        pid: generations.length,
        onData() {},
        onExit(handler) { generation.onExit = handler; },
        resize() {},
        write() {},
        kill(signal) { generation.kills.push(signal); },
      };
    },
  }, { platform: 'darwin' });
  mgr.spawn('pane-1');
  fails = true;
  mgr.spawn('pane-1');
  mgr.spawn('pane-2');
  assert.deepEqual(generations[0].kills, [undefined]);
  assert.equal(mgr.shellOf('pane-1'), undefined);
  assert.deepEqual(sent.filter(([type]) => type === 'exit').map(([, msg]) => msg.id), ['pane-2']);
  generations[0].onExit({ exitCode: 0, signal: 1 });
  assert.deepEqual(sent.filter(([type]) => type === 'exit').map(([, msg]) => [msg.id, msg.signal]), [['pane-2', undefined], ['pane-1', 1]]);
  mgr.killAll();
});

test('send receipt waits for the final PTY write and keeps batches together', async t => {
  const { mgr, writes } = ptyHarness(t);
  let delivered = false;
  const first = mgr.sendInput('pane-1', [{ kind: 'text', data: 'x'.repeat(300) }, { kind: 'key', data: '\r' }]).then(() => { delivered = true; });
  const second = mgr.sendInput('pane-1', [{ kind: 'text', data: 'next' }]);
  mgr.write('pane-1', 'human');
  await Promise.resolve();
  assert.equal(delivered, false);
  assert.deepEqual(writes, ['x'.repeat(256)]);
  t.mock.timers.tick(10);
  t.mock.timers.tick(99);
  assert.equal(delivered, false);
  t.mock.timers.tick(1);
  await first;
  assert.deepEqual(writes, ['x'.repeat(256), 'x'.repeat(44), '\r']);
  t.mock.timers.tick(10);
  await second;
  assert.deepEqual(writes.slice(-2), ['next', 'human']);
});

test('named Tab settles as a key while a literal tab stays text', async t => {
  const { mgr, writes } = ptyHarness(t);
  const sent = mgr.sendInput('pane-1', [{ kind: 'text', data: 'a\t' }, { kind: 'key', data: '\t' }]);
  assert.deepEqual(writes, ['a\t']);
  t.mock.timers.tick(99);
  assert.deepEqual(writes, ['a\t']);
  t.mock.timers.tick(1);
  await sent;
  assert.deepEqual(writes, ['a\t', '\t']);
});

for (const retire of ['exit', 'kill', 'killAll', 'replace', 'interrupt', 'typed ^C', 'dor send --key ctrl-c', 'write failure']) {
  test(`pending send input fails after partial delivery on ${retire}`, async (t) => {
    const { mgr, writes, exits, dead } = ptyHarness(t);
    const sent = mgr.sendInput('pane-1', [{ kind: 'text', data: 'c'.repeat(300) }, { kind: 'key', data: '\r' }]);
    const rejected = assert.rejects(sent, /cancelled.*some input may have been delivered/);
    if (retire === 'exit') exits[0]({ exitCode: 0 });
    else if (retire === 'replace') mgr.spawn('pane-1');
    else if (retire === 'interrupt') mgr.interrupt(['pane-1']);
    else if (retire === 'typed ^C') mgr.write('pane-1', '\x03');
    else if (retire === 'dor send --key ctrl-c') await mgr.sendInput('pane-1', [{ kind: 'key', data: '\x03' }]);
    else if (retire === 'write failure') dead.add(1);
    else mgr[retire]('pane-1');
    t.mock.timers.tick(1000);
    if (retire === 'replace') await mgr.sendInput('pane-1', [{ kind: 'key', data: '\r' }]);
    assert.deepEqual(writes, [
      'c'.repeat(256),
      ...(retire.includes('^C') || retire.includes('ctrl-c') || retire === 'interrupt' ? ['\x03'] : []),
      ...(retire === 'replace' ? ['2:\r'] : []),
    ]);
    await rejected;
  });
}

test('ctrl-c inside a batch remains ordered and does not cancel its tail', async t => {
  const { mgr, writes } = ptyHarness(t);
  const sent = mgr.sendInput('pane-1', [{ kind: 'text', data: 'hello' }, { kind: 'key', data: '\x03' }, { kind: 'text', data: 'after' }]);
  t.mock.timers.tick(100);
  t.mock.timers.tick(10);
  await sent;
  assert.deepEqual(writes, ['hello', '\x03', 'after']);
});

test('invalid send batches and missing PTYs fail before writing', async t => {
  const { mgr, writes } = ptyHarness(t);
  await assert.rejects(mgr.sendInput('pane-1', [{ kind: 'text', data: 'first' }, { kind: 'invalid', data: 'last' }]), /invalid/);
  await assert.rejects(mgr.sendInput('absent', [{ kind: 'text', data: 'first' }]), /not running/);
  assert.deepEqual(writes, []);
});

test('disconnect cancels only its own remaining batch, including a cancellation arriving first', async t => {
  const { mgr, writes } = ptyHarness(t);
  const first = mgr.sendInput('pane-1', [{ kind: 'text', data: 'a'.repeat(300) }], 'first');
  const cancelled = assert.rejects(first, /cancelled/);
  const second = mgr.sendInput('pane-1', [{ kind: 'text', data: 'second' }], 'second');
  mgr.write('pane-1', 'human');
  mgr.cancelSendInput('pane-1', 'first');
  t.mock.timers.tick(10);
  await Promise.all([cancelled, second]);
  assert.deepEqual(writes, ['a'.repeat(256), 'second', 'human']);
  mgr.cancelSendInput('pane-1', 'before');
  await assert.rejects(mgr.sendInput('pane-1', [{ kind: 'text', data: 'never' }], 'before'), /cancelled before/);
  assert.equal(writes.includes('never'), false);
});

test('resolveSpawnConfig hands the spawn\'s shell nonce to an integrated shell alone, never an inherited one', () => {
  const NONCE = 'n0nce_of-twenty-two-chars';
  const runtime = (shell, extra = {}) => ({
    platform: 'linux',
    env: { SHELL: shell, HOME: '/home/tester', DORMOUSE_SHELL_INTEGRATION_DIR: '/opt/dormouse/shell-integration', DORMOUSE_SHELL_NONCE: 'inherited_from-a-parent-pane', ...extra },
    osModule: { homedir: () => '/home/tester', tmpdir: () => '/tmp/fallback' },
    fsModule: integrationFsModule,
  });
  for (const shell of ['/bin/zsh', '/bin/bash', '/usr/bin/pwsh']) {
    assert.equal(resolveSpawnConfig({ shellNonce: NONCE }, runtime(shell)).env.DORMOUSE_SHELL_NONCE, NONCE, shell);
    assert.equal(resolveSpawnConfig(undefined, runtime(shell)).env.DORMOUSE_SHELL_NONCE, undefined, shell);
  }
  // A shell Dormouse does not integrate signs nothing; nor does a malformed nonce reach a script.
  assert.equal(resolveSpawnConfig({ shellNonce: NONCE }, runtime('/usr/bin/fish')).env.DORMOUSE_SHELL_NONCE, undefined);
  assert.equal(resolveSpawnConfig({ shellNonce: 'a b$(x)' }, runtime('/bin/bash')).env.DORMOUSE_SHELL_NONCE, undefined);
});

test('resolveSpawnConfig carries the shell nonce through the WSL detector to bash alone', () => {
  const config = resolveSpawnConfig(
    { shell: 'C:\\Windows\\System32\\wsl.exe', args: ['-d', 'Ubuntu'], shellNonce: 'n0nce_of-twenty-two-chars' },
    {
      platform: 'win32',
      env: { USERPROFILE: 'C:\\Users\\tester', DORMOUSE_SHELL_INTEGRATION_DIR: 'C:\\Dormouse\\shell-integration' },
      osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
      fsModule: integrationFsModule,
    },
  );
  const detector = config.shellArgs.at(-1);
  assert.match(detector, /then export DORMOUSE_SHELL_NONCE=n0nce_of-twenty-two-chars; exec bash --init-file /);
  assert.equal(config.env.DORMOUSE_SHELL_NONCE, undefined);
});

test('resolveSpawnConfig stops a Windows pane running a program from its working directory by bare name', () => {
  for (const shell of ['C:\\Windows\\System32\\cmd.exe', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe']) {
    const config = resolveSpawnConfig({ shell }, {
      platform: 'win32',
      env: { USERPROFILE: 'C:\\Users\\tester' },
      osModule: { homedir: () => 'C:\\Users\\tester', tmpdir: () => 'C:\\Temp' },
      fsModule: integrationFsModule,
    });
    assert.equal(config.env.NoDefaultCurrentDirectoryInExePath, '1', shell);
  }
  const posix = resolveSpawnConfig(undefined, { platform: 'darwin', env: { SHELL: '/bin/zsh', HOME: '/Users/t' }, osModule: { homedir: () => '/Users/t', tmpdir: () => '/tmp' }, fsModule: integrationFsModule });
  assert.equal(posix.env.NoDefaultCurrentDirectoryInExePath, undefined);
});

test('the removed-directory notice is kept in the replay a reconnecting webview reads', () => {
  const events = [];
  const mgr = create((event, data) => events.push({ event, data }), {
    spawn() { return { pid: 1, onData() {}, onExit() {}, resize() {}, write() {}, kill() {} }; },
  }, { replay: true, platform: 'linux' });
  const missing = path.join(__dirname, 'no-such-directory-for-this-test');
  mgr.spawn('pane-1', { cwd: missing });
  const notice = `\r\nunable to restore because directory ${missing} was removed\r\n`;
  assert.deepEqual(events.filter((e) => e.event === 'data').map((e) => e.data.data), [notice]);
  mgr.list(['pane-1']);
  assert.equal(events.find((e) => e.event === 'replay').data.data, notice);
  assert.equal(mgr.receivedChars('pane-1'), notice.length);
});

// libuv's pool runs a write when a worker frees, which on a loaded machine is
// after the terminal it was for has closed and the next one has opened on the
// same fd number (#2366). Held here, a write in the pool must reach nothing.
test('a write still in the pool when a POSIX terminal closes never reaches the fd its master leaves', {
  skip: process.platform === 'win32', timeout: 10_000,
}, async (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const nodePty = require('node-pty');
  let master;
  const write = fs.write;
  t.mock.method(fs, 'write', (fd, ...rest) => (fd === master ? setTimeout(() => write(fd, ...rest), 200) : write(fd, ...rest)));
  let exited;
  const exit = new Promise((resolve) => { exited = resolve; });
  const mgr = create((event) => { if (event === 'exit') exited(); }, {
    spawn: (...args) => { const p = nodePty.spawn(...args); master = p.fd; return p; },
  });
  t.after(() => mgr.killAll());
  mgr.spawn('pane-1', { shell: '/bin/sleep', args: ['30'] });
  mgr.write('pane-1', 'typed into pane-1\r');
  mgr.kill('pane-1');
  await exit;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormouse-fd-'));
  const file = path.join(dir, 'next');
  // Opened until one takes the closed master's number.
  const opened = [];
  try {
    do opened.push(fs.openSync(file, 'w')); while (opened.at(-1) < master);
    assert.equal(opened.at(-1), master);
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(fs.readFileSync(file, 'utf8'), '');
  } finally {
    for (const fd of opened) fs.closeSync(fd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('findAgentProcess finds the outermost agent beneath a shell, by executable name, in either platform table', async () => {
  // zsh 100 -> claude 200 -> codex 300 (Claude's Codex plugin); zsh 101 -> node 201.
  const ps = [
    '  100     1 -zsh',
    '  200   100 /Users/me/.local/bin/claude',
    '  300   200 codex',
    '  101     1 /bin/zsh',
    '  201   101 /Program Files/node',
  ].join('\n');
  const darwin = await readProcessTable({ platform: 'darwin', execFile: async () => ps });
  assert.deepEqual(findAgentProcess(darwin, 100, ['claude']), { pid: 200, command: 'claude' });
  assert.deepEqual(findAgentProcess(darwin, 100, ['codex']), { pid: 300, command: 'codex' });
  assert.equal(findAgentProcess(darwin, 101, ['claude']), null);

  const stat = { 100: '100 (zsh) S 1', 200: '200 (claude) S 100', 300: '300 (codex) S 200' };
  const fsModule = {
    readdirSync: () => Object.keys(stat),
    readFileSync(p) {
      const m = /^\/proc\/(\d+)\/stat$/.exec(p);
      if (!m || !stat[m[1]]) throw new Error('ENOENT');
      return stat[m[1]];
    },
  };
  assert.deepEqual(findAgentProcess(await readProcessTable({ platform: 'linux', fsModule }), 100, ['codex', 'claude']), { pid: 200, command: 'claude' });
  assert.equal(await readProcessTable({ platform: 'darwin', execFile: async () => { throw new Error('ps failed'); } }), null);
});

test('findAgentProcess follows Git Bash across the MSYS exec of a shell-script shim', () => {
  // Git for Windows 2.56.1, 2026-12-30: one pane ran npm's `claude` shim, whose
  // `sh` replaced the forked bash (26452) and so has no parent; another pane ran
  // `claude.exe` itself, beneath a bash that waits for it.
  const table = [
    [23896, 20740, 'node.exe'],
    [23624, 23896, 'bash.exe'], [26368, 23624, 'bash.exe'],
    [30144, 16420, 'claude.exe'], [16420, 16680, 'claude.exe'], [16680, 26452, 'sh.exe'],
    [24304, 23896, 'bash.exe'], [23492, 24304, 'bash.exe'], [21168, 23492, 'bash.exe'], [27060, 21168, 'claude.exe'],
  ];
  const msysRows = parseMsysPs([
    '      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND',
    '     1986    1925    1986      27060  cons0       4096 12:38:29 /c/Users/me/.local/bin/claude',
    '     2216    2062    2216      16420  cons2       4096 12:39:38 /c/Users/me/.local/bin/claude',
    '     1925       1    1925      23492  cons0       4096 12:38:18 /usr/bin/bash',
    '     2062       1    2062      26368  cons2       4096 12:39:09 /usr/bin/bash',
  ].join('\r\n'));
  assert.equal(findAgentProcess(table, 23624, ['claude']), null);
  // The outer process, not the helper it runs, nor another pane's.
  assert.deepEqual(findAgentProcess(table, 23624, ['claude'], msysRows), { pid: 16420, command: 'claude' });
  assert.equal(findAgentProcess(table, 23624, ['codex'], msysRows), null);
  assert.deepEqual(findAgentProcess(table, 24304, ['claude']), { pid: 27060, command: 'claude' });
});
