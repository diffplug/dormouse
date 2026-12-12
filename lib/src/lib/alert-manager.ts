import { createAlertEpisode, type AlertEpisode } from './alert-episode';
import { cfg } from '../cfg';
import { CODING_AGENTS } from './coding-agents';
import { OutputActivity } from './output-activity';
import {
  attentionRecord,
  createProgramRecords,
  isAttentionState,
  normalizeProgramAttention,
  workingProgress,
  type ProgramAttention,
  type ProgramPhase,
  type ProgramRecord,
  type ProgramRecords,
  type ProgramReport,
} from './program-status';
import {
  commandWatchKey,
  resolveCommandStart,
  DEFAULT_COMMAND_TITLE,
  type TerminalSemanticEvent,
} from './terminal-state';

/** The public Activity status (`docs/specs/alert.md` -> Public State). */
export type SessionStatus = 'ALERT_RINGING' | 'COMMAND_EXIT_ARMED' | 'IDLE';

export const ACTIVITY_NOTIFICATION_SOURCES = ['OSC 7501', 'OSC 9', 'OSC 99', 'OSC 777', 'BEL', 'COMMAND_EXIT'] as const;
export type ActivityNotificationSource = typeof ACTIVITY_NOTIFICATION_SOURCES[number];

export interface ActivityNotification {
  source: ActivityNotificationSource;
  title: string | null;
  body: string | null;
  /** `OSC 7501` only, and always there: the record's attention state and
   *  kind, from which UI picks a fixed phrase (`programStatusPhrase`). */
  status?: ProgramAttention;
}

/**
 * How much a notification says, by its source (`docs/specs/alert.md` ->
 * Clearing And TODO). Read through `richer`, never compared by hand.
 */
const DETAIL_RANK: Record<ActivityNotificationSource, number> = {
  'OSC 7501': 3,
  'OSC 9': 2,
  'OSC 99': 2,
  'OSC 777': 2,
  COMMAND_EXIT: 1,
  BEL: 0,
};

/** `next`, unless `current` says more: at equal rank the later call wins. */
function richer(current: ActivityNotification | null, next: ActivityNotification): ActivityNotification {
  return current !== null && DETAIL_RANK[current.source] > DETAIL_RANK[next.source] ? current : next;
}

function isBlockedDetail(detail: ActivityNotification | null): boolean {
  return detail?.status?.state === 'blocked';
}

export type ProtocolProgressState = 'clear' | 'normal' | 'warning' | 'indeterminate' | 'error';

export interface ProtocolProgressUpdate {
  state: ProtocolProgressState;
  percent: number | null;
}

/** What raised a ring: a program's status, a terminal report, or a command exit. */
type RingSource = 'status' | 'report' | 'exit';

/** The sources a ring holds, or held completions would raise. */
interface Latch {
  /** Status derives its detail from live records. Each other source keeps
   *  its own until an await consumes it. */
  sources: Map<RingSource, ActivityNotification | null>;
}

/** The one ring latch a Session holds (`docs/specs/alert.md` -> Public State). */
interface Ring extends Latch {
  episode: AlertEpisode;
}

interface CommandExitWatch {
  displayCommand: string;
  /** Its `commandWatchKey` names a `CODING_AGENTS` command: the output tracker may run. */
  agent: boolean;
  /** Engaged at its start, or engaged or acknowledged since: its exit may ring. */
  seen: boolean;
}

const AGENT_COMMANDS: ReadonlySet<string> = new Set(CODING_AGENTS.flatMap((agent) => agent.commands));

/** One renderer realm's report (`docs/specs/alert.md` -> Engagement). */
export interface Engagement {
  present: boolean;
  /** The terminal Session this viewer points at, or null. */
  focusId: string | null;
}

/** Why a viewer stopped being present: its inactivity timeout ran out
 *  (`idle`), or its window blurred, hid, or ended (`leave`). */
export type EngagementLapse = 'idle' | 'leave';

/**
 * The shape check a stored notification passes (`docs/specs/alert.md` -> Text
 * And Security): never a sanitizer. An `OSC 7501` one needs its `status`; any
 * other source this build does not know reads as none.
 */
export function normalizeActivityNotification(value: unknown): ActivityNotification | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!(ACTIVITY_NOTIFICATION_SOURCES as readonly string[]).includes(record.source as string)) return null;

  const body = normalizeNotificationTextField(record.body);
  if (record.source === 'OSC 7501') {
    const status = normalizeProgramAttention(record.status);
    return status ? { source: 'OSC 7501', title: null, body, status } : null;
  }
  const title = normalizeNotificationTextField(record.title);
  if (!title && !body) return null;
  return {
    source: record.source as ActivityNotificationSource,
    title,
    body,
  };
}

