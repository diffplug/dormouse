import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { generate, shells } from "./email-shell.mjs";

test("email-shell.generated.ts is compiled from the current email-shell.mjml", async () => {
  const current = await readFile(new URL("../server/email-shell.generated.ts", import.meta.url), "utf8");
  assert.equal(current, await generate(), "run `node scripts/email-shell.mjs`");
});

test("each header's shell keeps both slots, and only the banner carries the picture", async () => {
  const EMAIL_SHELLS = await shells();
  assert.deepEqual(Object.keys(EMAIL_SHELLS), ["banner", "wordmark"]);
  for (const shell of Object.values(EMAIL_SHELLS)) {
    assert.ok(shell.includes("%%PREHEADER%%"));
    assert.ok(shell.includes("%%CONTENT%%"));
  }
  assert.ok(EMAIL_SHELLS.banner.includes("burrow.jpg"));
  // dormouse.sh is the one origin an email requests (hosted/DESIGN.md -> Emails).
  for (const shell of Object.values(EMAIL_SHELLS)) {
    for (const [, attr, css] of shell.matchAll(/(?:src|href)="([^"]+)"|url\(([^)]+)\)/g))
      assert.match(attr ?? css, /^https:\/\/dormouse\.sh(\/|$)/);
  }
  assert.ok(!EMAIL_SHELLS.wordmark.includes("burrow.jpg"));
});
