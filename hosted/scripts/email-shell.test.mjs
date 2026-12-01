import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { generate } from "./email-shell.mjs";

test("email-shell.generated.ts is compiled from the current email-shell.mjml", async () => {
  const current = await readFile(new URL("../server/email-shell.generated.ts", import.meta.url), "utf8");
  assert.equal(current, await generate(), "run `node scripts/email-shell.mjs`");
});

test("the shell keeps both slots", async () => {
  const shell = await generate();
  assert.ok(shell.includes("%%PREHEADER%%"));
  assert.ok(shell.includes("%%CONTENT%%"));
});
