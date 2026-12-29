/**
 * Burrow challenges: the freshness primitive.
 *
 * Every connection attempt consumes a challenge that the Burrow itself issued
 * moments earlier. Challenges are unguessable (256 bits), expire quickly, and
 * are single-use — consuming one removes it whether or not the rest of the
 * connection attempt succeeds, so a captured request can never be replayed.
 */

import { toBase64Url } from './bytes.js';
import { getWebCrypto, type WebCryptoLike } from './webcrypto.js';

export const CHALLENGE_BYTE_LENGTH = 32;
export const DEFAULT_CHALLENGE_TTL_MS = 2 * 60 * 1000;

export interface IssuedChallenge {
  /** Base64url challenge bytes; also the handle used to consume it. */
  readonly challenge: string;
  readonly expiresAt: number;
}

export interface ChallengeIssuerOptions {
  readonly ttlMs?: number;
  /** Clock returning epoch milliseconds; injectable for tests. */
  readonly now?: () => number;
  readonly crypto?: WebCryptoLike;
  /**
   * Hard ceiling on outstanding challenges; the oldest go first once it is
   * reached. Optional because the expiry sweep alone bounds an issuer whose
   * `issue` is behind a credential — but where minting needs no auth at all
   * (`POST /api/signin/begin`), the sweep only makes the map plateau at
   * request-rate x TTL, which is not a bound the process chose. A caller that
   * sets this accepts that a flood evicts live challenges: the abandoned
   * ceremony retries, and single-use is unaffected.
   */
  readonly maxPending?: number;
}

export class ChallengeIssuer {
  readonly #pending = new Map<string, number>();
  readonly #ttlMs: number;
  readonly #now: () => number;
  readonly #crypto: WebCryptoLike;
  readonly #maxPending: number;

  constructor(options: ChallengeIssuerOptions = {}) {
    this.#ttlMs = options.ttlMs ?? DEFAULT_CHALLENGE_TTL_MS;
    this.#now = options.now ?? (() => Date.now());
    this.#crypto = options.crypto ?? getWebCrypto();
    this.#maxPending = options.maxPending ?? Number.POSITIVE_INFINITY;
  }

  issue(): IssuedChallenge {
    // Abandoned challenges have no consumer. Equal TTLs put expired entries
    // first, so stop at the first live one even if the clock has rewound.
    const now = this.#now();
    for (const [challenge, expiresAt] of this.#pending) {
      if (now < expiresAt) break;
      this.#pending.delete(challenge);
    }
    while (this.#pending.size >= this.#maxPending) {
      const oldest = this.#pending.keys().next();
      if (oldest.done) break;
      this.#pending.delete(oldest.value);
    }
    const bytes = this.#crypto.getRandomValues(new Uint8Array(CHALLENGE_BYTE_LENGTH));
    const challenge = toBase64Url(bytes);
    const expiresAt = this.#now() + this.#ttlMs;
    this.#pending.set(challenge, expiresAt);
    return { challenge, expiresAt };
  }

  /**
   * Redeem a challenge. True only if this issuer issued it, it has not
   * expired, and it has not been consumed before. The challenge is removed
   * even when expired, so it can never become valid again.
   */
  consume(challenge: string): boolean {
    const expiresAt = this.#pending.get(challenge);
    if (expiresAt === undefined) return false;
    this.#pending.delete(challenge);
    return this.#now() < expiresAt;
  }

  get pendingCount(): number {
    return this.#pending.size;
  }
}
