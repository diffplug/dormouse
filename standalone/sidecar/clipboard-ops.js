const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { powerShellLiteral, windowsPowerShellPath, windowsSystemPath } = require('./windows-system');

const rawExecFileP = promisify(execFile);

// Always spawn helper CLIs (powershell, clip, pbpaste, xclip, ...) with the
// console window hidden. On Windows the sidecar runs as a windowless GUI child,
// so spawning a console subprocess without CREATE_NO_WINDOW allocates a fresh
// console window that flickers on screen and steals focus — several per paste,
// since doPaste reads file paths and text concurrently, then the image.
// windowsHide maps to CREATE_NO_WINDOW in libuv and is a harmless no-op on
// macOS/Linux.
function execFileP(cmd, args, options) {
  return rawExecFileP(cmd, args, { ...options, windowsHide: true });
}

const MAX_BUFFER = 16 * 1024 * 1024;

/**
 * Run `script` in Windows PowerShell, by its absolute path (`windowsPowerShellPath`). Its stdout
 * is switched to UTF-8: in the console's OEM code page `é` arrives as a byte that is not UTF-8 and
 * CJK as `?`.
 */
function runPowerShell(script, runtime) {
  const exec = runtime.exec || execFileP;
  return exec(
    windowsPowerShellPath(runtime.env || process.env),
    ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`],
    { maxBuffer: MAX_BUFFER },
  );
}

/** A Linux clipboard's `[cmd, args]` attempts: the Wayland tool first under
 *  Wayland, else the X11 one. */
function linuxAttempts(runtime, wayland, x11) {
  return (runtime.env || process.env).WAYLAND_DISPLAY ? [wayland, x11] : [x11, wayland];
}

// Each format decides when a read is usable, including writing the PNG.
async function readLinux(runtime, wayland, x11, read, empty) {
  for (const [cmd, args] of linuxAttempts(runtime, ['wl-paste', wayland], ['xclip', ['-selection', 'clipboard', ...x11]])) {
    try {
      const result = await read(cmd, args);
      if (result) return result;
    } catch {}
  }
  return empty;
}

function splitNonEmptyLines(stdout) {
  return stdout.split(/\r?\n/).filter((s) => s.length > 0);
}

const MAC_FILE_PATHS_SCRIPT = [
  'use framework "AppKit"',
  'use framework "Foundation"',
  'use scripting additions',
  'try',
  '  set pb to current application\'s NSPasteboard\'s generalPasteboard()',
  '  set urls to pb\'s readObjectsForClasses:{current application\'s NSURL} options:(missing value)',
  '  if urls is missing value then return ""',
  '  set AppleScript\'s text item delimiters to linefeed',
  '  set path_list to {}',
  '  repeat with u in urls',
  '    if (u\'s isFileURL()) as boolean then',
  '      set end of path_list to (u\'s |path|() as text)',
  '    end if',
  '  end repeat',
  '  if (count of path_list) > 0 then return path_list as text',
  'end try',
  'return ""',
].join('\n');

/** Lists the pasteboard's types without loading AppKit: about 70 ms against
 *  the bridge's 180, and every text paste waits for the file-path read. */
const MAC_CLIPBOARD_TYPES_SCRIPT = 'clipboard info';

function parseUriList(stdout) {
  const paths = [];
  for (const line of stdout.split(/\r?\n/)) {
    const uri = line.trim();
    if (!uri.startsWith('file://') || uri === 'file://') continue;
    try { paths.push(decodeURIComponent(uri.slice('file://'.length))); }
    catch { /* A malformed URI doesn't invalidate its neighbors. */ }
  }
  return paths;
}

async function readClipboardFilePaths(runtime = {}) {
  const platform = runtime.platform || process.platform;
  const exec = runtime.exec || execFileP;
  try {
    if (platform === 'win32') {
      const cmd = '$out = Get-Clipboard -Format FileDropList; if ($out) { $out | ForEach-Object { $_.FullName } }';
      const { stdout } = await runPowerShell(cmd, runtime);
      return splitNonEmptyLines(stdout);
    }
    if (platform === 'darwin') {
      const { stdout: types } = await exec('osascript', ['-e', MAC_CLIPBOARD_TYPES_SCRIPT], { maxBuffer: MAX_BUFFER });
      if (!types.includes('class furl')) return [];
      const { stdout } = await exec('osascript', ['-e', MAC_FILE_PATHS_SCRIPT], { maxBuffer: MAX_BUFFER });
      return splitNonEmptyLines(stdout);
    }
  } catch {
    return [];
  }
  return readLinux(runtime, ['--type', 'text/uri-list', '--no-newline'], ['-o', '-t', 'text/uri-list'], async (cmd, args) => {
    const { stdout } = await exec(cmd, args, { maxBuffer: MAX_BUFFER });
    const paths = parseUriList(stdout);
    return paths.length ? paths : null;
  }, []);
}

/** pbcopy and pbpaste encode by the locale, and an app launched from Finder or
 *  the Dock inherits launchd's environment, which sets none: without this they
 *  mangle non-ASCII text. */
function macUtf8Env(runtime) {
  return { ...(runtime.env || process.env), LC_CTYPE: 'UTF-8' };
}

// A native read avoids WKWebView's confirmation menu on every text paste.
async function readClipboardText(runtime = {}) {
  const platform = runtime.platform || process.platform;
  const exec = runtime.exec || execFileP;
  try {
    if (platform === 'darwin') {
      const { stdout } = await exec('pbpaste', [], { maxBuffer: MAX_BUFFER, env: macUtf8Env(runtime) });
      return stdout;
    }
    if (platform === 'win32') {
      const { stdout } = await runPowerShell('Get-Clipboard -Raw', runtime);
      // Strip only the newline PowerShell adds.
      return stdout.replace(/\r?\n$/, '');
    }
  } catch {
    return '';
  }
  return readLinux(runtime, ['--no-newline'], ['-o'], async (cmd, args) => {
    const { stdout } = await exec(cmd, args, { maxBuffer: MAX_BUFFER });
    return stdout;
  }, '');
}

// Delete dropped images after this window so $TMPDIR doesn't accumulate one
// file per image paste across a long-lived session. Long enough that any
// command the user launched against the path (claude, file, open, ...) has
// had time to read it.
const DROP_TTL_MS = 5 * 60 * 1000;

async function readClipboardImageAsFilePath(runtime = {}) {
  const platform = runtime.platform || process.platform;
  const osModule = runtime.osModule || os;
  const cryptoModule = runtime.cryptoModule || crypto;
  const fsp = (runtime.fsModule && runtime.fsModule.promises) || fs.promises;
  const setTimeoutFn = runtime.setTimeoutFn || setTimeout;

  let dir = null;
  let out = null;
  try {
    dir = await fsp.mkdtemp(path.join(osModule.tmpdir(), 'dormouse-drops-'));
    await fsp.chmod?.(dir, 0o700);
    out = path.join(dir, `${cryptoModule.randomUUID()}-clipboard.png`);
    const exec = runtime.exec || execFileP;
    let ok = false;
    if (platform === 'darwin') {
      const script = [
        'try',
        '  set info to clipboard info',
        '  repeat with entry in info',
        '    if (item 1 of entry) is «class furl» then return ""',
        '  end repeat',
        'end try',
        'try',
        `  set f to open for access POSIX file "${out.replace(/"/g, '\\"')}" with write permission`,
        '  write (the clipboard as «class PNGf») to f',
        '  close access f',
        '  return "ok"',
        'on error',
        '  try',
        '    close access f',
        '  end try',
        '  return ""',
        'end try',
      ].join('\n');
      const { stdout } = await exec('osascript', ['-e', script], { maxBuffer: MAX_BUFFER });
      ok = stdout.trim() === 'ok';
    } else if (platform === 'win32') {
      const cmd = [
        'Add-Type -AssemblyName System.Windows.Forms;',
        'Add-Type -AssemblyName System.Drawing;',
        '$img = [System.Windows.Forms.Clipboard]::GetImage();',
        `if ($img) { $img.Save(${powerShellLiteral(out)}, [System.Drawing.Imaging.ImageFormat]::Png); 'ok' } else { '' }`,
      ].join(' ');
      const { stdout } = await runPowerShell(cmd, runtime);
      ok = stdout.trim() === 'ok';
    } else {
      ok = await readLinux(runtime, ['--type', 'image/png'], ['-t', 'image/png', '-o'], async (cmd, args) => {
        const { stdout } = await exec(cmd, args, { encoding: 'buffer', maxBuffer: MAX_BUFFER });
        if (!stdout?.length) return false;
        await fsp.writeFile(out, stdout, { mode: 0o600 });
        return true;
      }, false);
    }
    if (ok && (await fsp.stat(out)).size > 0) {
      await fsp.chmod?.(out, 0o600);
      const timer = setTimeoutFn(() => {
        Promise.resolve()
          .then(() => fsp.unlink(out).catch(() => {}))
          .then(() => fsp.rmdir(dir).catch(() => {}));
      }, DROP_TTL_MS);
      timer?.unref?.();
      return out;
    }
  } catch {}
  if (out) {
    try { await fsp.unlink(out); } catch {}
  }
  if (dir) {
    try { await fsp.rmdir(dir); } catch {}
  }
  return null;
}

