import { spawnAndCapture, windowsSystemPath } from 'dor-lib-common';

/**
 * Prints one `=<pid>,<pid>` line per file, in order, through the Restart
 * Manager, which needs no admin rights and opens nothing itself. One session
 * per file, since a session lists the holders of all its files together. Each
 * session costs two records in the Application event log and, for a held file,
 * about 0.1 s, so callers ask about few files. A file that cannot be asked
 * about throws, ending PowerShell with exit code 1.
 */
const HOLDERS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class DormouseFileHolders {
  const string Rm = "rstrtmgr.dll";
  const int MoreData = 234;
  const int InfoInts = 167; // sizeof(RM_PROCESS_INFO) / 4; its first field is the pid
  [DllImport(Rm, CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint session, int flags, StringBuilder key);
  [DllImport(Rm, CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint session, uint files, string[] names, uint processes, IntPtr ids, uint services, string[] serviceNames);
  [DllImport(Rm)] static extern int RmGetList(uint session, out uint needed, ref uint count, [Out] int[] infos, out uint reasons);
  [DllImport(Rm)] static extern int RmEndSession(uint session);
  static void Check(int error) { if (error != 0) throw new Win32Exception(error); }
  public static int[] Of(string file) {
    uint session;
    Check(RmStartSession(out session, 0, new StringBuilder(33)));
    try {
      Check(RmRegisterResources(session, 1, new[] { file }, 0, IntPtr.Zero, 0, null));
      for (uint room = 8; ; ) {
        var infos = new int[room * InfoInts];
        uint needed, reasons, count = room;
        int error = RmGetList(session, out needed, ref count, infos, out reasons);
        if (error == MoreData) { room = needed + 8; continue; }
        Check(error);
        var pids = new int[count];
        for (int i = 0; i < pids.Length; i++) pids[i] = infos[i * InfoInts];
        return pids;
      }
    } finally { RmEndSession(session); }
  }
}
'@
foreach ($file in $env:DORMOUSE_HELD_FILES.Split('|')) { '=' + ([DormouseFileHolders]::Of($file) -join ',') }
`;

/**
 * The processes holding each of `files` open on Windows, in order, or null when
 * the lookup fails: an unanswered file is never an unheld one. A file that does
 * not exist has none.
 */
export async function windowsFileHolders(files: readonly string[], run: typeof spawnAndCapture = spawnAndCapture): Promise<number[][] | null> {
  if (files.length === 0) return [];
  // The environment carries the paths as Unicode with nothing to quote; no Windows path holds a `|`.
  const result = await run(windowsSystemPath(process.env, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', HOLDERS_SCRIPT],
    { env: { ...process.env, DORMOUSE_HELD_FILES: files.join('|') }, timeoutMs: 10_000 });
  if (!result.ok || result.exitCode !== 0) return null;
  const answers = result.stdout.split(/\r?\n/).filter((line) => /^=[\d,]*$/.test(line));
  return answers.length === files.length ? answers.map((line) => line.slice(1).split(',').filter(Boolean).map(Number)) : null;
}