function normalizeNotificationTextField(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** The attention status of a record in an attention state. */
function attentionOf(record: ProgramRecord): ProgramAttention {
  return { state: record.state as ProgramAttention['state'], kind: record.kind };
}

/** The `status` detail of a record in an attention state. */
function statusNotification(record: ProgramRecord): ActivityNotification {
  return { source: 'OSC 7501', title: null, body: record.msg, status: attentionOf(record) };
}

/** A Session finished something. Dispatched before any suppression or ring decision. */
export type CompletionEvent =
  /** A record landed in an attention state it was not in. */
  | { kind: 'status'; status: ProgramAttention }
  /** `phase` left `working` with no attention record standing: an await's alone. */
  | { kind: 'stopped' }
  | {
      kind: 'commandFinished';
      displayCommand: string;
      exitCode: number | undefined;
      /** The run was seen: engaged at its start, or engaged or acknowledged since. */
      seen: boolean;
    }
  | { kind: 'notification'; notification: ActivityNotification };

/** How much evidence of completion a parked `dor await` will accept. */
export type AwaitUntil = 'rest' | 'exit';

/** Why a resolved await stopped waiting. */
export type AwaitCause = 'blocked' | 'done' | 'error' | 'idle' | 'exit' | 'bell';

export type AwaitOutcome =
  | { kind: 'resolved'; cause: AwaitCause; waitedMs: number }
  | { kind: 'timeout'; waitedMs: number }
  /** The Session's PTY exited, or the Session was removed, before it finished. */
  | { kind: 'died'; waitedMs: number }
  /** `cancel()` was called — or the manager was disposed — before anything else settled it. */
  | { kind: 'cancelled'; waitedMs: number };

export interface AwaitOptions {
  until: AwaitUntil;
  /**
   * Ceiling on the wait. Enforced here, in the host, so no intermediate hop can
   * reap a parked await early and no caller can park forever.
   */
  timeoutMs: number;
}

export interface AwaitHandle {
  promise: Promise<AwaitOutcome>;
  cancel(): void;
}

/** How long an await with nothing running waits for something to start. */
export const AWAIT_GRACE_MS = cfg.alert.awaitGrace;

/** Host-side cap below `setTimeout`'s signed-32-bit overflow boundary. */
export const MAX_AWAIT_TIMEOUT_MS = 24 * 60 * 60 * 1000;

/** One parked await. Owned by the `AlertManager`; see `awaitCompletion`. */
interface AwaitWaiter {
  /** Offer one completion. Returns whether this waiter woke on it. */
  offer(event: CompletionEvent): boolean;
  /** `phase` became `working` (ends a `rest` grace window). */
  onWorking(): void;
  /** A foreground command started (ends any grace window). */
  onCommandStart(): void;
  /** The Session's PTY exited or the Session was removed. */
  die(): void;
  cancel(): void;
}

export interface AlertState {
  /** The unresolved summons' delivery identity. */
  episode: AlertEpisode | null;
  status: SessionStatus;
  /** Set by a look at a ring or by hand, never by a ring opening. */
  todo: boolean;
  /** The ring's detail while ringing, else the TODO's: a blocked ring over a TODO shows the TODO's. */
  notification: ActivityNotification | null;
  /** At least one `dor await` is parked on this Session. Never persisted. */
  awaited: boolean;
  /** What the header's status slot shows (`docs/specs/alert.md` -> Program status). */
  phase: ProgramPhase;
  /** While `working`, the percentage its source gave; else null. */
  progress: number | null;
  /** The Session's `OSC 7501` records: report order, root first. Never persisted. */
  records: readonly ProgramRecord[];
}

const NO_RECORDS: readonly ProgramRecord[] = Object.freeze([]);

export const DEFAULT_ALERT_STATE: AlertState = {
  episode: null,
  status: 'IDLE',
  todo: false,
  notification: null,
  awaited: false,
  phase: null,
  progress: null,
  records: NO_RECORDS,
};

/** One ring latch fed by three sources, the records it derives `status` from,
 *  and the two working sources that only move `phase`. */
interface AlertEntry {
  /** The output tracker: hears output only while a `CODING_AGENTS` command runs unreporting (`onData`). */
  tracker: OutputActivity;
  records: ProgramRecords;
  /** The reporting latch (`docs/specs/alert.md` -> Program status). */
  reporting: boolean;
  /** The live `OSC 9;4` cycle. Never touches the ring, and the ring never touches it. */
  progress: { percent: number | null } | null;
  /** `phase` as last settled, so leaving `working` is seen once (`settle`). */
  phase: ProgramPhase;
  /** Whether that settle was while reporting, so its `working` came from a record, not an inference. */
  phaseReported: boolean;
  ring: Ring | null;
  commandExitWatch: CommandExitWatch | null;
  pendingCommandLine: string | null;
  todo: boolean;
  /** The TODO's detail: null without one. A ring shows its own instead. */
  notification: ActivityNotification | null;
  /** Completions withheld while engaged, already shown as TODO: rung if the user goes idle or leaves the host (`setViewer`), dropped if focus moves on. */
  held: Latch | null;
  /** Pending while the viewer that held it has left, until the host shows whether the user is still here. */
  leaveGrace: ReturnType<typeof setTimeout> | null;
  /** Output and completions before this instant answer the user's own input (`acknowledge`). */
  echoUntil: number;
}

/** Portable Session Activity manager. `dispatchCompletion` is the single
 * observe→claim→ring seam, so await can claim completions before suppression. */
export class AlertManager {
  private entries = new Map<string, AlertEntry>();
  /** Blocks anything the killed generation still emits from recreating a
   * removed entry. Only `restart` — a new PTY generation — clears one. */
  private removed = new Set<string>();
  private awaits = new Map<string, Set<AwaitWaiter>>();
  /** Each present viewer's focus. An absent viewer engages nothing, so it is not kept. */
  private viewers = new Map<string, string | null>();
  private listeners = new Set<(id: string, state: AlertState) => void>();
  private removeListeners = new Set<(id: string) => void>();
  private lastEmitted = new Map<string, AlertState>();
  /** Aux terminal Sessions alert no one until promotion (docs/specs/alert.md → Pane
   *  Header). They still build command state, records, and the tracker, so one
   *  promoted mid-command knows what it is running; everything else — reports,
   *  controls, awaits, completion dispatch, publishing — drops them, so a host
   *  marks the id once instead of guarding each call. */
  private auxTerminals = new Set<string>();
  /** The Session whose parse batch is being applied: it settles and publishes once, at the end (`batch`). */
  private batching: { id: string; dirty: boolean } | null = null;

  setAux(id: string, aux: boolean): void {
    if (aux) this.auxTerminals.add(id);
    else this.auxTerminals.delete(id);
    // Promotion publishes the state the aux terminal built up — nothing that was
    // suppressed, since an aux terminal's completions were never kept. A failed
    // placement's demotion takes back whatever the Session had published.
    if (this.entries.has(id)) this.notify(id);
  }

  // --- State change subscription ---

  onStateChange(listener: (id: string, state: AlertState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * A Session gone for good: every `remove`, whatever state it left, and never
   * a `restart`, whose Session goes on under the same id.
   */
  onRemove(listener: (id: string) => void): () => void {
    this.removeListeners.add(listener);
    return () => this.removeListeners.delete(listener);
  }

  // --- Feed PTY events ---

  /** A chunk that paints reached the renderer. Only the tracker hears it. */
  onData(id: string): void {
    const entry = this.entries.get(id);
    // The echo of the user's own keystroke is not the program working; only an
    // agent in the foreground that reports nothing itself is tracked.
    if (!entry || this.inEchoWindow(entry) || entry.reporting || !entry.commandExitWatch?.agent) return;
    entry.tracker.output();
  }

  onExit(id: string, exitCode?: number): void {
    const entry = this.entries.get(id);
    if (entry) {
      this.finishCommandExitWatch(id, entry, exitCode);
      // Work that ends with the PTY did not stop: whatever still waits dies below.
      entry.phase = null;
      this.settle(id, entry);
    }
    // The command-exit dispatch above already resolved anything waiting on the
    // run that just ended; whatever is still parked is waiting on a Session
    // that no longer exists.
    this.eachWaiter(id, (waiter) => waiter.die());
  }

  /** A write is about to reach the PTY: human input acknowledges. */
  onWrite(id: string, { userInput = false }: { userInput?: boolean } = {}): void {
    if (!userInput) return;
    // The first keystroke can beat any output, and the echo window it opens
    // must cover a bell its echo brings, so the entry comes first.
    this.streamEntry(id);
    this.acknowledge(id, { input: true });
  }

  /** Apply one parse batch: `phase` is judged against where it stood before the batch, and the state published once. */
  batch(id: string, apply: () => void): void {
    this.batching = { id, dirty: false };
    try {
      apply();
    } finally {
      const { dirty } = this.batching;
      this.batching = null;
      const entry = this.entries.get(id);
      if (dirty && entry) this.settle(id, entry);
    }
  }

  // --- Program status (`docs/specs/alert.md` -> Program status) ---

  /** One valid `OSC 7501` report, in stream order. */
  applyProgramReport(id: string, report: ProgramReport): void {
    const entry = this.streamEntry(id);
    if (!entry) return;
    const record = report.op === 'set' ? report.record : null;
    const before = record ? entry.records.list().find((standing) => standing.id === record.id) ?? null : null;
    entry.records.apply(report);
    this.setReporting(entry, entry.records.list().length > 0);
    // Landing in an attention state it was not in is news; the same state
    // re-sent, or a change of title or progress alone, is not.
    const news = record !== null && isAttentionState(record.state)
      && (before === null || before.state !== record.state || before.kind !== record.kind || before.msg !== record.msg);
    this.settle(id, entry);
    if (news) this.dispatchCompletion(id, entry, { kind: 'status', status: attentionOf(record) });
  }

  /** RIS: a full reset drops every record and ends reporting. */
  terminalReset(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.records.dropAll();
    this.setReporting(entry, false);
    this.settle(id, entry);
  }

  /** Starting to report ends every inference the program now speaks for. */
  private setReporting(entry: AlertEntry, reporting: boolean): void {
    if (entry.reporting === reporting) return;
    entry.reporting = reporting;
    if (!reporting) return;
    entry.progress = null;
    entry.tracker.reset();
    // An inferred phase is dropped, not ended: nothing stopped. One a record
    // gave (the latch ended and restarted within one batch) stands.
    if (!entry.phaseReported) entry.phase = null;
  }

  /**
   * After any change that may move `phase` or the records: publish, end a
   * `rest` grace window when work begins, withdraw `status` when no attention
   * record is left, and offer `stopped` when work ends with nothing to show.
   */
  private settle(id: string, entry: AlertEntry): void {
    if (this.deferred(id)) return;
    const was = entry.phase;
    const phase = this.phaseOf(entry);
    entry.phase = phase;
    entry.phaseReported = entry.reporting;
    if (phase === 'working' && was !== 'working') this.eachWaiter(id, (waiter) => waiter.onWorking());
    const attention = attentionRecord(entry.records.list()) !== null;
    if (!attention) {
      this.withdrawRingSource(entry, 'status', 'ring');
      this.withdrawRingSource(entry, 'status', 'held');
    }
    // A hold that showed a blocked record and now shows something else is a TODO now.
    this.holdTodo(entry);
    if (was === 'working' && phase === null && !attention) this.dispatchCompletion(id, entry, { kind: 'stopped' });
    this.notify(id);
  }

  private phaseOf(entry: AlertEntry): ProgramPhase {
    const records = entry.records.list();
    if (records.some((record) => record.state === 'blocked')) return 'blocked';
    // Neither the cycle nor the tracker outlives reporting starting, and the
    // tracker is reset whenever the agent stops being the foreground command.
    if (workingProgress(records) !== null || entry.progress !== null || entry.tracker.busy) return 'working';
    return null;
  }

  private progressOf(entry: AlertEntry, phase: ProgramPhase): number | null {
    if (phase !== 'working') return null;
    return workingProgress(entry.records.list())?.progress ?? entry.progress?.percent ?? null;
  }

  /** What `status` shows while it is a source: the most urgent attention record. */
  private latchDetail(entry: AlertEntry, latch: Latch): ActivityNotification {
    const record = latch.sources.has('status') ? attentionRecord(entry.records.list()) : null;
    // A latch is never empty, and `status` leaves it once no record asks for the user.
    if (record) return statusNotification(record);
    const report = latch.sources.get('report');
    const exit = latch.sources.get('exit');
    return report ? richer(exit ?? null, report) : exit!;
  }

  // --- Completion events ---

  /**
   * Observe -> claim -> ring rule, for every ring source. Every ring rule lives
   * here and nowhere else, so an emit site only has to describe what happened;
   * the decision to bother a human is made once, after the Session's awaits
   * have passed on it. Returns whether an await claimed the event, so it
   * never rings, never sets TODO, and never stores a notification.
   */
  private dispatchCompletion(id: string, entry: AlertEntry, event: CompletionEvent): boolean {
    // An aux terminal's completion reaches no one, and is not kept for promotion.
    if (this.auxTerminals.has(id)) return false;
    // Every await is offered the event, not only the first to take it.
    let claimed = false;
    this.eachWaiter(id, (waiter) => {
      if (waiter.offer(event)) claimed = true;
    });
    if (claimed) return true;

    // A completion inside the echo window answers the keystroke that opened
    // it — a bell on Tab, the exit `Ctrl-C` caused — so it neither rings nor
    // holds. A program's own status is never an echo.
    if (event.kind !== 'status' && this.inEchoWindow(entry)) return false;

    switch (event.kind) {
      case 'status':
        this.deliver(id, entry, 'status', null);
        break;
      case 'commandFinished':
        if (!event.seen) break;
        this.deliver(id, entry, 'exit', {
          source: 'COMMAND_EXIT',
          title: 'Command finished',
          body: formatCommandExitBody(event.displayCommand, event.exitCode),
        });
        break;
      case 'notification':
        this.deliver(id, entry, 'report', event.notification);
        break;
      case 'stopped':
        break;
    }
    return false;
  }

  /** Engaged, a completion is held — a TODO at once, rung if the user goes
   *  idle or leaves the host; otherwise it rings. Publishes. */
  private deliver(id: string, entry: AlertEntry, source: RingSource, detail: ActivityNotification | null): void {
    if (this.isEngaged(id)) this.hold(entry, source, detail);
    else this.raiseRing(entry, source, detail);
    this.notify(id);
  }

  // --- Await ---

  /**
   * Park until this Session finishes what it is doing, then report why the wait
   * ended (`docs/specs/alert.md` -> Await). The caller is `dor await`: a
   * program, not a human, so a completion it consumes is delivered to it
   * instead of ringing anyone.
   *
   * Resolves immediately when the Session is already ringing, consuming only
   * the one ring source it resolved on, or, under `rest`, when a record already
   * asks for the user. Neither acknowledges, so it leaves no TODO and clears none.
   */
  awaitCompletion(id: string, options: AwaitOptions): AwaitHandle {
    if (this.auxTerminals.has(id)) return settledAwait({ kind: 'cancelled', waitedMs: 0 });
    if (
      !Number.isFinite(options.timeoutMs)
      || options.timeoutMs <= 0
      || options.timeoutMs > MAX_AWAIT_TIMEOUT_MS
    ) {
      return settledAwait({ kind: 'cancelled', waitedMs: 0 });
    }

    // Awaiting a Session that has already been removed is the `died` case, not
    // a reason to recreate its entry and park on a PTY nobody will ever feed.
    if (this.removed.has(id)) return settledAwait({ kind: 'died', waitedMs: 0 });

    const entry = this.getOrCreateEntry(id);
    const startedAt = Date.now();

    const latchedCause = this.consumeAwaitableSource(entry, 'ring', options.until)
      ?? this.consumeAwaitableSource(entry, 'held', options.until);
    if (latchedCause !== null) {
      this.notify(id);
      return settledAwait({ kind: 'resolved', cause: latchedCause, waitedMs: 0 });
    }
    const standing = options.until === 'rest' ? attentionRecord(entry.records.list()) : null;
    if (standing) return settledAwait({ kind: 'resolved', cause: standing.state as AwaitCause, waitedMs: 0 });

    let settled = false;
    let resolveOutcome!: (outcome: AwaitOutcome) => void;
    const promise = new Promise<AwaitOutcome>((resolve) => {
      resolveOutcome = resolve;
    });
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;

    const settle = (outcome: AwaitOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(graceTimer);
      clearTimeout(timeoutTimer);
      this.dropWaiter(id, waiter);
      resolveOutcome(outcome);
      // `awaited` may have just gone false.
      this.notify(id);
    };

    const waiter: AwaitWaiter = {
      offer: (event) => {
        const cause = awaitCauseFor(options.until, event);
        if (cause === null) return false;
        settle({ kind: 'resolved', cause, waitedMs: Date.now() - startedAt });
        return true;
      },
      onWorking: () => {
        if (options.until === 'rest') clearTimeout(graceTimer);
      },
      // Under either condition: a command that starts silently is still
      // running, so `idle` ("nothing was running") would be wrong.
      onCommandStart: () => clearTimeout(graceTimer),
      die: () => settle({ kind: 'died', waitedMs: Date.now() - startedAt }),
      cancel: () => settle({ kind: 'cancelled', waitedMs: Date.now() - startedAt }),
    };

    this.addWaiter(id, waiter);

    // Is there anything to wait for? A running foreground command answers yes
    // outright, and so, under `rest`, does work in progress. Otherwise give the
    // Session one grace window to start something, and call it `idle` if
    // nothing does.
    const working = options.until === 'rest' && this.phaseOf(entry) === 'working';
    if (entry.commandExitWatch === null && !working) {
      graceTimer = setTimeout(() => {
        settle({ kind: 'resolved', cause: 'idle', waitedMs: Date.now() - startedAt });
      }, AWAIT_GRACE_MS);
    }

    timeoutTimer = setTimeout(() => {
      settle({ kind: 'timeout', waitedMs: Date.now() - startedAt });
    }, options.timeoutMs);

    this.notify(id);
    return { promise, cancel: () => waiter.cancel() };
  }

  /**
   * Consume the source an await arriving right now would resolve on from one
   * latch, if any: the ring first, else a hold, so a completion the user
   * happened to be looking at answers a program the same as one nobody saw.
   * Only that source is withdrawn. `exit` is skipped while a command runs,
   * since a latch outlives the run it describes (`docs/specs/alert.md` -> Await).
   */
  private consumeAwaitableSource(entry: AlertEntry, latch: 'ring' | 'held', until: AwaitUntil): AwaitCause | null {
    if (until === 'rest') {
      // `status` is a source only while an attention record stands.
      if (this.withdrawRingSource(entry, 'status', latch)) return attentionRecord(entry.records.list())!.state as AwaitCause;
      if (this.withdrawRingSource(entry, 'report', latch)) return 'bell';
    }
    if (entry.commandExitWatch === null && this.withdrawRingSource(entry, 'exit', latch)) return 'exit';
    return null;
  }

  private addWaiter(id: string, waiter: AwaitWaiter): void {
    let waiters = this.awaits.get(id);
    if (!waiters) {
      waiters = new Set();
      this.awaits.set(id, waiters);
    }
    waiters.add(waiter);
  }

  private dropWaiter(id: string, waiter: AwaitWaiter): void {
    const waiters = this.awaits.get(id);
    if (waiters?.delete(waiter) && waiters.size === 0) this.awaits.delete(id);
  }

  private eachWaiter(id: string, visit: (waiter: AwaitWaiter) => void): void {
    // Snapshot: settling removes the waiter from the set being walked.
    for (const waiter of [...(this.awaits.get(id) ?? [])]) visit(waiter);
  }

  // --- Terminal reports ---

  /** `BEL`, `OSC 9`, `OSC 99`, `OSC 777`: nothing while the program reports its own status. */
  notifyFromProtocol(id: string, notification: ActivityNotification): void {
    if (this.auxTerminals.has(id)) return;
    const entry = this.streamEntry(id);
    if (!entry || entry.reporting) return;
    const normalized = normalizeActivityNotification(notification);
    if (!normalized) return;

    this.dispatchCompletion(id, entry, { kind: 'notification', notification: normalized });
  }

  /** `OSC 9;4`: a working source while not reporting, never a completion. */
  updateProtocolProgress(id: string, progress: ProtocolProgressUpdate): void {
    const entry = this.streamEntry(id);
    if (!entry || entry.reporting) return;
    const ends = progress.state === 'clear' || progress.state === 'error' || (progress.state === 'normal' && progress.percent === 100);
    entry.progress = ends ? null : { percent: progress.percent };
    this.settle(id, entry);
  }

  // --- Command-exit ---

  applyTerminalSemanticEvents(id: string, events: TerminalSemanticEvent[]): void {
    if (events.length === 0) return;
    const entry = this.streamEntry(id);
    if (!entry) return;

    for (const event of events) {
      switch (event.type) {
        case 'commandLine':
          entry.pendingCommandLine = event.commandLine;
          break;
        case 'commandStart':
          this.startCommandExitWatch(id, entry, event);
          this.settle(id, entry);
          break;
        case 'commandFinish':
          this.finishCommandExitWatch(id, entry, event.exitCode);
          this.settle(id, entry);
          break;
        case 'promptStart':
        case 'promptEnd':
          // A prompt means nothing is in the foreground any more, even if the
          // shell never sent a finish event.
          this.finishCommandExitWatch(id, entry, undefined);
          this.settle(id, entry);
          break;
      }
    }
  }

  private startCommandExitWatch(
    id: string,
    entry: AlertEntry,
    event: Extract<TerminalSemanticEvent, { type: 'commandStart' }>,
  ): void {
    entry.records.dropAll();
    this.endRun(entry);
    const resolved = resolveCommandStart(entry.pendingCommandLine, event);
    entry.pendingCommandLine = null;
    const key = resolved.rawCommandLine === null ? null : commandWatchKey(resolved.rawCommandLine);
    entry.commandExitWatch = {
      displayCommand: resolved.displayCommand,
      agent: key !== null && AGENT_COMMANDS.has(key),
      seen: this.isEngaged(id),
    };
    this.eachWaiter(id, (waiter) => waiter.onCommandStart());
  }

  /** A finish, a prompt, or PTY exit: the command's end, then the boundary's drops. */
  private finishCommandExitWatch(
    id: string,
    entry: AlertEntry,
    exitCode: number | undefined,
  ): void {
    const watch = entry.commandExitWatch;
    entry.commandExitWatch = null;
    entry.pendingCommandLine = null;

    // Every finish is observable, including the unseen ones that can never
    // ring and the engaged ones it holds — the ring rule is what filters them.
    if (watch !== null) {
      this.dispatchCompletion(id, entry, {
        kind: 'commandFinished',
        displayCommand: watch.displayCommand,
        exitCode,
        seen: watch.seen,
      });
    }
    entry.records.dropAtFinish();
    this.endRun(entry);
  }

  /**
   * A command boundary: reporting, a cycle the program never closed, and the
   * tracker's history go with it, so one run's never leaks into the next. The
   * caller settles.
   */
  private endRun(entry: AlertEntry): void {
    entry.reporting = false;
    entry.progress = null;
    entry.tracker.reset();
  }

  /**
   * The one path every ring takes (`docs/specs/alert.md` -> Clearing And TODO),
   * whatever the source. Opening a ring starts an episode and shows its own
   * detail, leaving TODO alone; a source joining an active ring enriches that
   * same summons, its detail shown only if at least as rich as what is shown.
   */
  private raiseRing(entry: AlertEntry, source: RingSource, detail: ActivityNotification | null): void {
    const ring = entry.ring ??= { episode: createAlertEpisode(), sources: new Map() };
    joinLatch(ring, source, detail);
  }

  /**
   * An await answers one source, or no record asks for the user any more,
   * taking it off the ring or the hold. Never an acknowledgement: a ring left
   * empty goes, leaving no TODO; a hold left empty goes, leaving the TODO it
   * set. Returns whether the source was there.
   */
  private withdrawRingSource(entry: AlertEntry, source: RingSource, latch: 'ring' | 'held'): boolean {
    const ring = entry[latch];
    if (!ring?.sources.delete(source)) return false;
    if (ring.sources.size === 0) entry[latch] = null;
    return true;
  }

  /**
   * A user verb stops the summons: the ring goes with whatever was held. TODO
   * is the caller's to decide, from the ring returned.
   */
  private clearRingForUser(entry: AlertEntry): Ring | null {
    const { ring } = entry;
    entry.ring = null;
    entry.held = null;
    return ring;
  }

  /** A look at a ring: it becomes a TODO showing what the ring showed — its
   *  detail replaces the TODO's outright, unlike a hold's — unless that is a
   *  blocked record, which the phase already shows until it moves on. */
  private ringToTodo(entry: AlertEntry, ring: Ring | null): void {
    if (ring === null) return;
    const detail = this.latchDetail(entry, ring);
    if (isBlockedDetail(detail)) return;
    entry.todo = true;
    entry.notification = detail;
  }

  /** Stop everything that could still fire for an entry on its way out. */
  private disposeEntry(entry: AlertEntry): void {
    entry.tracker.dispose();
    this.endLeaveGrace(entry);
  }

  // --- Engagement (`docs/specs/alert.md` -> Engagement) ---

  /** Some present viewer points at `id`: all the ring rules read, and what
   *  keeps a spoken alarm from the pane the user is looking at. */
  isEngaged(id: string): boolean {
    for (const focusId of this.viewers.values()) {
      if (focusId === id) return true;
    }
    return false;
  }

  /**
   * One renderer realm's presence and focus, as its reporter computed them.
   * How a Session stops being engaged decides what it does with the
   * completions it held: an `idle` lapse rings them, a `leave` rings them once
   * the whole host is absent, and focus moving on leaves only their TODO.
   */
  setViewer(viewerId: string, state: Engagement, lapse?: EngagementLapse): void {
    // Revalidated: in VS Code the shape crosses from the webview.
    const focusId = typeof state?.focusId === 'string' ? state.focusId : null;
    const before = this.viewers.get(viewerId);
    const after = state?.present === true ? focusId : undefined;
    if (before === after) return;
    // Only this viewer moved, so only the Sessions it pointed at can change.
    const touched = [...new Set([before, after])]
      .filter((id): id is string => typeof id === 'string')
      .map((id) => ({ id, was: this.isEngaged(id) }));
    if (after === undefined) this.viewers.delete(viewerId);
    else this.viewers.set(viewerId, after);

    for (const { id, was } of touched) {
      const entry = this.entries.get(id);
      if (!entry || this.isEngaged(id) === was) continue;
      // Back within the grace, an aux terminal too: a stale grace would drop the next hold.
      if (!was) this.endLeaveGrace(entry);
      if (this.auxTerminals.has(id)) continue;
      if (!was) {
        this.markSeen(entry);
      } else if (after !== undefined) {
        // Focus moved on while present: the user saw it, so the TODO the hold
        // set is enough.
        entry.held = null;
      } else if (lapse === 'idle') {
        this.escalateHeld(id, entry);
      } else {
        this.startLeaveGrace(id, entry);
      }
      // COMMAND_EXIT_ARMED is derived from engagement.
      this.notify(id);
    }
  }

  /** The realm is gone: a disengage for whatever it pointed at. */
  removeViewer(viewerId: string): void {
    this.setViewer(viewerId, { present: false, focusId: null }, 'leave');
  }

  viewerIds(): string[] {
    return [...this.viewers.keys()];
  }

  /**
   * A human interacted with the Session. Both kinds clear the ring
   * (`clearRingForUser`) and whatever it held, and mark the running command
   * seen; without `input` a cleared ring becomes a TODO, while `input` — keys,
   * a paste, a drop, acknowledged as the host writes them — turns TODO off and
   * opens the echo window, an aux terminal's included, since its tracker runs. Never creates an
   * entry: an id with none — a browser Surface — has nothing to clear.
   */
  acknowledge(id: string, { input }: { input: boolean }): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (input) entry.echoUntil = Date.now() + cfg.alert.echoWindow;
    if (this.auxTerminals.has(id)) return;
    this.markSeen(entry);
    if (input) {
      this.setTodoForUser(id, entry, false);
      return;
    }
    this.ringToTodo(entry, this.clearRingForUser(entry));
    this.notify(id);
  }

  private markSeen(entry: AlertEntry): void {
    if (entry.commandExitWatch) entry.commandExitWatch.seen = true;
  }

  private inEchoWindow(entry: AlertEntry): boolean {
    return Date.now() < entry.echoUntil;
  }

  /** The user is looking: the completion is a TODO already, kept to ring if
   *  they go idle or leave the host — unless it shows a blocked record. */
  private hold(entry: AlertEntry, source: RingSource, detail: ActivityNotification | null): void {
    joinLatch(entry.held ??= { sources: new Map() }, source, detail);
    this.holdTodo(entry);
  }

  /** A hold's TODO: on at once, with what the hold shows, unless that is a blocked record. */
  private holdTodo(entry: AlertEntry): void {
    if (entry.held === null) return;
    const shown = this.latchDetail(entry, entry.held);
    if (isBlockedDetail(shown)) return;
    entry.todo = true;
    entry.notification = richer(entry.notification, shown);
  }

  /**
   * The viewer holding it left — a blur, a hide, its realm ending. Ring what it
   * held only if the user left the whole host; another viewer still present (the
   * VS Code window around a webview, another Dormouse window) means focus moved
   * on. The grace lets that viewer's own report land first.
   */
  private startLeaveGrace(id: string, entry: AlertEntry): void {
    this.endLeaveGrace(entry);
    if (entry.held === null) return;
    entry.leaveGrace = setTimeout(() => {
      entry.leaveGrace = null;
      if (this.viewers.size === 0) this.escalateHeld(id, entry);
      else entry.held = null;
    }, cfg.alert.leaveGrace);
  }

  private endLeaveGrace(entry: AlertEntry): void {
    if (entry.leaveGrace === null) return;
    clearTimeout(entry.leaveGrace);
    entry.leaveGrace = null;
  }

  /**
   * The user went idle, or left the host: each held source takes the path it
   * would have taken unengaged, with the held detail. A Session made an aux
   * terminal since the hold drops them, as `dispatchCompletion` drops an aux
   * terminal's fresh completion: an aux terminal never rings.
   */
  private escalateHeld(id: string, entry: AlertEntry): void {
    const held = entry.held;
    if (held === null) return;
    entry.held = null;
    if (this.auxTerminals.has(id)) return;
    for (const [source, detail] of held.sources) this.deliver(id, entry, source, detail);
  }

  // --- Alert controls ---

  dismissAlert(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;

    // Dismissing a ring leaves a TODO behind, so the summons is not lost. With
    // nothing ringing or held, nothing changes and `notify` publishes nothing.
    this.ringToTodo(entry, this.clearRingForUser(entry));
    this.notify(id);
  }

  // --- Todo controls ---

  toggleTodo(id: string): void {
    if (this.auxTerminals.has(id)) return;
    const entry = this.streamEntry(id);
    if (!entry) return;
    this.setTodoForUser(id, entry, !entry.todo);
  }

  clearTodo(id: string): void {
    if (this.auxTerminals.has(id)) return;
    const entry = this.streamEntry(id);
    if (entry) this.setTodoForUser(id, entry, false);
  }

  /** A TODO verb: the ring goes, on keeps the ring's detail, and off drops the
   *  notification. `notify` dedupes unchanged state. */
  private setTodoForUser(id: string, entry: AlertEntry, todo: boolean): void {
    const ring = this.clearRingForUser(entry);
    if (todo && ring) entry.notification = this.latchDetail(entry, ring);
    entry.todo = todo;
    if (!todo) entry.notification = null;
    this.notify(id);
  }

  // --- Query ---

  getState(id: string): AlertState {
    const entry = this.entries.get(id);
    if (!entry || this.auxTerminals.has(id)) return DEFAULT_ALERT_STATE;
    const phase = this.phaseOf(entry);
    const ringDetail = entry.ring && this.latchDetail(entry, entry.ring);
    return {
      status: this.getProjectedStatus(id, entry),
      todo: entry.todo,
      notification: ringDetail && !(entry.todo && isBlockedDetail(ringDetail)) ? ringDetail : entry.notification,
      awaited: this.awaits.has(id),
      episode: entry.ring?.episode ?? null,
      phase,
      progress: this.progressOf(entry, phase),
      records: entry.records.list(),
    };
  }

  /** Whether `id` has state to publish: an entry that is not an aux terminal's.
   *  Exactly the ids {@link getAllStates} answers. */
  has(id: string): boolean {
    return this.entries.has(id) && !this.auxTerminals.has(id);
  }

  getAllStates(): Map<string, AlertState> {
    const result = new Map<string, AlertState>();
    for (const [id] of this.entries) {
      if (!this.auxTerminals.has(id)) result.set(id, this.getState(id));
    }
    return result;
  }

  /**
   * The host is about to stop this Session's run itself — a reap, an in-place
   * restart, a preview retarget (`docs/specs/alert.md` -> Command-exit Track)
   * — so its end is no news: forget its command, cycle, and tracker without
   * ringing. Records, the ring, and TODO stay.
   */
  silenceRun(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.commandExitWatch = null;
    entry.pendingCommandLine = null;
    entry.progress = null;
    entry.tracker.reset();
    this.settle(id, entry);
  }

  remove(id: string): void {
    this.discard(id);
    for (const listener of this.removeListeners) listener(id);
  }

  /**
   * A new PTY generation under `id`: what the old one left goes as on
   * `remove`, but no tombstone, since the output about to arrive is the new
   * Session's own, and no removal, since the Session lives on.
   */
  restart(id: string): void {
    this.discard(id);
    this.removed.delete(id);
  }

  private discard(id: string): void {
    this.removed.add(id);
    // Nobody parked here has anything left to wait for.
    this.eachWaiter(id, (waiter) => waiter.die());
    const entry = this.entries.get(id);
    if (entry) {
      this.disposeEntry(entry);
      this.entries.delete(id);
      this.notify(id);
    }
    this.auxTerminals.delete(id);
  }

  /**
   * Seed a new PTY generation from a persisted session (cold-start restore),
   * straight after `restart`: only the TODO reminder and its notification
   * detail survive, and the fresh entry holds nothing else to resurrect.
   */
  seed(id: string, state: { todo: unknown; notification?: unknown }): void {
    if (this.auxTerminals.has(id)) return;
    const entry = this.getOrCreateEntry(id);
    entry.todo = state.todo === true;
    entry.notification = entry.todo ? normalizeActivityNotification(state.notification) : null;
    this.notify(id);
  }

  dispose(): void {
    // Settled first, while listeners are still attached: a parked caller that
    // never hears an outcome absorbed a completion it never delivered.
    for (const id of [...this.awaits.keys()]) this.eachWaiter(id, (waiter) => waiter.cancel());
    for (const entry of this.entries.values()) {
      this.disposeEntry(entry);
    }
    this.entries.clear();
    this.removed.clear();
    this.auxTerminals.clear();
    this.awaits.clear();
    this.viewers.clear();
    this.listeners.clear();
    this.removeListeners.clear();
    this.lastEmitted.clear();
  }

  // --- Internals ---

  /**
   * The entry an event or control should feed, or `null` if the Session was
   * removed and no new generation has claimed the id since. Such an event may
   * still be a live Session's first, so the entry is created on demand — but a
   * retired one must not be rebuilt by what was already on its way when the
   * pane was killed (see `removed`).
   */
  private streamEntry(id: string): AlertEntry | null {
    if (this.removed.has(id)) return null;
    return this.getOrCreateEntry(id);
  }

  private getProjectedStatus(id: string, entry: AlertEntry): SessionStatus {
    if (entry.ring !== null) return 'ALERT_RINGING';
    // Armed: a seen command running while nobody engages it.
    if (entry.commandExitWatch?.seen && !this.isEngaged(id)) return 'COMMAND_EXIT_ARMED';
    return 'IDLE';
  }

  private getOrCreateEntry(id: string): AlertEntry {
    let entry = this.entries.get(id);
    if (!entry) {
      const created: AlertEntry = {
        tracker: new OutputActivity({ onChange: () => this.settle(id, created) }),
        records: createProgramRecords(),
        reporting: false,
        progress: null,
        phase: null,
        phaseReported: false,
        ring: null,
        commandExitWatch: null,
        pendingCommandLine: null,
        todo: false,
        notification: null,
        held: null,
        leaveGrace: null,
        echoUntil: 0,
      };
      entry = created;
      this.entries.set(id, entry);
    }
    return entry;
  }

  /** Inside `id`'s batch: noted, for its end to settle. */
  private deferred(id: string): boolean {
    if (this.batching?.id !== id) return false;
    this.batching.dirty = true;
    return true;
  }

  private notify(id: string): void {
    if (this.deferred(id)) return;
    const state = this.getState(id);
    // A realm holds the default for a Session it has heard nothing of, and an
    // aux terminal publishes only that: never send what a realm already holds.
    if (alertStatesEqual(this.lastEmitted.get(id) ?? DEFAULT_ALERT_STATE, state)) {
      if (!this.entries.has(id)) this.lastEmitted.delete(id);
      return;
    }
    if (this.entries.has(id)) {
      this.lastEmitted.set(id, state);
    } else {
      this.lastEmitted.delete(id);
    }
    for (const listener of this.listeners) {
      listener(id, state);
    }
  }
}

/** Add a source to a latch, keeping its richest detail. */
function joinLatch(latch: Latch, source: RingSource, detail: ActivityNotification | null): void {
  latch.sources.set(source, detail ? richer(latch.sources.get(source) ?? null, detail) : null);
}

/**
 * Whether any realm could tell two states apart. Realms read whether it rings,
 * the episode, TODO, its detail, `awaited`, and the program status; the rest
 * of `status` moves on every engagement edge, and publishing that alone costs
 * an IPC message and every pane header a re-render with nothing to show, so
 * it rides along on the next change that matters. `records` keeps its
 * identity until a record changes.
 */
function alertStatesEqual(a: AlertState, b: AlertState): boolean {
  if (
    (a.status === 'ALERT_RINGING') !== (b.status === 'ALERT_RINGING')
    || a.todo !== b.todo
    || a.awaited !== b.awaited
    || a.episode?.id !== b.episode?.id
    || a.phase !== b.phase
    || a.progress !== b.progress
    || (a.records !== b.records && (a.records.length > 0 || b.records.length > 0))
  ) return false;
  const an = a.notification;
  const bn = b.notification;
  if (an === bn) return true;
  if (an === null || bn === null) return false;
  return an.source === bn.source && an.title === bn.title && an.body === bn.body
    && an.status?.state === bn.status?.state && an.status?.kind === bn.status?.kind;
}

/**
 * Which completions each `--until` wakes on, and what it calls the cause.
 * `rest` is the permissive rung: a record asking for the user, work stopping,
 * an exit, or an explicit bell. `exit` takes command exits and nothing else —
 * plenty of build tools ring on a warning, and being the strict one is
 * `exit`'s whole job.
 */
function awaitCauseFor(until: AwaitUntil, event: CompletionEvent): AwaitCause | null {
  if (event.kind === 'commandFinished') return 'exit';
  if (until === 'exit') return null;
  switch (event.kind) {
    case 'status': return event.status.state;
    case 'stopped': return 'idle';
    case 'notification': return 'bell';
  }
}

/** An await that was over before it parked: nothing to cancel, nothing to clean up. */
function settledAwait(outcome: AwaitOutcome): AwaitHandle {
  return { promise: Promise.resolve(outcome), cancel: () => {} };
}

function formatCommandExitBody(displayCommand: string, exitCode: number | undefined): string {
  const command = displayCommand.trim() || DEFAULT_COMMAND_TITLE;
  if (exitCode === undefined) return command;
  return `${command} exited ${exitCode}`;
}