// Write text to the OS clipboard via the platform's native CLI (stdin), mirroring
// the native reads above. Backs standalone's copies on macOS
// (`write_clipboard_text`) and the agent-browser host's edit channel, whose
// copy/cut land the grabbed selection on the user's real clipboard (the VS Code
// host uses vscode.env.clipboard.writeText for both).
function writeViaStdin(cmd, args, text, runtime, env) {
  const spawnFn = runtime.spawn || spawn;
  return new Promise((resolve, reject) => {
    const child = spawnFn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, ...(env ? { env } : {}) });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} exited ${code}`));
    });
    // The tool may exit before we finish writing (EPIPE) — swallow it; `close`
    // with a nonzero code already reports a real failure.
    if (child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(text);
    }
  });
}

const WINDOWS_WRITE_SCRIPT = [
  '$m = New-Object IO.MemoryStream',
  '[Console]::OpenStandardInput().CopyTo($m)',
  '$t = [Text.Encoding]::UTF8.GetString($m.ToArray())',
  'if ($t.Length) { Set-Clipboard -Value $t } else { Set-Clipboard -Value $null }',
].join('; ');

async function writeClipboardText(text, runtime = {}) {
  const platform = runtime.platform || process.platform;
  const env = runtime.env || process.env;
  if (platform === 'darwin') return writeViaStdin('pbcopy', [], text, runtime, macUtf8Env(runtime));
  // Not clip.exe: some Windows builds (10.0.26300) keep a UTF-16 byte-order
  // mark as a U+FEFF on the clipboard, and without one clip.exe guesses the
  // encoding and garbles a lone non-ASCII character. PowerShell decodes the
  // UTF-8 bytes itself; `$null` clears the clipboard for an empty copy.
  if (platform === 'win32') return writeViaStdin(windowsPowerShellPath(env), ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_WRITE_SCRIPT], Buffer.from(text, 'utf8'), runtime);
  let lastErr;
  for (const [cmd, args] of linuxAttempts(runtime, ['wl-copy', []], ['xclip', ['-selection', 'clipboard']])) {
    try { return await writeViaStdin(cmd, args, text, runtime); }
    catch (err) { lastErr = err; }
  }
  throw lastErr || new Error('no clipboard write tool available');
}

module.exports = {
  readClipboardFilePaths,
  readClipboardImageAsFilePath,
  readClipboardText,
  writeClipboardText,
  parseUriList,
  splitNonEmptyLines,
};
