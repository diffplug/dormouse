import type { PtyInputEvent } from '../../dor/src/input-events';
import type { BrowserResult } from '../../lib/src/lib/platform/browser-automation';
import type { TerminalContextRequest, TerminalContextInfo } from '../../lib/src/lib/terminal-context-types';
import type { TerminalSemanticEvent } from '../../lib/src/lib/terminal-state';
import type { TerminalColors } from '../../lib/src/lib/terminal-protocol';
import type { ToolEvent } from '../../lib/src/lib/tool-events';
import type { ReplayExtras } from '../../lib/src/lib/platform/replay-parse';
import type { AlertCommand, AlertEvents } from '../../lib/src/host/alert-protocol';
import type { DorControlCancelPayload, DorControlRequestPayload, DorControlResponsePayload } from '../../dor/src/protocol';
import type { IframeProxyResult, OpenPort, PtyInfo, SpawnPtyOptions, ToolControlResult, ToolHostRequest, ToolSaveResult } from '../../lib/src/lib/platform/types';
import type { ToolLaunchRequest, ToolLaunchResult } from '../../lib/src/lib/platform/tool-types';
import type { AgentSkillStatus } from 'dor-lib-common/agent-skills';
import type { VSCodeWorkbenchCommand } from '../../lib/src/lib/vscode-keybindings';
import type { BurrowCommand, BurrowResult } from '../../lib/src/host/remote/service-protocol';
import type { ManagedVoiceStatus } from '../../lib/src/lib/platform/managed-voice-types';

// Messages from webview → extension host
export type WebviewMessage =
  | { type: 'pty:context'; request: TerminalContextRequest; requestId: string }
  | { type: 'pty:spawn'; id: string; options?: SpawnPtyOptions }
  | { type: 'pty:cancelInput'; id: string; inputId: string }
  | { type: 'pty:sendInput'; id: string; inputId: string; events: PtyInputEvent[]; requestId: string }
  | { type: 'pty:input'; id: string; data: string; userInput?: true }
  | { type: 'pty:resize'; id: string; cols: number; rows: number }
  // The webview parsed `chars` of the id's live output (docs/specs/transport.md
  // -> "Output flow control"). `chars` is validated host-side.
  | { type: 'pty:ack'; id: string; chars: number }
  | { type: 'pty:kill'; id: string }
  | { type: 'pty:getCwds'; ids: string[]; requestId?: string }
  | { type: 'pty:getOpenPortsMany'; ids: string[]; requestId?: string }
  | { type: 'surface:reserveIds'; count: number; floor: number; requestId: string }
  | { type: 'clipboard:readFiles'; requestId: string }
  | { type: 'clipboard:readImage'; requestId: string }
  | { type: 'clipboard:writeText'; text: string; requestId: string }
  | { type: 'dormouse:openExternal'; uri: string }
  | { type: 'dormouse:runWorkbenchCommand'; command: VSCodeWorkbenchCommand }
  // Validated host-side, so the webview's shape is not trusted here.
  | { type: 'browser:request'; request: unknown; requestId: string }
  | { type: 'iframe:createProxyUrl'; url: string; embedderOrigins: string[]; lease?: string; requestId: string }
  | { type: 'iframe:releaseProxy'; lease: string }
  | { type: 'tool:control'; request: ToolHostRequest | ToolLaunchRequest; requestId: string }
  // Validated host-side (`isAgentSkillsRequest`).
  | { type: 'skills:request'; request: unknown; requestId: string }
  // Validated by `requestToolSave`, so the webview's shape is not trusted here.
  | { type: 'tool:save'; request: unknown; requestId: string }
  // Peer surfaces: the Burrow runs in the extension host, but the terminals
  // live in whichever webview opened them. See docs/specs/vscode.md → "Peer
  // surfaces". `op` is opaque to the router: the operation map lives in
  // `lib/src/remote/burrow/peer-surfaces.ts`, so a new peer operation adds no
  // message type here.
  | { type: 'peer:answer'; requestId: string; results: unknown[] }
  | { type: 'peer:notify' }
  // One command for the Burrow service (`lib/src/host/remote/service-protocol.ts`).
  | { type: 'burrow:command'; payload: BurrowCommand }
  | { type: 'dormouse:init' }
  | ({ type: 'dormouse:themeColors' } & TerminalColors)
  | { type: 'dormouse:saveState'; state: unknown }
  | { type: 'dormouse:flushSessionSaveDone'; requestId: string }
  | ({ type: 'dor:controlResponse' } & DorControlResponsePayload)
  // Every alert verb, in the wire both hosts share (`lib/src/host/alert-protocol.ts`).
  | { type: 'alert:command'; command: AlertCommand }
  // Managed voice, answered by this window's host (`managed-voice.ts`).
  | { type: 'voice:command'; payload: unknown; requestId: string };

