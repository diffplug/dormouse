/** Socket-free wire primitives; lifecycle is in peer-link.ts, contract in vscode.md. */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import {
  ASK_BUDGET_MS,
  askBudgetMs,
  type BurrowCommand,
  type BurrowResult,
} from '../../lib/src/host/remote/service-protocol';

/** What a peer reply budget adds over the inner ask: two socket hops. */
const PEER_HOP_MARGIN_MS = 2_000;

/**
 * The broker's wait for one peer window. Derived, not chosen: that wait strictly
 * contains the peer's own full-budget fan-out to its webviews plus two socket
 * hops, so it must exceed `ASK_BUDGET_MS` and the margin is what covers the
 * hops. Equal budgets would make a slow sibling look like a timeout on the
 * broker's side and throw away results that were on their way.
 */
export const PEER_REPLY_BUDGET_MS = ASK_BUDGET_MS + PEER_HOP_MARGIN_MS;

/** {@link PEER_REPLY_BUDGET_MS} for answering `op`. */
export const peerReplyBudgetMs = (op: string): number => askBudgetMs(op) + PEER_HOP_MARGIN_MS;

/** Broker → peer window. `op` is intentionally opaque to this transport. */
export type PeerLinkRequest =
  | { kind: 'request'; id: string; op: string; params: unknown }
  | { kind: 'subscribe'; id: string; ptyId: string }
  | { kind: 'unsubscribe'; ptyId: string }
  | { kind: 'write'; ptyId: string; data: string }
  | { kind: 'resizePty'; ptyId: string; cols: number; rows: number; repaint?: boolean }
  | { kind: 'commandResult'; payload: BurrowResult }
  | { kind: 'uiEvent'; payload: unknown };

/** Peer window → broker. */
export type PeerLinkResponse =
  // `silent`: the peer's own webviews did not all answer (`AskAnswers`).
  | { kind: 'result'; id: string; results: unknown[]; silent?: boolean }
  | { kind: 'subscribed'; id: string; ptyId: string }
  // `textData` rides the frame under the `ProcessedPtyChunk` rule: omitted when
  // it equals `data` (`lib/src/lib/processed-pty-stream.ts`).
  | { kind: 'data'; ptyId: string; data: string; textData?: string }
  | { kind: 'exit'; ptyId: string; exitCode: number }
  | { kind: 'notify' }
  | { kind: 'command'; payload: BurrowCommand }
  /** A due alarm push for the broker's Burrow to send; nothing answers it. */
  | { kind: 'push'; sessionId: string; title: string };

export type PeerLinkFrame = PeerLinkRequest | PeerLinkResponse;

/** Three-frame mutual-token handshake: server challenge → client hello → welcome. */
export interface PeerLinkChallenge {
  kind: 'challenge';
  nonce: string;
}

export interface PeerLinkHello {
  kind: 'hello';
  nonce: string;
  proof: string;
}

export interface PeerLinkWelcome {
  kind: 'welcome';
  proof: string;
}

/** Distinct domains prevent a fake server reflecting the client's proof as its own. */
export const PEER_CLIENT_PROOF_DOMAIN = 'client:';
export const PEER_SERVER_PROOF_DOMAIN = 'server:';

export type PeerLinkHandshake = PeerLinkChallenge | PeerLinkHello | PeerLinkWelcome;

export function proveToken(token: string, domain: string, nonce: string): string {
  return createHmac('sha256', token).update(domain + nonce).digest('base64url');
}

/** Hash to equal lengths before constant-time comparison. */
export function proofMatches(provided: unknown, expected: string): boolean {
  if (typeof provided !== 'string') return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export function freshNonce(): string {
  return randomBytes(16).toString('base64url');
}

export function encodeFrame(frame: PeerLinkFrame | PeerLinkHandshake): string {
  return `${JSON.stringify(frame)}\n`;
}

/**
 * Accumulates socket chunks and yields whole frames.
 *
 * A socket splits writes wherever it likes, so a frame can arrive in pieces or
 * several can arrive together; anything unparseable is dropped rather than
 * killing the link.
 */
export class FrameDecoder {
  /** The unterminated frame so far, and its UTF-8 size, counted per chunk. */
  #buffer = '';
  #bufferBytes = 0;
  /**
   * Set once one frame has outgrown the cap: everything up to the next newline
   * belongs to that frame and is dropped, and normal accumulation resumes after
   * it. Resetting the buffer without this would resync mid-frame and read the
   * oversized frame's tail as frames of its own.
   */
  #discarding = false;
  readonly #maxFrameBytes: number;

  /** Bounds each UTF-8 frame before JSON parsing; the default fits a screenful. */
  constructor(maxFrameBytes = 4 * 1024 * 1024) {
    this.#maxFrameBytes = maxFrameBytes;
  }

  push(chunk: string): unknown[] {
    const frames: unknown[] = [];
    // Each piece is measured once, as it arrives — re-measuring the whole
    // buffer on every chunk would be quadratic in a large frame.
    const pieces = chunk.split('\n');
    const tail = pieces.pop()!;
    for (const piece of pieces) {
      const line = this.#buffer + piece;
      const bytes = this.#bufferBytes + Buffer.byteLength(piece, 'utf8');
      this.#buffer = '';
      this.#bufferBytes = 0;
      if (this.#discarding) {
        // That was the oversized frame's terminator; the bytes after it are a
        // frame boundary again.
        this.#discarding = false;
        continue;
      }
      if (bytes > this.#maxFrameBytes) continue;
      if (!line.trim()) continue;
      try {
        frames.push(JSON.parse(line));
      } catch {
        // Malformed frame: skip it, keep the link.
      }
    }
    // Whatever is left is one unterminated frame. Past the cap it is a frame we
    // can never read, so it goes — but the whole frames already taken out
    // above are real, and dropping them with it would lose traffic from a link
    // that is otherwise healthy.
    if (!this.#discarding) {
      this.#buffer += tail;
      this.#bufferBytes += Buffer.byteLength(tail, 'utf8');
      if (this.#bufferBytes > this.#maxFrameBytes) this.#discarding = true;
    }
    if (this.#discarding) {
      this.#buffer = '';
      this.#bufferBytes = 0;
    }
    return frames;
  }
}

/** The sole interpreted field in an otherwise opaque peer answer. */
export function routedPtyId(result: unknown): string | null {
  const ptyId = (result as { ptyId?: unknown } | null | undefined)?.ptyId;
  return typeof ptyId === 'string' ? ptyId : null;
}

/**
 * The read-only question that picks one owner before `op` mutates the Surface it
 * names, or `null` for an op that may fan out. Its answers carry the routing key.
 */
export function ownerProbe(op: string, params: unknown): { op: string; params: unknown } | null {
  const named = params as { surfaceId?: unknown; op?: unknown } | null;
  if (op === 'surfaceOp' && named?.op === 'attach') return { op, params: { ...named, op: 'resolve' } };
  if (op === 'closeOp') return { op: 'closeOwnerOp', params: { surfaceId: named?.surfaceId } };
  return null;
}

export function forgetPeerRoutes<T>(routes: Map<string, T>, peer: T): string[] {
  const dropped: string[] = [];
  for (const [ptyId, owner] of routes) {
    if (owner !== peer) continue;
    dropped.push(ptyId);
    routes.delete(ptyId);
  }
  return dropped;
}
