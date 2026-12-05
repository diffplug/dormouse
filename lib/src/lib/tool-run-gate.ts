import { parseToolMessage, type ToolMessage } from '@dor-tools/api/protocol';
import type { TerminalProtocolEvent } from './terminal-protocol';
import type { ToolEvent } from './tool-events';
import { announcedSaveEndpoint, type ToolSaveEndpoint } from './tool-save-endpoint';

/** How long a message from a run not yet started waits for its start. */
export const TOOL_RUN_START_WAIT_MS = 5_000;
/** The most such messages held at once; past it the oldest is refused. */
const WAITING_LIMIT = 32;

export type ToolMessageAnswer = { ok: true } | { ok: false; error: string };
/** Every host's answer to a message naming a Session with no live PTY. */
export const NO_SUCH_TERMINAL: ToolMessageAnswer = { ok: false, error: 'no such terminal' };

type Waiting = { message: ToolMessage; answer(result: ToolMessageAnswer): void; timer: ReturnType<typeof setTimeout> };

/**
 * Which channel messages one PTY generation's owner acts on
 * (`docs/specs/dor-tool.md` -> Tool channel): only the running command's, the
 * one `run` it heard first. Command boundaries come from the owner's parse in
 * stream order, so a start retires the previous run before any later message
 * is judged; output can end or begin a run but never send a message.
 */
export class ToolRunGate {
  #running = false;
  /** The `run` bound to the current run, or to the one just ended until the next start. */
  #bound: string | null = null;
  /** Every `run` bound to an earlier run: refused for good. */
  readonly #retired = new Set<string>();
  readonly #waiting: Waiting[] = [];
  /** The bound run's last `serve` and `state`, for a replay. */
  #announce: ToolEvent | null = null;
  #state: ToolEvent | null = null;
  #saveEndpoint: ToolSaveEndpoint | null = null;

  constructor(private readonly emit: (event: ToolEvent) => void) {}

  /** The save endpoint the running run announced, while it runs. */
  get saveEndpoint(): ToolSaveEndpoint | null { return this.#running ? this.#saveEndpoint : null; }

  /** The bound run's last `serve` and `state`, as a replay records them. */
  reports(): ToolEvent[] {
    return [this.#announce, this.#state].filter((event): event is ToolEvent => event !== null);
  }

  /** One parse's events, folded in stream order: each start reaches the
   *  renderer as a `toolRunStart`, followed by the messages that waited for it. */
  fold(events: readonly TerminalProtocolEvent[]): void {
    for (const event of events) {
      if (event.kind !== 'semantic') continue;
      const { type } = event.event;
      if (type === 'commandStart') this.#start();
      else if (type === 'commandFinish' || type === 'promptStart' || type === 'promptEnd') this.#running = false;
    }
  }

  /** A channel message's `params`: acted on, or refused, with the answer for its sender. */
  message(params: unknown): Promise<ToolMessageAnswer> {
    const message = parseToolMessage(params);
    if (!message) return Promise.resolve({ ok: false, error: 'invalid Tool message' });
    // Before its start: ConPTY can deliver the shell's start after the Tool's first message.
    const unstarted = !this.#running && this.#bound !== message.run && !this.#retired.has(message.run);
    if (!unstarted) return Promise.resolve(this.#judge(message));
    return new Promise((answer) => {
      if (this.#waiting.length >= WAITING_LIMIT) this.#refuseWaiting(this.#waiting.shift()!);
      const waiting: Waiting = { message, answer, timer: setTimeout(() => {
        this.#waiting.splice(this.#waiting.indexOf(waiting), 1);
        this.#refuseWaiting(waiting);
      }, TOOL_RUN_START_WAIT_MS) };
      this.#waiting.push(waiting);
    });
  }

  #refuseWaiting(waiting: Waiting): void {
    clearTimeout(waiting.timer);
    waiting.answer({ ok: false, error: 'no Tool run started' });
  }

  #judge(message: ToolMessage): ToolMessageAnswer {
    const { run } = message;
    if (this.#retired.has(run)) return { ok: false, error: 'that Tool run has ended' };
    if (this.#running && this.#bound === null) this.#bound = run;
    if (this.#bound === run) {
      // The run just ended keeps its `run` until the next start, for the
      // `dehydrate` sent on the way out, which can trail the prompt.
      if (!this.#running && message.verb !== 'dehydrate') return { ok: false, error: 'that Tool run has ended' };
      this.#act(message);
      return { ok: true };
    }
    return { ok: false, error: 'not this terminal\'s Tool run' };
  }

  #start(): void {
    if (this.#bound !== null) this.#retired.add(this.#bound);
    this.#bound = null;
    this.#running = true;
    this.#announce = this.#state = this.#saveEndpoint = null;
    this.emit({ kind: 'toolRunStart' });
    for (const waiting of this.#waiting.splice(0)) {
      clearTimeout(waiting.timer);
      waiting.answer(this.#judge(waiting.message));
    }
  }

  #act(message: ToolMessage): void {
    let event: ToolEvent;
    switch (message.verb) {
      case 'serve':
        event = this.#announce = { kind: 'toolAnnounce', announce: message.announce };
        this.#saveEndpoint = announcedSaveEndpoint(this.#saveEndpoint, message.announce);
        break;
      case 'state':
        event = this.#state = { kind: 'toolState', state: message.state };
        break;
      case 'open':
        event = { kind: 'toolOpen', open: message.open };
        break;
      case 'dehydrate':
        event = { kind: 'toolDehydrate', dehydrate: message.dehydrate };
        break;
    }
    this.emit(event);
  }
}
