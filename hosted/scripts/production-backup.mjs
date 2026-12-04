import { copyFile, mkdtemp, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { required, hyperdriveOrigin } from "./preview.mjs";

// Plaintext and the age identity exist only in private runner scratch space.
// Only the encrypted archive leaves the runner, after decrypt-and-restore succeeds.
const temporary = await mkdtemp(join(tmpdir(), "hosted-backup-"));
const container = `hosted-restore-${randomUUID()}`;
const image = "postgres:18.6-alpine";
function run(step, command, args, env = process.env, describe = () => []) {
  const result = spawnSync(command, args, {
    env,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  // Third-party stderr can contain connection details or rows; report the failed
  // command plus only what `describe` extracts from it.
  if (result.status !== 0)
    throw new Error(
      [
        `Backup ${step} failed (exit ${result.status})`,
        ...describe(result.stderr ?? ""),
      ].join("\n"),
    );
  return result.stdout.trim();
}
// What a failed pg_restore says about the failing object, never its row data:
// the table a COPY failed on, a violated constraint's name, the statement kind
// and object from `Command was:`, and the error message with quoted strings and
// numbers masked, since a message such as `invalid input syntax` quotes a value.
// PostgreSQL ends such a message with `: "value"` and never escapes the value, so
// everything after `: "` is masked whole: a value may hold a quote or a newline.
function restoreFailure(stderr) {
  const found = [];
  for (const line of stderr.split("\n")) {
    const error = /^pg_restore: error: (?:COPY failed for table "([^"]+)"|could not execute query): ERROR: +(.*)$/.exec(line);
    if (error) {
      if (error[1]) found.push(`  COPY failed for table ${error[1]}`);
      const constraint = /\bviolates ([a-z -]+) constraint "([^"]+)"/.exec(error[2]);
      if (constraint) found.push(`  violated ${constraint[1]} constraint ${constraint[2]}`);
      found.push(`  error: ${error[2].replace(/: ".*$/, ': "…"').replace(/"[^"]*"/g, '"…"').replace(/\b(?:0x[0-9a-f]+|\d+)\b/gi, "…")}`);
    }
    const command = /^Command was: ((?:CREATE|ALTER|COMMENT ON|GRANT|REVOKE|SELECT)(?: [A-Z]+)*) ([\w."]+)/.exec(line);
    if (command) found.push(`  statement: ${command[1]} ${command[2]}`);
  }
  return found;
}
try {
  const origin = hyperdriveOrigin(required(process.env, "DATABASE_URL"));
  const pgEnv = {
    ...process.env,
    PGHOST: origin.host,
    PGPORT: String(origin.port),
    PGDATABASE: origin.database,
    PGUSER: origin.user,
    PGPASSWORD: origin.password,
    PGSSLMODE: "verify-full",
    PGSSLROOTCERT: "system",
    PGCONNECT_TIMEOUT: "30",
  };
  const identity = join(temporary, "identity.txt");
  await writeFile(
    identity,
    required(process.env, "BACKUP_AGE_IDENTITY") + "\n",
    { mode: 0o600 },
  );
  const recipient = run("read encryption identity", "age-keygen", [
    "-y",
    identity,
  ]);
  // The archive is uploaded to a public repository, so a classic X25519
  // recipient would let anyone keep it and read it once X25519 falls. Refuse before the dump.
  if (!recipient.startsWith("age1pq1"))
    throw new Error(
      "BACKUP_AGE_IDENTITY is not a post-quantum age identity; replace it with one from `age-keygen -pq` (hosted/README.md)",
    );
  run(
    "database dump",
    "docker",
    [
      "run",
      "--rm",
      "--user",
      `${process.getuid()}:${process.getgid()}`,
      ...[
        "PGHOST",
        "PGPORT",
        "PGDATABASE",
        "PGUSER",
        "PGPASSWORD",
        "PGSSLMODE",
        "PGSSLROOTCERT",
        "PGCONNECT_TIMEOUT",
      ].flatMap((key) => ["-e", key]),
      "-v",
      `${temporary}:/backup`,
      image,
      "pg_dump",
      "--format=custom",
      "--no-owner",
      "--no-acl",
      "--file=/backup/database.dump",
    ],
    pgEnv,
  );
  const encrypted = join(temporary, "database.dump.age");
  run("encryption", "age", [
    "-r",
    recipient,
    "-o",
    encrypted,
    join(temporary, "database.dump"),
  ]);
  run("decryption", "age", [
    "-d",
    "-i",
    identity,
    "-o",
    join(temporary, "restored.dump"),
    encrypted,
  ]);
  run("start restore container", "docker", [
    "run",
    "-d",
    "--rm",
    "--name",
    container,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    image,
  ]);
  for (let attempt = 0; ; attempt++) {
    // The image's temporary initialization server accepts Unix sockets only.
    // Wait for TCP so restore cannot race its shutdown and final server startup.
    const ready = spawnSync(
      "docker",
      ["exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"],
      { stdio: "ignore" },
    );
    if (ready.status === 0) break;
    if (attempt >= 30) throw new Error("Backup restore database did not start");
    await new Promise((done) => setTimeout(done, 1000));
  }
  run("copy restore archive", "docker", [
    "cp",
    join(temporary, "restored.dump"),
    `${container}:/tmp/restored.dump`,
  ]);
  run("database restore", "docker", [
    "exec",
    container,
    "pg_restore",
    "--host=127.0.0.1",
    "--username=postgres",
    "--dbname=postgres",
    "--no-owner",
    "--no-acl",
    "--exit-on-error",
    "/tmp/restored.dump",
  ], process.env, restoreFailure);
  // Anchored on this file, not the working directory: the release workflow
  // uploads hosted/.wrangler/production-backup/*.age from the repository root.
  const output = fileURLToPath(
    new URL("../.wrangler/production-backup/", import.meta.url),
  );
  await mkdir(output, { recursive: true, mode: 0o700 });
  await copyFile(
    encrypted,
    join(output, `${new Date().toISOString().replaceAll(":", "-")}.dump.age`),
  );
  console.log(
    "Encrypted production backup created; decryption and PostgreSQL restore verified.",
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  spawnSync("docker", ["rm", "-f", container], { stdio: "ignore" });
  await rm(temporary, { recursive: true, force: true });
}
