import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./production-backup.mjs", import.meta.url));

// Stand-ins on PATH: `age-keygen -y` answers the recipient age 1.3 derives for
// the identity's kind, and `docker` logs each call and fails, so a run that
// gets past the recipient stops at the dump and writes no archive.
function backup(identity) {
  const dir = mkdtempSync(join(tmpdir(), "backup-test-"));
  try {
    const log = join(dir, "docker.log");
    writeFileSync(log, "");
    for (const [name, body] of [
      ["age-keygen", 'read -r key < "$2"\ncase "$key" in AGE-SECRET-KEY-PQ-1*) echo age1pq1standin ;; *) echo age1standin ;; esac'],
      ["docker", `printf '%s\\n' "$*" >> '${log}'\nexit 1`],
      ["age", "exit 1"],
    ]) {
      writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(dir, name), 0o755);
    }
    const run = spawnSync(process.execPath, [script], {
      env: {
        PATH: [dir, "/usr/bin", "/bin"].join(delimiter),
        DATABASE_URL: "postgres://owner:secret@db.invalid/dormouse",
        BACKUP_AGE_IDENTITY: identity,
      },
      encoding: "utf8",
    });
    return { status: run.status, stderr: run.stderr, docker: readFileSync(log, "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a classic identity is refused before the dump; a post-quantum one reaches it", { skip: process.platform === "win32" }, () => {
  const classic = backup("AGE-SECRET-KEY-1STANDIN");
  assert.equal(classic.status, 1);
  assert.match(classic.stderr, /not a post-quantum age identity; replace it with one from `age-keygen -pq`/);
  assert.doesNotMatch(classic.docker, /pg_dump/);

  const pq = backup("AGE-SECRET-KEY-PQ-1STANDIN");
  assert.equal(pq.status, 1);
  assert.match(pq.stderr, /Backup database dump failed/);
  assert.match(pq.docker, /pg_dump/);
});
