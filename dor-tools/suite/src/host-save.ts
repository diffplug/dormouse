import type { ToolSaveReply } from '@dor-tools/api/osc';
import { HttpError } from './viewer-http.js';

/** The route a viewer announces as its `save` path, under its capability prefix. */
export const HOST_SAVE_ROUTE = 'host-save';
/** The route a page polls to be asked to save. */
export const SAVE_POLL_ROUTE = 'save-poll';
/** A page's id: 128 random bits, as `pageId` mints them. */
const PAGE_ID = /^[0-9a-f]{32}$/;

/** An open poll answers empty after this, inside the iframe proxy's 30 s upstream idle timeout. */
const HOLD_MS = 20_000;
/** A page asked must answer within this, inside the host's 15 s `TOOL_SAVE_TIMEOUT_MS`. */
const ROUND_MS = 10_000;
/** How long a request that finds no poll open waits for a page between polls. */
const GRACE_MS = 1_000;

/** A fresh page id, once per page load. */
export const pageId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');

/** What a page's poll answers: `save` asks it to save, numbering this ask,
 * which the page's outcome echoes. */
export interface PollAnswer { save?: number }

/** One host save request in flight: the number of its first ask, the asks not
 * yet answered, and the reply it builds. */
interface Round { reply: Promise<ToolSaveReply>; from: number; pending: Set<number>; result: ToolSaveReply; finish(reply: ToolSaveReply): void }

/**
 * One viewer's editor pages: the Tool is dirty while any page last reported
 * dirty, and `onDirty` hears the first report, every change, and every dirty report. The host's
 * save request asks the pages to save. A page keeps one `poll` open at a time:
 * it is answered with a request to save, or empty after `HOLD_MS`, and the
 * page's next poll carries that save's outcome. The reply is clean only when
 * every page asked ends clean, and is an error when none is asked within
 * `GRACE_MS` or one has not answered within `ROUND_MS`.
 */
export function editorPages(onDirty: (dirty: boolean) => void) {
  const waiting = new Set<(answer: PollAnswer) => void>();
  /** The pages that last reported dirty. */
  const dirtyPages = new Set<string>();
  let reported: boolean | undefined;
  let round: Round | null = null;
  /** Never reused, so an outcome counts once, and only for the ask it answers:
   * a page retrying a failed poll may send it again, or after its request ended. */
  let asks = 0;
  const ask = (current: Round): PollAnswer => { current.pending.add(++asks); return { save: asks }; };

  return {
    /** The host's request; a second request while one is in flight shares it. */
    request(): Promise<ToolSaveReply> {
      if (round) return round.reply;
      let resolve!: (reply: ToolSaveReply) => void;
      const current: Round = round = { reply: new Promise(r => { resolve = r; }), from: asks + 1, pending: new Set(), result: { dirty: false }, finish(result) {
        clearTimeout(grace); clearTimeout(limit);
        round = null; resolve(result);
      } };
      for (const answer of waiting) answer(ask(current));
      const grace = setTimeout(() => { if (!current.pending.size) current.finish({ dirty: true, error: 'The editor is not connected.' }); }, GRACE_MS);
      const limit = setTimeout(() => current.finish({ dirty: true, error: 'The editor did not finish saving in time.' }), ROUND_MS);
      return current.reply;
    },
    /** A page's `state` report; a page reports clean as it leaves. */
    report(page: unknown, dirty: unknown): void {
      if (typeof page !== 'string' || !PAGE_ID.test(page) || typeof dirty !== 'boolean') throw new HttpError(400);
      if (dirty) dirtyPages.add(page);
      else dirtyPages.delete(page);
      // A dirty report is always heard: the host records the Tool clean after its own save
      // request, whatever a page that vanished without leaving still holds here.
      if (dirty || !!dirtyPages.size !== reported) onDirty(reported = !!dirtyPages.size);
    },
    /** A page's poll, carrying the outcome of the save it was last asked for;
     * `closed` aborts when the page goes away. */
    poll(outcome: unknown, closed: AbortSignal): Promise<PollAnswer> {
      const { saved, dirty, error } = (outcome ?? {}) as Record<string, unknown>;
      const current = round;
      if (current?.pending.delete(saved as number)) {
        current.result.dirty ||= dirty !== false || typeof error === 'string';
        if (typeof error === 'string') current.result.error ??= error.slice(0, 500);
        if (!current.pending.size) current.finish(current.result);
      } else if (current && !(typeof saved === 'number' && saved >= current.from)) {
        // A page that connected during the request holds edits of its own; one
        // repeating an outcome this request already counted does not.
        return Promise.resolve(ask(current));
      }
      return new Promise(answer => {
        const done = (value: PollAnswer) => { clearTimeout(timer); waiting.delete(done); closed.removeEventListener('abort', gone); answer(value); };
        const gone = () => done({});
        const timer = setTimeout(gone, HOLD_MS);
        waiting.add(done);
        closed.addEventListener('abort', gone);
        if (closed.aborted) gone();
      });
    },
  };
}

export type EditorPages = ReturnType<typeof editorPages>;