// Messages from extension host → webview
export type ExtensionMessage =
  | { type: 'pty:inputDone'; requestId: string; delivered?: true; error?: string }
  | { type: 'pty:contextResult'; result: TerminalContextInfo; requestId: string }
  // `textData` is the chunk with string-control payloads removed, for the
  // prompt heuristic. Omitted when it would equal `data` — the common case —
  // so this never doubles the bytes on the wire.
  | { type: 'pty:data'; id: string; data: string; textData?: string }
  | { type: 'pty:exit'; id: string; exitCode: number }
  // The PTY owner's Tool events (`ToolRunKeys`): announcements, state, opens, and run starts, in stream order.
  | { type: 'terminal:toolEvents'; id: string; events: ToolEvent[] }
  | { type: 'terminal:semanticEvents'; id: string; events: TerminalSemanticEvent[] }
  // An OSC 52 write the copy editor may offer; never the clipboard itself.
  | { type: 'terminal:clipboardOffer'; id: string; text: string }
  /** A remote Client wrote to this Session; the webview holds its `untouched` flag. */
  | { type: 'terminal:clientInput'; id: string }
  | { type: 'pty:list'; ptys: PtyInfo[] }
  | ({ type: 'pty:replay'; id: string; data: string } & ReplayExtras)
  | { type: 'pty:cwds'; cwds: Record<string, string | null>; requestId?: string }
  | { type: 'pty:openPortsMany'; ports: Record<string, OpenPort[]>; requestId?: string }
  | { type: 'surface:reservedIds'; ids: string[]; requestId: string }
  | { type: 'clipboard:files'; paths: string[] | null; requestId: string }
  | { type: 'clipboard:image'; path: string | null; requestId: string }
  | { type: 'clipboard:written'; error?: string; requestId: string }
  | { type: 'browser:result'; result: BrowserResult; requestId: string }
  | { type: 'iframe:proxyUrl'; requestId: string; result: IframeProxyResult }
  | { type: 'tool:result'; requestId: string; result: ToolControlResult | ToolLaunchResult }
  | { type: 'skills:result'; requestId: string; result?: AgentSkillStatus[]; error?: string }
  | { type: 'tool:saved'; requestId: string; result: ToolSaveResult }
  | { type: 'peer:ask'; requestId: string; op: string; params: unknown }
  // Broadcast to every webview: `burrowRequestId` carries a per-adapter tag, so only the
  // one that asked finds a pending command to settle.
  | { type: 'burrow:result'; payload: BurrowResult }
  | { type: 'burrow:event'; payload: unknown }
  | { type: 'voice:result'; requestId: string; result: unknown }
  // Every webview of the window, after each change; never the token.
  | { type: 'voice:status'; status: ManagedVoiceStatus }
  | {
      type: 'dormouse:newTerminal';
      shell?: string;
      args?: string[];
      name?: string;
      replaceUntouched?: boolean;
      announce?: boolean;
    }
  | { type: 'dormouse:selectedShell'; shell?: string; args?: string[] }
  | { type: 'dormouse:openThemeDebugger' }
  | { type: 'dormouse:shown'; shown: boolean }
  | { type: 'dormouse:flushSessionSave'; requestId: string }
  | ({ type: 'dor:controlRequest' } & DorControlRequestPayload)
  | ({ type: 'dor:controlCancel' } & DorControlCancelPayload)
  // The alerts' events, named and shaped as in every host.
  | { [Event in keyof AlertEvents]: { type: Event } & AlertEvents[Event] }[keyof AlertEvents];
