import type { ToolSaveReply } from 'dor-tools-lib/osc';
import { HttpError } from './viewer-http.js';

/** The route a viewer announces as its `save` path, under its capability prefix. */
export const HOST_SAVE_ROUTE = 'host-save';
/** The route a viewer announces as its `state` path, which only reports. */
export const HOST_STATE_ROUTE = 'host-state';
/** The paths a viewer whose URLs sit under `prefix` announces as `save` and `state`. */
export const hostPaths = (prefix: string) => ({ save: `${prefix}${HOST_SAVE_ROUTE}`, state: `${prefix}${HOST_STATE_ROUTE}` });
/** The route a page polls to be asked to save. */
export const SAVE_POLL_ROUTE = 'save-poll';
/** A page's id: 128 random bits, as `pageId` mints them. */
const PAGE_ID = /^[0-9a-f]{32}$/;

/** An open poll answers empty after this, inside the iframe proxy's 30 s upstream idle timeout. */
const HOLD_MS = 20_000;
/** A page asked must answer within this, inside the host's 15 s `TOOL_SAVE_TIMEOUT_MS`. */
const ROUND_MS = 10_000;
/** The most pages one viewer tracks, and the most departed ones it remembers;
 * a page past it is refused rather than dropping another's edits. */
const PAGE_LIMIT = 64;

/** A fresh page id, for each page load and each restore from the back/forward cache. */
export const pageId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');

/** What a page's poll answers: `save` asks it to save, numbering this ask,
 * which the page's outcome echoes. */
export interface PollAnswer { save?: number }

/** One page, while it holds unsaved edits, a poll, or an ask: `ask` is the
 * save it owes an answer to, `answered` the last ask it answered. */
interface Page { dirty: boolean; poll?: (answer: PollAnswer) => void; ask?: number; answered?: number }

/** One host save request in flight: the number of its first ask, and the reply it builds. */
interface Round { reply: Promise<ToolSaveReply>; from: number; result: ToolSaveReply; finish(): void }

/**
 * One viewer's editor pages, which share its Tool's unsaved state and answer
 * the host's save request. The Tool is dirty while any page last reported
 * dirty: `onDirty` hears the first report and every change. A page leaves only
 * by saying so; silence never clears its edits. A page keeps one `poll` open
 * at a time, answered with an ask to save or empty after `HOLD_MS`, its next
 * poll carrying that save's outcome. A host request asks every dirty page and
 * every polling one, a dirty one between polls as it next polls, and replies
 * clean only when each ends clean, else dirty with the first error, or the
 * timeout's once one has not answered within `ROUND_MS`; with none to ask,
 * clean at once.
 */
export function editorPages(onDirty: (dirty: boolean) => void) {
  const pages = new Map<string, Page>();
  /** Pages that left, whose late reports count for nothing; the oldest forgotten first. */
  const left = new Set<string>();
  let reported: boolean | undefined;
  let round: Round | null = null;
  /** Never reused, so an outcome counts once, and only for the ask it answers:
   * a page retrying a failed poll may send it again, or after its request ended. */
  let asks = 0;

  const valid = (id: unknown): string => {
    if (typeof id !== 'string' || !PAGE_ID.test(id)) throw new HttpError(400);
    return id;
  };
  const entry = (id: string): Page => {
    let page = pages.get(id);
    if (!page) {
      if (pages.size >= PAGE_LIMIT) throw new HttpError(429, 'Too many editor pages are open.');
      pages.set(id, page = { dirty: false });
    }
    return page;
  };
  const tidy = (id: string, page: Page) => { if (pages.get(id) === page && !page.dirty && !page.poll && page.ask === undefined) pages.delete(id); };
  const anyDirty = () => [...pages.values()].some(page => page.dirty);
  /** Asks a dirty or polling page to save, once per round: through its open
   * poll, or its next. A polling page answers from its own state, which a
   * report still on its way has not given the registry. */
  const ask = (page: Page) => {
    if (!round || !(page.dirty || page.poll) || page.ask !== undefined || (page.answered ?? 0) >= round.from) return;
    page.ask = ++asks;
    page.poll?.({ save: page.ask });
  };
  const settle = () => { if (round && ![...pages.values()].some(page => page.ask !== undefined)) round.finish(); };

  return {
    /** The host's request at its `kind`'s route. A state request reads the
     * pages' union, never saving; a save request in flight shares itself. */
    request(kind: 'save' | 'state' = 'save'): Promise<ToolSaveReply> {
      if (kind === 'state') return Promise.resolve({ dirty: anyDirty() });
      if (round) return round.reply;
      if (![...pages.values()].some(page => page.dirty || page.poll)) return Promise.resolve({ dirty: false });
      let resolve!: (reply: ToolSaveReply) => void;
      const current: Round = round = { reply: new Promise(r => { resolve = r; }), from: asks + 1, result: { dirty: false }, finish() {
        clearTimeout(limit);
        round = null;
        for (const [id, page] of pages) { page.ask = undefined; tidy(id, page); }
        resolve(current.result);
      } };
      const limit = setTimeout(() => { current.result = { dirty: true, error: 'The editor did not finish saving in time.' }; current.finish(); }, ROUND_MS);
      for (const page of pages.values()) ask(page);
      return current.reply;
    },
    /** A page's `state` report: `dirty`, or `left` when it goes away. */
    report(page: unknown, state: unknown): void {
      const id = valid(page);
      if (typeof state !== 'boolean' && state !== 'left') throw new HttpError(400);
      if (left.has(id)) return;
      if (state === 'left') {
        // Its edits went with it, and it answers no ask.
        pages.delete(id);
        left.add(id);
        if (left.size > PAGE_LIMIT) left.delete(left.values().next().value!);
      } else {
        const known = entry(id);
        known.dirty = state;
        // A clean page owes no save.
        if (!state && known.ask !== undefined) { known.answered = known.ask; known.ask = undefined; }
        ask(known);
        tidy(id, known);
      }
      const dirty = anyDirty();
      if (dirty !== reported) onDirty(reported = dirty);
      settle();
    },
    /** A page's poll, naming the page and carrying the outcome of the save it
     * was last asked for; `closed` aborts when the page goes away. */
    poll(body: unknown, closed: AbortSignal): Promise<PollAnswer> {
      const { page: from, saved, dirty, error } = (body ?? {}) as Record<string, unknown>;
      const id = valid(from);
      const page = entry(id);
      if (round && page.ask !== undefined && saved === page.ask) {
        round.result.dirty ||= dirty !== false || typeof error === 'string';
        if (typeof error === 'string') round.result.error ??= error.slice(0, 500);
        page.answered = page.ask;
        page.ask = undefined;
        settle();
      }
      // Asked while between polls, or the answer that asked it was lost.
      if (page.ask !== undefined) return Promise.resolve({ save: page.ask });
      page.poll?.({});
      return new Promise(answer => {
        const done = (value: PollAnswer) => {
          clearTimeout(timer);
          closed.removeEventListener('abort', gone);
          if (page.poll === done) { page.poll = undefined; tidy(id, page); }
          answer(value);
        };
        const gone = () => done({});
        const timer = setTimeout(gone, HOLD_MS);
        page.poll = done;
        closed.addEventListener('abort', gone);
        if (closed.aborted) gone();
        else ask(page);
      });
    },
  };
}

export type EditorPages = ReturnType<typeof editorPages>;
