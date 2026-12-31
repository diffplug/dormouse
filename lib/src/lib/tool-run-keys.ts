import { keyedToolContent, parseToolAnnounce, parseToolChat, parseToolDehydrate, parseToolFiles, parseToolOpen, parseToolState } from '@dor-tools/api/osc';
import { randomBase64Url } from 'remote-lib-common';
import type { TerminalProtocolEvent } from './terminal-protocol';
import type { ToolEvent } from './tool-events';
import { announcedSaveEndpoint, type ToolSaveEndpoint } from './tool-save-endpoint';

/** The launch a replay's launch line may name, and the bare command it
 *  reads as: the PTY owner's, so a renderer re-parsing the raw scrollback
 *  reads that line as the owner did. */
export interface ToolLaunchCommand {
  launch: string;
  command: string;
}

/** `event`, a launch line naming `launch` read as its command; any other
 *  event as it is. */
export function readToolLaunchLine(event: TerminalProtocolEvent, launch: ToolLaunchCommand | null | undefined): TerminalProtocolEvent {
  return event.kind === 'toolLaunchLine' && launch?.launch === event.launch ? { ...event, event: event.read(launch.command) } : event;
}

/** A minted launch: its one-time id and its run's key. */
interface Launch {
  id: string;
  key: string;
  /** The bare command the host types after the key's statement. */
  command: string;
  /** Minted at a prompt, or one was read since: the next prompt start means
   *  the line it was typed on was abandoned. */
  prompted: boolean;
  /** Its run's command start was read, which a redemption can overtake. */
  started: boolean;
  /** Its key was handed out: the live run's, which the owner acts under. */
  redeemed: boolean;
}

/**
 * The keys of one PTY generation's Tool runs, at its owner
 * (`docs/specs/dor-tool.md` -> OSC 367). The host mints a one-time launch id as
 * it types a Tool's command; the line's `dor __tool-key` redeems it over the
 * control socket for the run's key, which the Tool reads from `DOR_TOOL_KEY`.
 * Only a message carrying the live key is acted on. A key retires at its run's
 * command finish, the next command start, a prompt, or the next mint; a newer
 * mint, or a prompt after its line was abandoned, spends a launch. The
 * boundaries come from the owner's parse, in stream order with the messages.
 * A command line or title naming the pending launch reads as its command,
 * however much of it the shell reported.
 */
export class ToolRunKeys {
  /** The latest launch, pending until redeemed, then live. */
  #launch: Launch | null = null;
  /** The last boundary read was a prompt's. */
  #atPrompt = false;
  /** The live or last run's `serve`, `state`, `files`, and `chat`: what a replay records. */
  #reports: { toolAnnounce?: ToolEvent; toolState?: ToolEvent; toolFiles?: ToolEvent; toolChat?: ToolEvent } = {};
  #saveEndpoint: ToolSaveEndpoint | null = null;

  constructor(private readonly emit: (event: ToolEvent) => void) {}

  /** The save endpoint the live run announced. */
  get saveEndpoint(): ToolSaveEndpoint | null { return this.#launch?.redeemed ? this.#saveEndpoint : null; }

  /** The last run's `serve`, `state`, `files`, and `chat`, as a replay records them. */
  reports(): ToolEvent[] {
    return Object.values(this.#reports);
  }

  /** The pending or live launch's id and command, for a replay: the id is
   *  no secret, being on the typed line, and only the key redeems. */
  launchCommand(): ToolLaunchCommand | undefined {
    return this.#launch ? { launch: this.#launch.id, command: this.#launch.command } : undefined;
  }

  /** A launch id for the Tool run the host is about to type to run
   *  `command`, spending any earlier one and retiring the live key, which cmd
   *  has no boundary to retire: 128 bits, hex, so no shell reads it as an
   *  option. The key is 128 bits of base64url. */
  mint(command: string): string {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    this.#launch = { id, key: randomBase64Url(16), command, prompted: this.#atPrompt, started: false, redeemed: false };
    return id;
  }

  /** The key of `launch`, once: it becomes the live run's. Null for an unknown or spent id. */
  redeem(launch: string): string | null {
    const redeemed = this.#launch;
    if (!redeemed || redeemed.redeemed || redeemed.id !== launch) return null;
    redeemed.redeemed = true;
    // A redemption ahead of its run's start begins the run here, so a start
    // its shell reports late (PowerShell without PSReadLine) keeps its reports.
    if (!redeemed.started) this.#startRun();
    return redeemed.key;
  }

  /** One parse's events, folded in stream order, as the rest of the owner
   *  reads them: each start of a new run reaches the renderer as a
   *  `toolRunStart`, and a launch line naming the pending launch reads as its
   *  command. A recalled or edited line names a spent one, and reads as typed. */
  fold(events: readonly TerminalProtocolEvent[]): TerminalProtocolEvent[] {
    return events.map((event) => {
      const launch = this.#launch;
      if (event.kind === 'toolLaunchLine') return readToolLaunchLine(event, launch && { launch: launch.id, command: launch.command });
      if (event.kind !== 'semantic') return event;
      const type = event.event.type;
      if (type === 'commandStart') {
        // A new run, unless a redemption overtook this start of its own; a
        // launch is spent at the second start after it.
        if (!launch?.redeemed || launch.started) this.#startRun();
        if (launch?.started) this.#launch = null;
        else if (launch) launch.started = true;
        this.#atPrompt = false;
      } else if (type === 'commandFinish' || type === 'promptStart' || type === 'promptEnd') {
        // A run is over at its finish or a prompt, and a line abandoned at its
        // prompt never starts; a redemption that overtook its own start outlives the rest.
        if (launch?.started || (type === 'promptStart' && launch?.prompted)) this.#launch = null;
        this.#atPrompt = type !== 'commandFinish';
        if (this.#atPrompt && this.#launch) this.#launch.prompted = true;
      }
      return event;
    });
  }

  /** One OSC 367 body the owner's splitter took: acted on under the live key, else dropped. */
  message(body: string): void {
    // An empty key never matches.
    const content = keyedToolContent(body, this.#launch?.redeemed ? this.#launch.key : '');
    if (content === null) return;
    const announce = parseToolAnnounce(content);
    if (announce) {
      this.#saveEndpoint = announcedSaveEndpoint(this.#saveEndpoint, announce);
      return this.emit(this.#reports.toolAnnounce = { kind: 'toolAnnounce', announce });
    }
    const state = parseToolState(content);
    if (state) return this.emit(this.#reports.toolState = { kind: 'toolState', state });
    const listed = parseToolFiles(content);
    if (listed) return this.emit(this.#reports.toolFiles = { kind: 'toolFiles', files: listed.files });
    const reported = parseToolChat(content);
    if (reported) return this.emit(this.#reports.toolChat = { kind: 'toolChat', chat: reported.chat });
    const open = parseToolOpen(content);
    if (open) return this.emit({ kind: 'toolOpen', open });
    const dehydrate = parseToolDehydrate(content);
    if (dehydrate) this.emit({ kind: 'toolDehydrate', dehydrate });
  }

  /** A new run: the last one's reports retire. */
  #startRun(): void {
    this.#reports = {};
    this.#saveEndpoint = null;
    this.emit({ kind: 'toolRunStart' });
  }
}
