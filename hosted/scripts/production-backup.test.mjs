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
// gets past the recipient stops at the dump and writes no archive. Given
// `restoreStderr`, `docker` and `age` succeed until pg_restore, which prints it and fails.
function backup(identity, restoreStderr) {
  const dir = mkdtempSync(join(tmpdir(), "backup-test-"));
  try {
    const log = join(dir, "docker.log");
    writeFileSync(log, "");
    writeFileSync(join(dir, "restore.err"), restoreStderr ?? "");
    for (const [name, body] of [
      ["age-keygen", 'read -r key < "$2"\ncase "$key" in AGE-SECRET-KEY-PQ-1*) echo age1pq1standin ;; *) echo age1standin ;; esac'],
      [
        "docker",
        `printf '%s\\n' "$*" >> '${log}'\n` +
          (restoreStderr === undefined
            ? "exit 1"
            : `case "$*" in *pg_restore*) cat '${join(dir, "restore.err")}' >&2; exit 1 ;; esac`),
      ],
      ["age", restoreStderr === undefined ? "exit 1" : "exit 0"],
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

// Lines as pg_restore 16 prints them under --exit-on-error, carrying a row value.
test("a failed restore names its object and constraint, never row data", { skip: process.platform === "win32" }, () => {
  const copy = backup(
    "AGE-SECRET-KEY-PQ-1STANDIN",
    'pg_restore: error: COPY failed for table "dormouse_founders": ERROR:  new row for relation "dormouse_founders" violates check constraint "dormouse_founders_initials"\nDETAIL:  Failing row contains (SECRETROW).\nCONTEXT:  COPY dormouse_founders, line 1: "SECRETROW"\n',
  );
  assert.equal(copy.status, 1);
  assert.match(copy.stderr, /Backup database restore failed \(exit 1\)/);
  assert.match(copy.stderr, /COPY failed for table dormouse_founders/);
  assert.match(copy.stderr, /violated check constraint dormouse_founders_initials/);
  assert.doesNotMatch(copy.stderr, /SECRETROW/);

  const query = backup(
    "AGE-SECRET-KEY-PQ-1STANDIN",
    'pg_restore: error: could not execute query: ERROR:  invalid input syntax for type integer: "SECRETVALUE 42"\nCommand was: ALTER TABLE ONLY public.metrics ADD CONSTRAINT x CHECK (n > 0);\n',
  );
  assert.match(query.stderr, /error: invalid input syntax for type integer: "…"/);
  assert.match(query.stderr, /statement: ALTER TABLE ONLY public\.metrics/);
  assert.doesNotMatch(query.stderr, /SECRETVALUE|42/);

  // PostgreSQL does not escape a quote inside the value, and a newline splits it.
  for (const value of ['ab"SECRETQUOTE', "SECRETLINE\nrest"]) {
    const quoted = backup(
      "AGE-SECRET-KEY-PQ-1STANDIN",
      `pg_restore: error: could not execute query: ERROR:  invalid input syntax for type integer: "${value}"\nCommand was: ALTER TABLE ONLY public.metrics ADD CONSTRAINT x CHECK (n > 0);\n`,
    );
    assert.match(quoted.stderr, /error: invalid input syntax for type integer: "…"\n/);
    assert.doesNotMatch(quoted.stderr, /SECRET/);
  }
});
