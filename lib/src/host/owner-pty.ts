import type { DorControlResult } from 'dor/protocol';
import type { AlertManager } from '../lib/alert-manager';
import {
  createProcessedPtyStream,
  type ProcessedPtyChunk,
  type ProcessedPtyStream,
} from '../lib/processed-pty-stream';
import {
  applyTerminalEvents,
  collectTerminalClipboardOffers,
  collectTerminalProtocolResponses,
  type TerminalColorProvider,
} from '../lib/terminal-protocol';
import type { TerminalSemanticEvent } from '../lib/terminal-state';
import type { ToolEvent } from '../lib/tool-events';
import { ToolRunKeys } from '../lib/tool-run-keys';
import type { ReplayExtras } from '../lib/platform/replay-parse';
import { outputPaints } from '../lib/terminal-controls';
import { stripPassiveMouseReportsFromInput } from '../lib/terminal-report-filter';

/**
 * What the process that owns a PTY does with it on behalf of its alerts, the
 * same in both hosts — VS Code's extension host (`vscode-ext/src/message-router.ts`)
 * and standalone's sidecar (`lib/src/host/remote/sidecar-entry.ts`) — and in the
 * fake adapter, whose owner is the browser.
 */

export interface OwnerPtyStreamOptions {
  /** The host's one manager (`lib/src/host/alert-host.ts`). */
  alerts: AlertManager;
  colorProvider: TerminalColorProvider;
  /** This machine's hostname (`ProcessedPtyStreamOptions.localHost`). */
  localHost?: string;
  /** The nonce the host issued this generation's shell (`ProcessedPtyStreamOptions.shellNonce`). */
  shellNonce?: string;
  /** `ProcessedPtyStreamOptions.signed`. */
  signed?: boolean;
  /** The command starts and the Tool messages taken under the live run's key,
   *  in stream order, for the renderer that holds the Tool stores. */
  onToolEvents(events: ToolEvent[]): void;
  /** The timestamped semantic events of one parse, for the renderer's
   *  terminal-state store. */
  onSemanticEvents(events: TerminalSemanticEvent[]): void;
  /** A reply to a query. Written by the owner alone, never a viewer: it is the
   *  sole reply authority (`docs/specs/remote-api.md` → Terminal surfaces). */
  writeResponse(data: string): void;
  /** An `OSC 52` write, for the renderer's copy editor to offer — never the
   *  clipboard (`docs/specs/mouse-and-clipboard.md` §4.6). */
  onClipboardOffer(text: string): void;
  /** An unverified `OSC 7577` body, for the host's `ProgramResume`
   *  (`lib/src/host/program-resume.ts`). Absent where nothing issues tokens. */
  onResumeReport?(body: string): void;
  /** One chunk of visible output, for the owner's renderer. */
  onChunk(chunk: ProcessedPtyChunk): void;
}

export interface OwnerPtyStream extends ProcessedPtyStream {
  /** This generation's Tool runs: the OSC 367 bodies its splitter took go to
   *  `message`, in order with `write`. */
  readonly toolKeys: ToolRunKeys;
  /** Output Dormouse writes as chrome — the website tutorial's runner frames:
   *  parsed and rendered like any read, never counted as the program working. */
  writeChrome(raw: string): void;
}

/**
 * One PTY generation's parse site, feeding the alerts and the renderer from the
 * same pass: per batch, the Tool runs' boundaries and launch lines
 * (`ToolRunKeys.fold`), then reports and command boundaries to the manager in
 * stream order (`applyTerminalEvents`), then the semantic events, then the
 * replies; then each chunk that paints counts as the Session working, ahead of
 * the renderer (`docs/specs/terminal-escapes.md` → "Parsing location").
 */
export function createOwnerPtyStream(id: string, options: OwnerPtyStreamOptions): OwnerPtyStream {
  const toolKeys = new ToolRunKeys((event) => options.onToolEvents([event]));
  let chrome = false;
  const stream = createProcessedPtyStream({
    colorProvider: options.colorProvider,
    localHost: options.localHost,
    shellNonce: options.shellNonce,
    signed: options.signed,
    onEvents(events) {
      const semanticEvents = applyTerminalEvents(options.alerts, id, toolKeys.fold(events));
      if (semanticEvents.length > 0) options.onSemanticEvents(semanticEvents);
      for (const response of collectTerminalProtocolResponses(events)) options.writeResponse(response);
      for (const text of collectTerminalClipboardOffers(events)) options.onClipboardOffer(text);
      if (options.onResumeReport) {
        for (const event of events) if (event.kind === 'programResume') options.onResumeReport(event.body);
      }
    },
    onChunk(chunk) {
      if (!chrome && outputPaints(chunk.data)) options.alerts.onData(id);
      options.onChunk(chunk);
    },
  });
  return Object.assign(stream, {
    toolKeys,
    writeChrome(raw: string) {
      chrome = true;
      try { stream.write(raw); } finally { chrome = false; }
    },
  });
}

/** What a host's `pty:replay` of a Session adds: its shell's nonce once that
 *  has signed, else the one its exited generation signed with, its live
 *  Tool run's `serve` and `state`, and the launch its launch line names. An
 *  exited PTY's reports and launch go with its stream. */
export function replayExtras(live: OwnerPtyStream | undefined, exitedNonce?: string): ReplayExtras {
  const shellNonce = live?.signedNonce ?? exitedNonce;
  const toolReports = live?.toolKeys.reports() ?? [];
  const toolLaunch = live?.toolKeys.launchCommand();
  return {
    ...(shellNonce ? { shellNonce } : {}),
    ...(toolReports.length > 0 ? { toolReports } : {}),
    ...(toolLaunch ? { toolLaunch } : {}),
  };
}

/** A host's answer to `dor __tool-key` from the Session whose owner stream is
 *  `stream`: the run's key for `params.launch`, once. Every other request,
 *  from another Session, or for an unknown or spent id, gets none. */
export function toolKeyResult(stream: OwnerPtyStream | undefined, params: unknown): DorControlResult<{ key: string }> {
  const launch = (params as { launch?: unknown } | null)?.launch;
  const key = stream && typeof launch === 'string' ? stream.toolKeys.redeem(launch) : null;
  return key ? { ok: true, result: { key } } : { ok: false, error: 'unknown or spent Tool launch' };
}

/** The slice of a host's PTY manager that input reaches. */
export interface PtyWriteTarget {
  write(id: string, data: string): void;
}

/**
 * A host's PTY writes as its alerts must see them, whoever asked — a local
 * renderer, a remote Client, or a `dor` verb: **alerts hear each write
 * (`AlertManager.onWrite`) before its bytes reach the PTY**
 * (`docs/specs/alert.md` → Engagement).
 */
export function alertedPty(alerts: AlertManager, pty: PtyWriteTarget) {
  const write = (id: string, data: string, options: { userInput?: boolean } = {}): void => {
    alerts.onWrite(id, options);
    pty.write(id, data);
  };
  return {
    write,
    /**
     * A remote Client's write, the Burrow having dropped a mirror's terminal
     * replies: human input unless it holds only passive mouse reports, which a
     * Client sends unmarked and the desktop never acknowledges.
     */
    writeClientInput(id: string, data: string): void {
      write(id, data, { userInput: stripPassiveMouseReportsFromInput(data).length > 0 });
    },
  };
}
