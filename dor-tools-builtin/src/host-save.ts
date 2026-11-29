import type { ToolSaveReply } from 'dor-tools-lib/osc';

/** The route a viewer announces as its `save` path, under its capability prefix. */
export const HOST_SAVE_ROUTE = 'host-save';
/** The route a page polls to be asked to save. */
export const SAVE_POLL_ROUTE = 'save-poll';
/** The name of the meta tag that marks a page whose viewer answers `HOST_SAVE_ROUTE`. */
export const HOST_SAVE_META = 'dor-host-save';

/** What a page's poll answers: `save` names the request it is asked to save in. */
export interface PollAnswer { save?: number }

/** One host save request in flight: the pages asked, those that answered, and the first error. */
interface Round { id: number; asked: number; answered: number; dirty: boolean; error?: string; finish(reply: ToolSaveReply): void }

/**
 * Answers the host's save request by asking the editor's pages to save. A page
 * keeps one `poll` open at a time: it is answered with a request to save, or
 * empty after `holdMs`, and the page's next poll carries that save's outcome.
 * The reply is clean only when every page asked ends clean, and is an error
 * when none is connected within `graceMs` (a page between polls) or one has
 * not answered within `roundMs`.
 */
export function hostSaves({ holdMs = 20_000, roundMs = 10_000, graceMs = 1_000 } = {}) {
  const waiting = new Set<(answer: PollAnswer) => void>();
  let round: Round | null = null;
  let rounds = 0;
  let reply: Promise<ToolSaveReply> | null = null;
  const ask = (current: Round, answer: (answer: PollAnswer) => void) => { current.asked++; answer({ save: current.id }); };

  return {
    /** The host's request; a second request while one is in flight shares it. */
    request(): Promise<ToolSaveReply> {
      return reply ??= new Promise<ToolSaveReply>(resolve => {
        const timers: ReturnType<typeof setTimeout>[] = [];
        const current: Round = { id: ++rounds, asked: 0, answered: 0, dirty: false, finish(result) {
          for (const timer of timers) clearTimeout(timer);
          round = null; reply = null; resolve(result);
        } };
        round = current;
        for (const answer of waiting) ask(current, answer);
        waiting.clear();
        timers.push(setTimeout(() => { if (!current.asked) current.finish({ dirty: true, error: 'The editor is not connected.' }); }, graceMs));
        timers.push(setTimeout(() => current.finish({ dirty: true, error: 'The editor did not finish saving in time.' }), roundMs));
      });
    },
    /** A page's poll, carrying the outcome of the save it was last asked for;
     * `closed` aborts when the page goes away. */
    poll(outcome: unknown, closed: AbortSignal): Promise<PollAnswer> {
      const { saved, dirty, error } = (outcome ?? {}) as Record<string, unknown>;
      const current = round;
      if (current && saved === current.id) {
        current.answered++;
        current.dirty ||= dirty !== false || typeof error === 'string';
        if (typeof error === 'string') current.error ??= error.slice(0, 500);
        if (current.answered === current.asked) current.finish({ dirty: current.dirty, ...current.error === undefined ? {} : { error: current.error } });
      } else if (current) {
        // A page that connected during the request holds edits of its own.
        return new Promise(answer => ask(current, answer));
      }
      return new Promise(answer => {
        const done = (value: PollAnswer) => { clearTimeout(timer); waiting.delete(done); closed.removeEventListener('abort', gone); answer(value); };
        const gone = () => done({});
        const timer = setTimeout(gone, holdMs);
        waiting.add(done);
        closed.addEventListener('abort', gone);
        if (closed.aborted) gone();
      });
    },
  };
}
