// Rules: docs/specs/hosted.md -> "Relay"; shared semantics docs/specs/relay.md -> "HTTP API".
import type { Context, Hono, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { digest } from "./token-digest";
import {
  API_ROUTES,
  BODY_TOO_LARGE_ERROR,
  CEREMONY_FIELD_LIMIT,
  DEFAULT_CHALLENGE_TTL_MS,
  DUPLICATE_CREDENTIAL_ERROR,
  E2E_ID_BYTE_LENGTH,
  ENROLL_PAGE_PATH,
  MALFORMED_ASSERTION_ERROR,
  MALFORMED_BINDING_ERROR,
  MALFORMED_PASSKEY_QUERY_ERROR,
  MAX_PASSKEYS_PER_ACCOUNT,
  MAX_PASSKEY_QUERY_IDS,
  MAX_PENDING_REAUTH_NONCES_PER_SESSION,
  MAX_PUSH_SEND_BODY_BYTES,
  MAX_REQUEST_BODY_BYTES,
  MAX_TOKENS_PER_BURROW,
  NOT_ENTITLED_ERROR,
  ORIGIN_MISMATCH_ERROR,
  RELAY_BEARER_BYTE_LENGTH,
  RELAY_SESSION_TTL_MS,
  REAUTH_NONCE_TTL_MS,
  SETUP_TOKEN_INVALID_ERROR,
  SETUP_TOKEN_TTL_MS,
  UNKNOWN_CREDENTIAL_ERROR,
  UNKNOWN_NONCE_ERROR,
  WRONG_CREDENTIAL_ERROR,
  assertionRejectedError,
  checkRegistration,
  enrollConfirmDigits,
  enrollUserCode,
  isSignedEnrollDeviceCode,
  signEnrollDeviceCode,
  fromBase64Url,
  isBoundedString,
  isPresenceBinding,
  isRelayBearer,
  normalizeOrigin,
  passkeyQuery,
  presenceChallenge,
  randomBase64Url,
  readJson,
  reduceBurrowLabel,
  removedPasskeyIds,
  toBase64Url,
  verifyPasskeyAssertion,
  verifySigninAssertion,
} from "remote-lib-common";
import type {
  BurrowEnrollBeginResponse,
  BurrowEnrollOriginMismatch,
  BurrowEnrollPollResponse,
  BurrowVoicePollResponse,
  BurrowsResponse,
  PasskeyAssertion,
  PasskeysRemovedResponse,
  PresenceBinding,
  ReauthBeginResponse,
  ReauthFinishResponse,
  SetupBeginResponse,
  SetupFinishResponse,
  SetupTokenResponse,
  SigninBeginResponse,
  SigninFinishResponse,
} from "remote-lib-common";
import type { RelayEnv } from "./bindings";
import { allowed } from "./one-time";
import { ENROLLMENT_POLL_INTERVAL_S, ENROLLMENT_TTL_MS } from "./policy-constants";
import { relayRoom } from "./relay-room-contract";
import { relayPushRoutes } from "./relay-push";
import { mintVoiceToken } from "./voice-token";
import { recordMetric } from "./metrics";
import {
  OWNER_COLUMNS,
  database,
  LOCKED_NOW,
  locked,
  ownerOf,
  requireBurrow,
  requireSession,
  unauthorized,
  type Client,
  type OwnerRow,
} from "./relay-auth";

/**
 * Computers one account may enroll: an abuse ceiling, not a plan limit — a
 * member has no device limit (docs/specs/pricing.md -> "Checkout and
 * entitlement"). The self-host Relay keeps `MAX_ENROLLED_BURROWS`.
 */
export const MAX_BURROWS_PER_ACCOUNT = 1000;
/** Live sign-in sessions one account may hold, its own oldest evicted (rationale). */
export const MAX_SESSIONS_PER_ACCOUNT = 32;
/** One live registration challenge per live setup token of the same Burrow (rationale). */
export const MAX_SETUP_CHALLENGES_PER_BURROW = MAX_TOKENS_PER_BURROW;

/**
 * A device code's leading bytes: its expiry, big-endian epoch seconds. The rest
 * of its 32 are random, then the tag `signEnrollDeviceCode` writes.
 */
const DEVICE_CODE_EXPIRY_BYTES = 4;

/** A table a caller grows, capped per `owner` value. */
interface Capped {
  table: string;
  pk: string;
  owner: string;
  cap: number;
}

const SETUP_TOKENS: Capped = {
  table: "dormouse_relay_setup_tokens",
  pk: '"tokenHash"',
  owner: '"burrowId"',
  cap: MAX_TOKENS_PER_BURROW,
};
const SETUP_CHALLENGES: Capped = {
  table: "dormouse_relay_challenges",
  pk: "challenge",
  owner: '"burrowId"',
  cap: MAX_SETUP_CHALLENGES_PER_BURROW,
};
export const SESSIONS: Capped = {
  table: "dormouse_relay_sessions",
  pk: '"tokenHash"',
  owner: '"userId"',
  cap: MAX_SESSIONS_PER_ACCOUNT,
};
const PRESENCE_NONCES: Capped = {
  table: "dormouse_relay_presence_nonces",
  pk: "nonce",
  owner: '"sessionTokenHash"',
  cap: MAX_PENDING_REAUTH_NONCES_PER_SESSION,
};

/** Every Relay table with an expiry, as the Cron Trigger sweeps them. */
const EXPIRING_TABLES = [
  PRESENCE_NONCES.table,
  SETUP_CHALLENGES.table,
  SETUP_TOKENS.table,
  SESSIONS.table,
  "dormouse_relay_enrollment_approvals",
];


/** A `timestamptz` column as epoch milliseconds. */
const epochMs = (column: string) =>
  `floor(extract(epoch from ${column}) * 1000)::float8`;

/**
 * `clock_timestamp()` plus `$n` milliseconds. Not `now()`, the transaction's
 * start: a capped insert takes its lock inside the transaction, so a write
 * that waited would expire before the one it followed and be trimmed first.
 */
const after = (param: string) =>
  `clock_timestamp() + (${param}::float8 * interval '1 millisecond')`;

/** 429 past `limit` per address, before anything reaches the database. */
const perAddress =
  (limit: (env: RelayEnv) => RateLimit, error: string): MiddlewareHandler<{ Bindings: RelayEnv }> =>
  async (c, next) => {
    if (await allowed(c, limit(c.env))) return next();
    c.header("Retry-After", "60");
    return c.json({ error }, 429);
  };

/**
 * The Hosted Relay's Pocket- and Burrow-facing routes, at the self-host
 * Relay's paths, shapes, statuses and error strings, over account-scoped
 * Postgres rows. They read no cookie and never ask auth; every query reading
 * a Burrow, passkey, nonce or token is scoped to the caller's account.
 * Register before the `/api/*` tail.
 */
/**
 * The `{ credentialIds }` a desktop from v2.0.0 to v2.1.0 asks with, or `null`:
 * Hosted serves it until the floor passes those releases (`docs/specs/hosted.md`
 * -> "Desktop compatibility").
 */
function legacyPasskeyQueryIds(body: unknown): string[] | null {
  const ids = (body as { credentialIds?: unknown } | null)?.credentialIds;
  return Array.isArray(ids) &&
    ids.length <= MAX_PASSKEY_QUERY_IDS &&
    ids.every((id) => isBoundedString(id, CEREMONY_FIELD_LIMIT))
    ? ids
    : null;
}

export function relayApiRoutes(app: Hono<{ Bindings: RelayEnv }>) {
  // The unauthenticated routes that reach Postgres, ahead of the body limit
  // so an oversized request spends from the same budget.
  const signinLimit = perAddress((env) => env.RELAY_SIGNIN_LIMIT, "too many sign-in attempts");
  const setupLimit = perAddress((env) => env.RELAY_SETUP_LIMIT, "too many setup attempts");
  app.use(API_ROUTES.signinBegin, signinLimit);
  app.use(API_ROUTES.signinFinish, signinLimit);
  app.use(API_ROUTES.setupBegin, setupLimit);
  app.use(API_ROUTES.setupFinish, setupLimit);
  // Only a Node Burrow begins or polls an enrollment: a browser always sends
  // Origin on a POST, so refusing any keeps web pages, and CSRF, out.
  for (const [route, limit] of [
    [API_ROUTES.burrowEnrollBegin, (env: RelayEnv) => env.RELAY_ENROLL_BEGIN_LIMIT],
    [API_ROUTES.burrowEnrollPoll, (env: RelayEnv) => env.RELAY_ENROLL_POLL_LIMIT],
  ] as const) {
    app.use(route, async (c, next) =>
      c.req.raw.headers.has("origin") ? c.json({ error: "forbidden" }, 403) : next(),
    );
    app.use(route, perAddress(limit, "too many enrollment attempts"));
  }

  // One route is exempt, its legitimate body being larger: the push send.
  const tooLarge = (c: Context) => c.json({ error: BODY_TOO_LARGE_ERROR }, 413);
  const smallBodies = bodyLimit({ maxSize: MAX_REQUEST_BODY_BYTES, onError: tooLarge });
  const sendBodies = bodyLimit({ maxSize: MAX_PUSH_SEND_BODY_BYTES, onError: tooLarge });
  app.use("/api/*", (c, next) =>
    (c.req.path === API_ROUTES.pushSend ? sendBodies : smallBodies)(c, next),
  );

  // --- Setup: a passkey joins the account that owns the minting Burrow ------

  app.post(API_ROUTES.setupBegin, async (c) => {
    const token = setupTokenOf(await readJson(c));
    if (!token) return invalidSetup(c);
    return database(c, async (db) => {
      const {
        rows: [minter],
      } = await db.query<OwnerRow & { burrowId: string; credentialIds: string[]; email: string | null }>(
        // Only a verified address: a provider-only account's email is pgstencil's placeholder.
        `SELECT t."burrowId", b."userId", CASE WHEN u."emailVerified" IS TRUE THEN u.email END AS email, ${OWNER_COLUMNS},
          ARRAY(
            SELECT p."credentialId" FROM dormouse_relay_passkeys p
            WHERE p."userId" = b."userId" ORDER BY p."createdAt", p."credentialId"
          ) AS "credentialIds"
        FROM dormouse_relay_setup_tokens t
        JOIN dormouse_relay_burrows b ON b."burrowId" = t."burrowId"
        JOIN "user" u ON u.id = b."userId"
        WHERE t."tokenHash" = $1 AND t."expiresAt" > now() AND NOT t.claimed`,
        [digest(token)],
      );
      if (!minter || !ownerOf(minter).entitled) return invalidSetup(c);
      const challenge = randomBase64Url(RELAY_BEARER_BYTE_LENGTH);
      await admit(
        db,
        SETUP_CHALLENGES,
        minter.burrowId,
        { challenge, burrowId: minter.burrowId },
        DEFAULT_CHALLENGE_TTL_MS,
      );
      const res: SetupBeginResponse = {
        challenge,
        rpId: rpIdOf(c.env),
        accountId: minter.userId,
        existingCredentialIds: minter.credentialIds,
        ...(minter.email ? { accountEmail: minter.email } : {}),
      };
      return c.json(res);
    });
  });

  app.post(API_ROUTES.setupFinish, async (c) => {
    const body = await readJson(c);
    const token = setupTokenOf(body);
    if (!token) return invalidSetup(c);
    return database(c, async (db) => {
      // Claimed here, before any check below: of two finishes racing one token
      // only one can register. Every later failure puts it back, unless a
      // retire killed it meanwhile.
      const spent = await claimSetupToken(db, token);
      if (!spent) return invalidSetup(c);
      let registered = false;
      try {
        // Only a challenge this token's own Burrow began redeems here.
        const checked = await checkRegistration(body, {
          origin: c.env.APP_ORIGIN,
          redeem: (challenge) => consumeChallenge(db, challenge, spent.burrowId),
        });
        if (!checked.ok) return c.json({ error: checked.error }, checked.status);
        const { credentialId, publicKey, label } = checked;
        const outcome = await locked(db, `passkeys:${spent.userId}`, async () => {
          // The claim, locked until this transaction ends: a retire that landed
          // while the checks above awaited wins, as does the token's expiry; and
          // one landing now waits and then finds the token spent or back in
          // this finish's hands.
          const {
            rows: [held],
          } = await db.query(
            `SELECT 1 FROM dormouse_relay_setup_tokens WHERE "tokenHash" = $1 AND claimed AND "expiresAt" > ${LOCKED_NOW} FOR UPDATE`,
            [digest(token)],
          );
          if (!held) return "retired";
          const {
            rows: [{ count }],
          } = await db.query<{ count: number }>(
            `SELECT count(*)::int AS count FROM dormouse_relay_passkeys WHERE "userId" = $1`,
            [spent.userId],
          );
          if (count >= MAX_PASSKEYS_PER_ACCOUNT) return "full";
          // Attributed to the minting Burrow, so the account page can say where
          // it came from.
          const inserted = await db.query(
            `INSERT INTO dormouse_relay_passkeys ("credentialId", "userId", "publicKey", label, "burrowId")
            VALUES ($1, $2, $3, $4, $5) ON CONFLICT ("credentialId") DO NOTHING`,
            [credentialId, spent.userId, publicKey, label, spent.burrowId],
          );
          if (!inserted.rowCount) return "duplicate";
          await db.query(`DELETE FROM dormouse_relay_setup_tokens WHERE "tokenHash" = $1`, [
            digest(token),
          ]);
          return "registered";
        });
        if (outcome === "retired") return invalidSetup(c);
        if (outcome === "duplicate") return c.json({ error: DUPLICATE_CREDENTIAL_ERROR }, 409);
        if (outcome === "full")
          return c.json(
            {
              error: `this account already has ${MAX_PASSKEYS_PER_ACCOUNT} passkeys; ${removeOneFirst(c.env)}`,
            },
            409,
          );
        registered = true;
        // Registering signs in too; `claimSetupToken` refused an owner not
        // entitled, so no session is minted for one.
        const res: SetupFinishResponse = {
          ...(await mintSession(db, spent.userId, credentialId)),
          accountId: spent.userId,
          credentialId,
        };
        return c.json(res);
      } finally {
        if (!registered) await restoreSetupToken(db, token);
      }
    });
  });

  // A signed-in phone spends a scanned code it will not register with, claimed
  // by a finish or not. Only a code one of the session's own Burrows minted can
  // be spent.
  app.post(API_ROUTES.setupRetire, requireSession, async (c) => {
    const token = setupTokenOf(await readJson(c));
    const spent = token && (await retireSetupToken(c.var.db, token, c.var.session.userId));
    return spent ? c.body(null, 204) : invalidSetup(c);
  });

  // --- Sign-in: the account is whoever owns the asserted credential ---------

  app.post(API_ROUTES.signinBegin, (c) =>
    database(c, async (db) => {
      // Flat, unauthenticated, and bounded by the per-address limit and the
      // Cron Trigger's sweep (rationale).
      const challenge = randomBase64Url(RELAY_BEARER_BYTE_LENGTH);
      await db.query(
        `INSERT INTO dormouse_relay_challenges (challenge, "expiresAt") VALUES ($1, ${after("$2")})`,
        [challenge, DEFAULT_CHALLENGE_TTL_MS],
      );
      const res: SigninBeginResponse = { challenge, rpId: rpIdOf(c.env) };
      return c.json(res);
    }),
  );

  app.post(API_ROUTES.signinFinish, (c) =>
    database(c, async (db) => {
      const body = await readJson<unknown>(c);
      const verdict = await verifySigninAssertion(body, {
        findPasskey: async (credentialId) => {
          const {
            rows: [row],
          } = await db.query<OwnerRow & { publicKey: string }>(
            `SELECT p."userId", p."publicKey", ${OWNER_COLUMNS}
            FROM dormouse_relay_passkeys p JOIN "user" u ON u.id = p."userId"
            WHERE p."credentialId" = $1`,
            [credentialId],
          );
          return row && { ...ownerOf(row), publicKey: row.publicKey, credentialId };
        },
        consumeChallenge: (challenge) => consumeChallenge(db, challenge, null),
        policy: { origin: c.env.APP_ORIGIN, rpId: rpIdOf(c.env) },
      });
      if (!verdict.ok) return c.json({ error: verdict.error }, verdict.status);
      const { userId, entitled, publicKey, credentialId } = verdict.passkey;
      // A session is never minted for an account that is not entitled.
      if (!entitled) return c.json({ error: NOT_ENTITLED_ERROR }, 401);
      const res: SigninFinishResponse = {
        ...(await mintSession(db, userId, credentialId)),
        accountId: userId,
        passkeyPublicKey: publicKey,
      };
      recordMetric(c, c.env.HYPERDRIVE.connectionString, "pocket.signin");
      return c.json(res);
    }),
  );

  // --- Re-auth: the presence proof for one ceremony, within one account ------

  app.post(API_ROUTES.reauthBegin, requireSession, async (c) => {
    const { db, session } = c.var;
    const binding: unknown = (await readJson<{ binding?: unknown }>(c))?.binding;
    if (!isPresenceBinding(binding)) return c.json({ error: MALFORMED_BINDING_ERROR }, 400);
    const { rowCount } = await db.query(
      `SELECT 1 FROM dormouse_relay_passkeys WHERE "credentialId" = $1 AND "userId" = $2`,
      [binding.passkeyCredentialId, session.userId],
    );
    if (!rowCount) return c.json({ error: UNKNOWN_CREDENTIAL_ERROR }, 404);
    const relayNonce = randomBase64Url(RELAY_BEARER_BYTE_LENGTH);
    let challenge: string;
    try {
      challenge = await presenceChallenge(binding, relayNonce);
    } catch {
      return c.json({ error: MALFORMED_BINDING_ERROR }, 400);
    }
    await admit(
      db,
      PRESENCE_NONCES,
      session.tokenHash,
      { nonce: relayNonce, sessionTokenHash: session.tokenHash, userId: session.userId, binding },
      REAUTH_NONCE_TTL_MS,
    );
    const res: ReauthBeginResponse = {
      challenge,
      rpId: rpIdOf(c.env),
      relayNonce,
      allowCredentials: [binding.passkeyCredentialId],
    };
    return c.json(res);
  });

  app.post(API_ROUTES.reauthFinish, requireSession, async (c) => {
    const { db, session } = c.var;
    const body = await readJson<{ relayNonce?: unknown; assertion?: PasskeyAssertion }>(c);
    const relayNonce = body?.relayNonce;
    if (typeof relayNonce !== "string") return c.json({ error: UNKNOWN_NONCE_ERROR }, 400);
    // Consumed first, whatever the rest decides, in the statement that reads
    // the passkey its binding names; only the account's own.
    const {
      rows: [pending],
    } = await db.query<{ binding: PresenceBinding; live: boolean; publicKey: string | null }>(
      `WITH spent AS (
        DELETE FROM dormouse_relay_presence_nonces WHERE nonce = $1 AND "userId" = $2
        RETURNING binding, "expiresAt" > now() AS live
      )
      SELECT s.binding, s.live, p."publicKey" FROM spent s
      LEFT JOIN dormouse_relay_passkeys p
        ON p."credentialId" = s.binding->>'passkeyCredentialId' AND p."userId" = $2`,
      [relayNonce, session.userId],
    );
    if (!pending?.live || !isPresenceBinding(pending.binding))
      return c.json({ error: UNKNOWN_NONCE_ERROR }, 400);
    const assertion = body?.assertion;
    if (!assertion || typeof assertion.credentialId !== "string")
      return c.json({ error: MALFORMED_ASSERTION_ERROR }, 400);
    if (assertion.credentialId !== pending.binding.passkeyCredentialId)
      return c.json({ error: WRONG_CREDENTIAL_ERROR }, 401);
    if (pending.publicKey === null) return c.json({ error: UNKNOWN_CREDENTIAL_ERROR }, 404);
    // Recomputed from the stored binding, never from what the caller sent.
    const challenge = await presenceChallenge(pending.binding, relayNonce);
    const result = await verifyPasskeyAssertion(assertion, pending.publicKey, {
      challenge,
      origin: c.env.APP_ORIGIN,
      rpId: rpIdOf(c.env),
    });
    if (!result.ok) return c.json({ error: assertionRejectedError(result.reason) }, 401);
    // It extends nothing: no session lifetime, no relay socket.
    const res: ReauthFinishResponse = { verifiedAt: Date.now() };
    return c.json(res);
  });

  // --- Which of the Burrow's passkeys went -------------------------------

  // Of the passkeys the Burrow names, those its own account no longer holds
  // with that key: another account's passkey reads as removed, as an id that
  // never existed does. A desktop that asks by id alone is answered by id alone.
  app.post(API_ROUTES.burrowPasskeysRemoved, requireBurrow, async (c) => {
    const { db, burrow } = c.var;
    const body = await readJson(c);
    const asked = passkeyQuery(body);
    const ids = asked?.map(({ credentialId }) => credentialId) ?? legacyPasskeyQueryIds(body);
    if (!ids) return c.json({ error: MALFORMED_PASSKEY_QUERY_ERROR }, 400);
    const { rows } = await db.query<{ credentialId: string; publicKey: string }>(
      `SELECT "credentialId", "publicKey" FROM dormouse_relay_passkeys
      WHERE "userId" = $1 AND "credentialId" = ANY($2::text[])`,
      [burrow.userId, ids],
    );
    const res: PasskeysRemovedResponse = {
      removed: asked
        ? await removedPasskeyIds(asked, rows)
        : [...new Set(ids)].filter((id) => !rows.some((row) => row.credentialId === id)),
    };
    return c.json(res);
  });

  // --- Discovery and the Burrow's setup tokens ------------------------------

  app.get(API_ROUTES.burrows, requireSession, async (c) => {
    const { userId } = c.var.session;
    // The rows and the live sockets at once: neither waits on the other.
    const [{ rows }, online] = await Promise.all([
      c.var.db.query<{ burrowId: string }>(
        `SELECT "burrowId" FROM dormouse_relay_burrows
        WHERE "userId" = $1 ORDER BY "enrolledAt", "burrowId"`,
        [userId],
      ),
      relayRoom(c.env.RELAY_ROOM, userId).onlineBurrows(),
    ]);
    const res: BurrowsResponse = {
      burrows: rows.map(({ burrowId }) => ({ burrowId, online: online.includes(burrowId) })),
    };
    return c.json(res);
  });

  app.post(API_ROUTES.burrowSetupToken, requireBurrow, async (c) => {
    const { burrowId } = c.var.burrow;
    const token = randomBase64Url(RELAY_BEARER_BYTE_LENGTH);
    const expiresAt = await admit(
      c.var.db,
      SETUP_TOKENS,
      burrowId,
      { tokenHash: digest(token), burrowId },
      SETUP_TOKEN_TTL_MS,
    );
    const res: SetupTokenResponse = { token, expiresAt: expiresAt! };
    return c.json(res);
  });

  // Hosted has no setup password; enrollment is the account's device-code flow.
  app.post(API_ROUTES.burrowEnroll, (c) => unauthorized(c));

  // --- Enrollment: device code, approved on the account origin --------------

  // Begin writes nothing: the device code carries its own expiry and tag, the
  // user code is derived from it and the digits from that, so an unauthenticated
  // caller grows no table.
  app.post(API_ROUTES.burrowEnrollBegin, async (c) => {
    const body = await readJson<{ origin?: unknown; purpose?: unknown }>(c);
    const purpose = body?.purpose ?? "remote";
    if (purpose !== "remote" && purpose !== "voice") return c.json({ error: "invalid purpose" }, 400);
    const claimed = body?.origin;
    if (normalizeOrigin(claimed) !== c.env.APP_ORIGIN) {
      const mismatch: BurrowEnrollOriginMismatch = {
        error: ORIGIN_MISMATCH_ERROR,
        origin: c.env.APP_ORIGIN,
      };
      return c.json(mismatch, 409);
    }
    const expiresAtS = Math.floor((Date.now() + ENROLLMENT_TTL_MS) / 1000);
    const bytes = crypto.getRandomValues(new Uint8Array(RELAY_BEARER_BYTE_LENGTH));
    new DataView(bytes.buffer).setUint32(0, expiresAtS);
    const key = enrollKey(c.env, purpose);
    await signEnrollDeviceCode(key, bytes);
    const userCode = await enrollUserCode(key, bytes);
    const res: BurrowEnrollBeginResponse = {
      purpose,
      deviceCode: toBase64Url(bytes),
      userCode,
      confirmDigits: await enrollConfirmDigits(enrollSecret(c.env), userCode),
      ...(c.env.ACCOUNT_ORIGIN && {
        verificationUrl: `${c.env.ACCOUNT_ORIGIN}${ENROLL_PAGE_PATH}${purpose === "voice" ? "?purpose=voice" : ""}#${userCode}`,
      }),
      expiresAt: expiresAtS * 1000,
      interval: ENROLLMENT_POLL_INTERVAL_S,
    };
    return c.json(res);
  });

  app.post(API_ROUTES.burrowEnrollPoll, async (c) => {
    const body = await readJson<{ deviceCode?: unknown; purpose?: unknown; label?: unknown }>(c);
    const purpose = body?.purpose ?? "remote";
    if (purpose !== "remote" && purpose !== "voice") return c.json({ error: "invalid purpose" }, 400);
    const deviceCode = body?.deviceCode;
    const answer = (res: BurrowEnrollPollResponse) => c.json(res);
    const voiceAnswer = (res: BurrowVoicePollResponse) => c.json(res);
    if (!isRelayBearer(deviceCode)) return answer({ status: "expired" });
    const bytes = fromBase64Url(deviceCode);
    // Expired by its own clock, or never issued for this purpose: neither reaches
    // the database, so a poll looks up only a user code begin handed out.
    const expiresAtS = new DataView(bytes.buffer, bytes.byteOffset, DEVICE_CODE_EXPIRY_BYTES).getUint32(0);
    if (expiresAtS * 1000 <= Date.now()) return answer({ status: "expired" });
    const key = enrollKey(c.env, purpose);
    if (!(await isSignedEnrollDeviceCode(key, bytes))) return answer({ status: "expired" });
    const userCode = await enrollUserCode(key, bytes);
    const confirmDigits = await enrollConfirmDigits(enrollSecret(c.env), userCode);
    return database(c, async (db) => {
      // The read stamps a live, unredeemed approval typed with other digits,
      // first time only, for its approver's page to tell.
      const {
        rows: [approval],
      } = await db.query<
        OwnerRow & { redeemedBurrowId: string | null; redeemed: boolean; confirmDigits: string }
      >(
        `WITH marked AS (
          UPDATE dormouse_relay_enrollment_approvals SET "mismatchedAt" = now()
          WHERE "userCode" = $1 AND purpose = $2 AND "expiresAt" > now()
            AND "redeemedAt" IS NULL AND "confirmDigits" <> $3 AND "mismatchedAt" IS NULL
        )
        SELECT a."userId", a."redeemedBurrowId", a."redeemedAt" IS NOT NULL AS redeemed,
          a."confirmDigits", ${OWNER_COLUMNS}
        FROM dormouse_relay_enrollment_approvals a JOIN "user" u ON u.id = a."userId"
        WHERE a."userCode" = $1 AND a.purpose = $2 AND a."expiresAt" > now()`,
        [userCode, purpose, confirmDigits],
      );
      if (!approval) return answer({ status: "pending" });
      // Spent by an earlier poll whose answer this Burrow never read: the
      // Burrow it minted is the account's to remove, and nothing redeems twice.
      if (approval.redeemed) {
        return purpose === "voice"
          ? voiceAnswer({ status: "redeemed" })
          : answer({ status: "redeemed", burrowId: approval.redeemedBurrowId! });
      }
      // Approved with digits other than the ones this code showed: one attempt,
      // spent, since a live approval is never replaced.
      if (approval.confirmDigits !== confirmDigits) return answer({ status: "mismatch" });
      const owner = ownerOf(approval);
      // Rechecked here: an approval does not outlive its approver's entitlement.
      if (!owner.entitled) return c.json({ error: NOT_ENTITLED_ERROR }, 403);
      if (purpose === "voice") {
        const voiceToken = mintVoiceToken();
        // One statement spends the approval and mints only a voice credential.
        const { rowCount } = await db.query(
          `WITH spent AS (
            UPDATE dormouse_relay_enrollment_approvals SET "redeemedAt" = now()
            WHERE "userCode" = $1 AND "userId" = $2 AND purpose = 'voice' AND "confirmDigits" = $4
              AND "expiresAt" > now() AND "redeemedAt" IS NULL
            RETURNING "userId"
          ) INSERT INTO dormouse_voice_tokens ("userId", hash)
            SELECT "userId", $3 FROM spent`,
          [userCode, owner.userId, digest(voiceToken), confirmDigits],
        );
        return voiceAnswer(rowCount ? { status: "enabled", voiceToken } : { status: "redeemed" });
      }
      const burrowId = randomBase64Url(E2E_ID_BYTE_LENGTH);
      const burrowToken = randomBase64Url(RELAY_BEARER_BYTE_LENGTH);
      const outcome = await locked(db, `burrows:${owner.userId}`, async () => {
        const {
          rows: [{ enrolled }],
        } = await db.query<{ enrolled: number }>(
          `SELECT count(*)::int AS enrolled FROM dormouse_relay_burrows WHERE "userId" = $1`,
          [owner.userId],
        );
        // A full account keeps the approval, so a poll after a removal enrolls.
        if (enrolled >= MAX_BURROWS_PER_ACCOUNT) return "full";
        // Single-use: the approval is marked redeemed in the statement that
        // enrolls its Burrow, owned by exactly its approver,
        // so two polls cannot mint two; the marked row stays
        // until it expires.
        const { rowCount } = await db.query(
          `WITH spent AS (
            UPDATE dormouse_relay_enrollment_approvals
            SET "redeemedBurrowId" = $3, "redeemedAt" = now()
            WHERE "userCode" = $1 AND "userId" = $2 AND "expiresAt" > ${LOCKED_NOW}
              AND "redeemedAt" IS NULL AND purpose = 'remote' AND "confirmDigits" = $5
            RETURNING "userId"
          ) INSERT INTO dormouse_relay_burrows ("burrowId", "userId", "tokenHash", label)
            SELECT $3, "userId", $4, $6 FROM spent`,
          [userCode, owner.userId, burrowId, digest(burrowToken), confirmDigits, reduceBurrowLabel(body?.label)],
        );
        if (rowCount) return "enrolled";
        // Lost to a poll that redeemed it while this one waited on the lock,
        // or expired since the read above.
        const {
          rows: [spent],
        } = await db.query<{ redeemedBurrowId: string }>(
          `SELECT "redeemedBurrowId" FROM dormouse_relay_enrollment_approvals
          WHERE "userCode" = $1 AND "expiresAt" > ${LOCKED_NOW} AND "redeemedBurrowId" IS NOT NULL`,
          [userCode],
        );
        return spent ? { redeemed: spent.redeemedBurrowId } : "expired";
      });
      if (outcome === "full")
        return c.json(
          {
            error: `this account already has ${MAX_BURROWS_PER_ACCOUNT} computers enrolled; ${removeOneFirst(c.env)}`,
          },
          409,
        );
      if (outcome === "expired") return answer({ status: "expired" });
      if (outcome !== "enrolled") return answer({ status: "redeemed", burrowId: outcome.redeemed });
      recordMetric(c, c.env.HYPERDRIVE.connectionString, "burrow.enrolled");
      return answer({
        status: "enrolled",
        // The Burrow enforces `origin`/`rpId` as its ConnectionPolicy; Hosted
        // demands presence, not verification, so no `requireUserVerification`.
        enrollment: { burrowId, burrowToken, origin: c.env.APP_ORIGIN, rpId: rpIdOf(c.env) },
      });
    });
  });

  relayPushRoutes(app);
}

/** The relay Cron Trigger: every table's expired rows, whoever grew them. */
export async function sweepExpired(db: Client) {
  for (const table of EXPIRING_TABLES)
    await db.query(`DELETE FROM ${table} WHERE "expiresAt" <= now()`);
}

/** A claimed setup token: what registering against it needs. */
interface SpentSetupToken {
  burrowId: string;
  userId: string;
}

/**
 * Claims `token` for a `finish` in one statement, so of two racing redeemers
 * only one wins, and answers it only while live and its owner entitled; a
 * claimed token of an owner not entitled is spent. The finish then deletes it
 * on registering or clears the claim with {@link restoreSetupToken}.
 */
async function claimSetupToken(db: Client, token: string): Promise<SpentSetupToken | null> {
  const {
    rows: [spent],
  } = await db.query<SpentSetupToken & OwnerRow>(
    `WITH claimed AS (
      UPDATE dormouse_relay_setup_tokens t SET claimed = true
      FROM dormouse_relay_burrows b
      WHERE t."tokenHash" = $1 AND NOT t.claimed AND t."expiresAt" > now()
        AND b."burrowId" = t."burrowId"
      RETURNING t."burrowId", b."userId"
    )
    SELECT s."burrowId", s."userId", ${OWNER_COLUMNS}
    FROM claimed s JOIN "user" u ON u.id = s."userId"`,
    [digest(token)],
  );
  if (!spent) return null;
  if (!ownerOf(spent).entitled) {
    await db.query(`DELETE FROM dormouse_relay_setup_tokens WHERE "tokenHash" = $1`, [digest(token)]);
    return null;
  }
  return { burrowId: spent.burrowId, userId: spent.userId };
}

/**
 * Hands a token a refused `finish` claimed back, on its original expiry, so a
 * retry never buys time. A token killed meanwhile — retired, evicted by its
 * Burrow's cap, or swept — has no row left, so it stays dead.
 */
export async function restoreSetupToken(db: Client, token: string) {
  await db.query(
    `UPDATE dormouse_relay_setup_tokens SET claimed = false WHERE "tokenHash" = $1 AND claimed`,
    [digest(token)],
  );
}

/**
 * Spends `token` in one statement for a signed-in phone, claimed or not, but
 * only a live token one of `userId`'s Burrows minted, its owner entitled; a
 * token of another account is never touched.
 */
async function retireSetupToken(db: Client, token: string, userId: string): Promise<boolean> {
  const {
    rows: [spent],
  } = await db.query<OwnerRow & { live: boolean }>(
    `WITH spent AS (
      DELETE FROM dormouse_relay_setup_tokens t USING dormouse_relay_burrows b
      WHERE t."tokenHash" = $1 AND b."burrowId" = t."burrowId" AND b."userId" = $2
      RETURNING t."expiresAt", b."userId"
    )
    SELECT s."expiresAt" > now() AS live, ${OWNER_COLUMNS}
    FROM spent s JOIN "user" u ON u.id = s."userId"`,
    [digest(token), userId],
  );
  return spent?.live === true && ownerOf(spent).entitled;
}

/** Spends a challenge in one statement; true only if it was live. A sign-in challenge names no Burrow. */
async function consumeChallenge(db: Client, challenge: string, burrowId: string | null) {
  const {
    rows: [row],
  } = await db.query<{ live: boolean }>(
    `DELETE FROM dormouse_relay_challenges
    WHERE challenge = $1 AND "burrowId" IS NOT DISTINCT FROM $2
    RETURNING "expiresAt" > now() AS live`,
    [challenge, burrowId],
  );
  return row?.live === true;
}

/**
 * Inserts `row` into `spec`'s table for `owner`, under that owner's lock and
 * in one statement: its own expired rows pruned, its live rows trimmed to
 * leave one slot under the cap (latest expiry kept), then the row. No other
 * owner's rows are read. The row expires `ttlMs` from now. Answers its expiry
 * in epoch milliseconds, or undefined when nothing was inserted.
 */
export async function admit(
  db: Client,
  { table, pk, owner, cap }: Capped,
  ownerValue: string,
  row: Record<string, unknown>,
  ttlMs: number,
): Promise<number | undefined> {
  const columns = Object.keys(row);
  const values = Object.values(row);
  const expiresAt = after(`$${columns.length + 3}`);
  return locked(db, `${table}:${ownerValue}`, async () => {
    const { rows } = await db.query<{ expiresAt: number }>(
      `WITH pruned AS (
        DELETE FROM ${table} WHERE ${owner} = $1 AND "expiresAt" <= ${LOCKED_NOW}
      ), trimmed AS (
        DELETE FROM ${table} WHERE ${pk} IN (
          SELECT ${pk} FROM ${table} WHERE ${owner} = $1 AND "expiresAt" > ${LOCKED_NOW}
          ORDER BY "expiresAt" DESC, ${pk} OFFSET $2
        )
      )
      INSERT INTO ${table} (${columns.map((column) => `"${column}"`).join(", ")}, "expiresAt")
      SELECT ${columns.map((_, i) => `$${i + 3}`).join(", ")}, ${expiresAt}
      ON CONFLICT (${pk}) DO NOTHING
      RETURNING ${epochMs('"expiresAt"')} AS "expiresAt"`,
      [ownerValue, cap - 1, ...values, ttlMs],
    );
    return rows[0]?.expiresAt;
  });
}

/**
 * A fresh session for `userId`, within its account's cap, signed in by
 * `credentialId`: removing that passkey ends it.
 */
async function mintSession(db: Client, userId: string, credentialId: string) {
  const sessionToken = randomBase64Url(RELAY_BEARER_BYTE_LENGTH);
  const expiresAt = await admit(
    db,
    SESSIONS,
    userId,
    { tokenHash: digest(sessionToken), userId, credentialId },
    RELAY_SESSION_TTL_MS,
  );
  return { sessionToken, expiresAt: expiresAt! };
}

/** A setup token of the minted shape from a request body, or null. */
function setupTokenOf(body: unknown): string | null {
  const token = (body as { setupToken?: unknown } | null)?.setupToken;
  return isRelayBearer(token) ? token : null;
}

const rpIdOf = (env: RelayEnv) => new URL(env.APP_ORIGIN).hostname;

/** What a full account's 409 tells it to do: free a slot on its account page. */
const removeOneFirst = ({ ACCOUNT_ORIGIN: where }: RelayEnv) =>
  `remove one ${where ? `at ${where}/account` : "from your account"} first`;

/** The enrollment secret; a deployment without it answers 503. */
function enrollSecret(env: RelayEnv): string {
  if (!env.RELAY_ENROLL_SECRET) throw new Error("RELAY_ENROLL_SECRET is not set");
  return env.RELAY_ENROLL_SECRET;
}

/** The key a device code's tag and user code are under: one per purpose. */
function enrollKey(env: RelayEnv, purpose: "remote" | "voice") {
  const secret = enrollSecret(env);
  return purpose === "voice" ? `${secret}:voice` : secret;
}
const invalidSetup = (c: Context) => c.json({ error: SETUP_TOKEN_INVALID_ERROR }, 401);
