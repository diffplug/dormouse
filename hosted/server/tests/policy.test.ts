import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { LOGIN_FRESH_AGE_MS, TERMS_VERSION, initialsOf, isFounderInitials } from "../policy-constants";
import { authPolicy, providerBindings } from "../policy";
import { allowedDevRequest } from "../dev-host-guard";
import type { IncomingMessage } from "node:http";
test("provider allowlist fails closed on typos and partial credentials", () => {
  expect(
    providerBindings({
      GOOGLE_CLIENT_ID: "stale",
      GOOGLE_CLIENT_SECRET: "stale",
    }),
  ).toEqual({});
  expect(() => providerBindings({ OAUTH_PROVIDERS: "facebook" })).toThrow();
  expect(() =>
    providerBindings({ OAUTH_PROVIDERS: "github", GITHUB_CLIENT_ID: "id" }),
  ).toThrow();
});
test("local inbox is guarded against rebinding and cross-origin requests", () => {
  const origin = "http://localhost:5188";
  const check = (headers: IncomingMessage["headers"]) =>
    allowedDevRequest({ headers } as IncomingMessage, origin);
  expect(check({ host: "localhost:5188" })).toBe(true);
  expect(check({ host: "attacker.test:5188" })).toBe(false);
  expect(check({ host: "localhost:5188", origin: "https://dormouse.sh" })).toBe(
    false,
  );
  expect(
    check({ host: "localhost:5188", "sec-fetch-site": "cross-site" }),
  ).toBe(false);
});
// The account screen and the packed adapter gate on the same window; nothing
// else would notice a pgstencil bump moving one of them.
test("the recent-login window matches the adapter's own freshAge", async () => {
  const { authOptions } = await import("@pgstencil/auth/better-auth");
  const built = authOptions({
    ...authPolicy,
    database: {} as never,
    origin: "https://hosted.dormouse.sh",
    secret: "x".repeat(32),
    email: { send: async () => {} } as never,
  });
  expect(built.session?.freshAge).toBe(LOGIN_FRESH_AGE_MS / 1000);
});
test("the sign-in notice names the terms revision the policy pages print", () => {
  const layout = readFileSync(
    new URL("../../../website/src/components/HostedPolicyLayout.tsx", import.meta.url),
    "utf8",
  );
  expect(layout).toContain(`Last updated <time dateTime="${TERMS_VERSION}">`);
});

test("the founders row offers initials, never a name", () => {
  expect(initialsOf("Ned Twigg")).toBe("NT");
  expect(initialsOf("  ada  de la lovelace ")).toBe("AL");
  expect(initialsOf("Cher")).toBe("C");
  expect(initialsOf("")).toBe("");
  expect(initialsOf("🐭 Mouse")).toBe("🐭M");
  for (const initials of ["N", "NT", "JRR", "🐭M"]) expect(isFounderInitials(initials), initials).toBe(true);
  for (const refused of ["", " NT", "NT ", "N\u200bT", "Ned Twigg"])
    expect(isFounderInitials(refused), JSON.stringify(refused)).toBe(false);
});
