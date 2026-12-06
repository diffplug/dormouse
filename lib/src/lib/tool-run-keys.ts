import { keyedToolContent, parseToolAnnounce, parseToolDehydrate, parseToolOpen, parseToolState } from '@dor-tools/api/osc';
import type { TerminalProtocolEvent } from './terminal-protocol';
import type { ToolEvent } from './tool-events';
import { announcedSaveEndpoint, type ToolSaveEndpoint } from './tool-save-endpoint';

/** A launch id: what the host types into the shell, redeemed once for the run's key. */
export const TOOL_LAUNCH_ID = /^[0-9a-f]{32}$/;

function randomBytes(length: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

/** 128 bits, base64url (`validToolKey`). */
function newKey(): string {
  let binary = '';
  for (const byte of randomBytes(16)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The keys of one PTY generation's Tool runs, at its owner
 * (`docs/specs/dor-tool.md` -> OSC 367). The host mints a one-time launch id as
 * it types a Tool's command; the shell redeems it over the control socket for
 * the run's key, which the Tool reads from `DOR_TOOL_KEY`. Only a message
 * carrying the live key is acted on. The key retires at the run's command
 * finish, or at the next command start after its own; the boundaries come from
 * the owner's parse, in stream order with the messages.
 */
export class ToolRunKeys {
  /** Minted, not yet redeemed: each id's key, and whether its run's start has been read. */
  readonly #launches = new Map<string, { key: string; started: boolean }>();
  /** The live run's key; `started` once its command start has been read, which
   *  a redemption can overtake. */
  #live: { key: string; started: boolean } | null = null;
  /** The last run's `serve` and `state`, until the next start: what a replay records. */
  #announce: ToolEvent | null = null;
  #state: ToolEvent | null = null;
  #saveEndpoint: ToolSaveEndpoint | null = null;

  constructor(private readonly emit: (event: ToolEvent) => void) {}

  /** The save endpoint the live run announced. */
  get saveEndpoint(): ToolSaveEndpoint | null { return this.#live ? this.#saveEndpoint : null; }

  /** The last run's `serve` and `state`, as a replay records them. */
  reports(): ToolEvent[] {
    return [this.#announce, this.#state].filter((event): event is ToolEvent => event !== null);
  }

  /** A launch id for the Tool run the host is about to type. */
  mint(): string {
    const id = Array.from(randomBytes(16), (byte) => byte.toString(16).padStart(2, '0')).join('');
    this.#launches.set(id, { key: newKey(), started: false });
    return id;
  }

  /** The key of `launch`, once: it becomes the live run's. Null for an unknown or spent id. */
  redeem(launch: string): string | null {
    const minted = this.#launches.get(launch);
    if (!minted) return null;
    this.#launches.delete(launch);
    this.#live = minted;
    return minted.key;
  }

  /** One parse's events, folded in stream order: each start reaches the
   *  renderer as a `toolRunStart`. */
  fold(events: readonly TerminalProtocolEvent[]): void {
    for (const event of events) {
      if (event.kind !== 'semantic') continue;
      if (event.event.type === 'commandStart') this.#start();
      else if (event.event.type === 'commandFinish') this.#finish();
    }
  }

  /** One OSC 367 body the owner's splitter took: acted on under the live key, else dropped. */
  message(body: string): void {
    const content = this.#live ? keyedToolContent(body, this.#live.key) : null;
    if (content === null) return;
    let event: ToolEvent | null = null;
    const announce = parseToolAnnounce(content);
    if (announce) {
      event = this.#announce = { kind: 'toolAnnounce', announce };
      this.#saveEndpoint = announcedSaveEndpoint(this.#saveEndpoint, announce);
    } else {
      const state = parseToolState(content);
      if (state) event = this.#state = { kind: 'toolState', state };
      else {
        const open = parseToolOpen(content);
        const dehydrate = open ? null : parseToolDehydrate(content);
        event = open ? { kind: 'toolOpen', open } : dehydrate ? { kind: 'toolDehydrate', dehydrate } : null;
      }
    }
    if (event) this.emit(event);
  }

  #start(): void {
    // A redemption read before its run's start keeps the key through that start.
    if (this.#live?.started === false) this.#live.started = true;
    else this.#live = null;
    for (const [id, launch] of this.#launches) {
      if (launch.started) this.#launches.delete(id);
      else launch.started = true;
    }
    this.#announce = this.#state = this.#saveEndpoint = null;
    this.emit({ kind: 'toolRunStart' });
  }

  #finish(): void {
    this.#live = null;
    for (const [id, launch] of this.#launches) if (launch.started) this.#launches.delete(id);
  }
}
