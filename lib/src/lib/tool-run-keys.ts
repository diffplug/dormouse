import { keyedToolContent, parseToolAnnounce, parseToolDehydrate, parseToolOpen, parseToolState } from '@dor-tools/api/osc';
import { randomBase64Url } from 'remote-lib-common';
import type { TerminalProtocolEvent } from './terminal-protocol';
import type { ToolEvent } from './tool-events';
import { announcedSaveEndpoint, type ToolSaveEndpoint } from './tool-save-endpoint';

/** A minted launch's key, and what the owner has read since the mint. */
interface Launch {
  key: string;
  /** Minted at a prompt, or one was read since: the next prompt start means
   *  the line it was typed on was abandoned. */
  prompted: boolean;
  /** Its run's command start was read, which a redemption can overtake. */
  started: boolean;
}

/** The shortest start of the live key `redact` holds back at the end of a
 *  read: fewer of its characters than this can reach the output. */
const HELD_KEY_START = 4;

/**
 * The keys of one PTY generation's Tool runs, at its owner
 * (`docs/specs/dor-tool.md` -> OSC 367). The host mints a one-time launch id as
 * it types a Tool's command; `dor __run-tool` redeems it over the control
 * socket for the run's key, which the Tool reads from `DOR_TOOL_KEY`. Only a
 * message carrying the live key is acted on. A key retires at its run's
 * command finish, the next command start, or a prompt, and a launch whose line
 * was abandoned at its prompt is spent; the boundaries come from the owner's
 * parse, in stream order with the messages.
 */
export class ToolRunKeys {
  /** Minted, not yet redeemed, by launch id. */
  readonly #launches = new Map<string, Launch>();
  /** The redeemed launch whose key the owner acts under. */
  #live: Launch | null = null;
  /** The last boundary read was a prompt's. */
  #atPrompt = false;
  /** The last run's `serve` and `state`, until the next start: what a replay records. */
  #reports: { toolAnnounce?: ToolEvent; toolState?: ToolEvent } = {};
  #saveEndpoint: ToolSaveEndpoint | null = null;
  /** `redact`'s held start of a key, and the end of what it last let through. */
  #held = '';
  #passed = '';

  constructor(private readonly emit: (event: ToolEvent) => void) {}

  /** The save endpoint the live run announced. */
  get saveEndpoint(): ToolSaveEndpoint | null { return this.#live ? this.#saveEndpoint : null; }

  /** The last run's `serve` and `state`, as a replay records them. */
  reports(): ToolEvent[] {
    return Object.values(this.#reports);
  }

  /** A launch id for the Tool run the host is about to type: 128 bits, hex,
   *  so no shell reads it as an option. The key is 128 bits of base64url. */
  mint(): string {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    this.#launches.set(id, { key: randomBase64Url(16), prompted: this.#atPrompt, started: false });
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
      const type = event.event.type;
      if (type === 'commandStart') {
        // A start after a launch's own is a later run's.
        this.#keep((launch) => !launch.started, { started: true });
        this.#atPrompt = false;
        this.#reports = {};
        this.#saveEndpoint = null;
        this.emit({ kind: 'toolRunStart' });
      } else if (type === 'commandFinish') {
        this.#keep((launch) => !launch.started);
        this.#atPrompt = false;
      } else if (type === 'promptStart' || type === 'promptEnd') {
        // A run is over at a prompt, and a line abandoned at its prompt never
        // starts; a redemption that overtook its own prompt's end outlives it.
        this.#keep((launch) => !launch.started && !(type === 'promptStart' && launch.prompted), { prompted: true });
        this.#atPrompt = true;
      }
    }
  }

  /** One OSC 367 body the owner's splitter took: acted on under the live key, else dropped. */
  message(body: string): void {
    // An empty key never matches.
    const content = keyedToolContent(body, this.#live?.key ?? '');
    if (content === null) return;
    const announce = parseToolAnnounce(content);
    if (announce) {
      this.#saveEndpoint = announcedSaveEndpoint(this.#saveEndpoint, announce);
      return this.emit(this.#reports.toolAnnounce = { kind: 'toolAnnounce', announce });
    }
    const state = parseToolState(content);
    if (state) return this.emit(this.#reports.toolState = { kind: 'toolState', state });
    const open = parseToolOpen(content);
    if (open) return this.emit({ kind: 'toolOpen', open });
    const dehydrate = parseToolDehydrate(content);
    if (dehydrate) this.emit({ kind: 'toolDehydrate', dehydrate });
  }

  /**
   * One read's output without the live key, before anything stores or forwards
   * it: a backstop for a Tool message that another writer's byte cut short,
   * leaving its key in the output. A start of the key ending a read is held
   * until the next read shows whether the key goes on.
   */
  redact(text: string): string {
    let out = this.#held + text;
    this.#held = '';
    const key = this.#live?.key;
    if (!key) return out;
    // The rest of a key whose start already went out.
    for (let k = Math.min(this.#passed.length, key.length - 1); k > 0; k--) {
      if (this.#passed.endsWith(key.slice(0, k)) && out.startsWith(key.slice(k))) {
        out = out.slice(key.length - k);
        break;
      }
    }
    if (out.includes(key)) out = out.split(key).join('');
    for (let k = Math.min(out.length, key.length - 1); k >= HELD_KEY_START; k--) {
      if (out.endsWith(key.slice(0, k))) {
        this.#held = out.slice(-k);
        out = out.slice(0, -k);
        break;
      }
    }
    this.#passed = (out.length < key.length ? this.#passed + out : out).slice(1 - key.length);
    return out;
  }

  /** Keeps the live and the minted launches `keep` holds for, and marks the kept with `mark`. */
  #keep(keep: (launch: Launch) => boolean, mark?: Partial<Launch>): void {
    if (this.#live && !keep(this.#live)) this.#live = null;
    for (const [id, launch] of this.#launches) if (!keep(launch)) this.#launches.delete(id);
    for (const launch of [this.#live, ...this.#launches.values()]) if (launch) Object.assign(launch, mark);
  }
}
