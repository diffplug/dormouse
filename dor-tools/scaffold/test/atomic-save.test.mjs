import assert from 'node:assert/strict';
import { test } from 'node:test';
import { windowsReplaceCommand } from '../dist/atomic-save.js';

test('the Windows replacement passes paths as environment data, never script text', () => {
  const [temporary,target,backup]=["C:\\d\\.dor-save-1.tmp","C:\\d\\it's $(calc).txt","C:\\d\\.dor-save-1.orig"];
  const command=windowsReplaceCommand(temporary,target,backup);
  assert.match(command.file,/System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
  assert.deepEqual(command.args.slice(0,4),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand']);
  const script=Buffer.from(command.args[4],'base64').toString('utf16le');
  assert.match(script,/\[IO\.File\]::Replace\(\$env:DORMOUSE_SAVE_SIBLING, \$env:DORMOUSE_SAVE_TARGET, \$env:DORMOUSE_SAVE_BACKUP, \$false\)$/);
  assert.ok(!script.includes('calc'));
  assert.equal(command.env.DORMOUSE_SAVE_SIBLING,temporary);
  assert.equal(command.env.DORMOUSE_SAVE_TARGET,target);
  assert.equal(command.env.DORMOUSE_SAVE_BACKUP,backup);
});
