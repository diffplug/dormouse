/**
 * The modal a Tool's "improve tool" opens: the facts the prompt states, the
 * prompt itself, and Copy. Every value it shows comes from `ToolImproveFacts`,
 * which the host recorded; nothing the running Tool or its page emits
 * (announcements, title, URL, output, reported directory) is read here, so
 * none can reach the prompt.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { CheckIcon, CopyIcon, TerminalIcon } from '@phosphor-icons/react';
import { clsx } from 'clsx';
import { printableExact } from 'dor/commands/terminal-text';
import { MODAL_OVERLAY_INSET, modalActionButton, ModalCloseButton, ModalFrame, modalReviewBlock, OVERLAY_MAX_HEIGHT } from '../design';
import { messageOf } from '../../lib/errors';
import { writeTextToClipboard } from '../../lib/clipboard-write';
import { getPlatform } from '../../lib/platform';
import type { LathWallEngine } from './lath-wall-engine';
import { useDialogKeyboardOwner } from './wall-context';
import { ActionFace, ContextAction, ContextCopyAction } from './TerminalContextView';
import { toolImproveFacts, toolImprovePrompt, type ToolImproveApproach, type ToolImproveFacts } from './tool-improve-prompt';

const COPY_ICON = <CopyIcon size={12} />;
const COPY_CHECK = <CheckIcon size={12} weight="bold" />;

const APPROACHES: { id: ToolImproveApproach; title: string; detail: string }[] = [
  { id: 'modify', title: 'Modify only', detail: 'Change the Tool, then check it where it runs now.' },
  { id: 'reproduce', title: 'Reproduce first, then modify', detail: 'Recreate this in a second copy, confirm the problem there, then fix it there. This one is left alone.' },
];

function kindText(facts: ToolImproveFacts): string {
  switch (facts.kind) {
    case 'builtin': return 'built-in Tool';
    case 'anonymous': return 'anonymous Tool';
    case 'project': return 'project Tool';
    case 'user': return facts.origin?.importedBy !== undefined ? 'imported user Tool' : 'user Tool';
  }
}

/** The directory holding `file`, in either separator. */
function directoryOf(file: string): string {
  const cut = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'));
  return cut <= 0 ? file.slice(0, cut + 1) || file : file.slice(0, cut);
}

/** `path` with the user's home directory written `~`, for display only. */
function underHome(path: string, home: string | undefined): string {
  if (!home || !path.startsWith(home)) return path;
  const rest = path.slice(home.length);
  return rest === '' || rest[0] === '/' || rest[0] === '\\' ? `~${rest}` : path;
}

/** A path that, short of room, keeps its start and its last segment and drops the middle;
 *  under `home` it shows as `~/…`, its tooltip the whole path. */
function MiddlePath({ path, home, className }: { path: string; home?: string; className?: string }) {
  const shown = printableExact(underHome(path, home));
  const cut = Math.max(shown.lastIndexOf('/'), shown.lastIndexOf('\\'));
  const tail = cut > 0 ? shown.slice(cut) : '';
  return <span className={clsx('flex min-w-0', className)} title={printableExact(path)}>
    <span className="min-w-0 truncate">{tail ? shown.slice(0, cut) : shown}</span>
    {/* Whole while it fits beside the start's first characters; the start gives way first. */}
    {tail && <span className="max-w-[calc(100%-3ch)] shrink-0 truncate whitespace-pre">{tail}</span>}
  </span>;
}

function Label({ children }: { children: ReactNode }) {
  return <dt className="text-muted @[26rem]:leading-6">{children}</dt>;
}

/** A value line, any action of its own, and its unlabeled copy action. */
function Copyable({ children, action, label, onCopy }: { children: ReactNode; action?: ReactNode; label: string; onCopy: () => Promise<boolean> }) {
  return <div className="flex min-h-6 min-w-0 items-center gap-1">
    <div className="min-w-0 flex-1">{children}</div>
    {action}
    <ContextCopyAction label={label} confirmation={COPY_CHECK} onCopy={onCopy}>{COPY_ICON}</ContextCopyAction>
  </div>;
}

/** The primary action, confirming a copy as the context's copy actions do. */
function CopyPromptButton({ ref, onCopy }: { ref: Ref<HTMLButtonElement>; onCopy: () => Promise<boolean> }) {
  const [confirmed, setConfirmed] = useState(0);
  useEffect(() => {
    if (!confirmed) return;
    const timer = setTimeout(() => setConfirmed(0), 1400);
    return () => clearTimeout(timer);
  }, [confirmed]);
  return <button ref={ref} type="button" className={modalActionButton({ tone: 'primary', class: 'text-sm' })}
    onClick={() => { setConfirmed(0); void onCopy().then(success => { if (success) setConfirmed(value => value + 1); }); }}>
    <ActionFace status={confirmed ? <><CheckIcon size={14} weight="bold" />Copied</> : null}><CopyIcon size={14} />Copy prompt</ActionFace>
  </button>;
}

/** One line of radios; what each does shows in the prompt below, and in its tooltip. */
function ApproachPicker({ approach, onApproach }: { approach: ToolImproveApproach; onApproach(approach: ToolImproveApproach): void }) {
  const group = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent, position: number) => {
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (position + step + APPROACHES.length) % APPROACHES.length;
    onApproach(APPROACHES[next].id);
    (group.current?.children[next] as HTMLElement | undefined)?.focus();
  };
  return <div ref={group} role="radiogroup" aria-label="How the agent should work" className="-ml-1 flex min-h-6 min-w-0 flex-wrap items-center gap-x-2">
    {APPROACHES.map((choice, position) => {
      const selected = choice.id === approach;
      return <button key={choice.id} type="button" role="radio" aria-checked={selected} tabIndex={selected ? 0 : -1} title={choice.detail}
        onClick={() => onApproach(choice.id)} onKeyDown={event => move(event, position)}
        className="flex items-center gap-1.5 rounded px-1 py-0.5 text-left hover:bg-current/10 focus-visible:outline focus-visible:outline-focus-ring">
        <span aria-hidden className={clsx('flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full', selected ? 'bg-link/25' : 'bg-foreground/10')}>
          {selected && <span className="h-2 w-2 rounded-full bg-link" />}
        </span>
        <span className={clsx(selected ? 'font-semibold text-foreground' : 'text-muted')}>{choice.title}</span>
      </button>;
    })}
  </div>;
}

export interface ToolImproveModalProps {
  facts: ToolImproveFacts;
  initialApproach?: ToolImproveApproach;
  /** The user's home directory: the rows show a path under it as `~/…`, and still copy it whole. */
  home?: string;
  /** Writes `text` to the clipboard; throws when it cannot. */
  onCopy(text: string): void | Promise<void>;
  /** Opens a terminal beside the Tool in `directory`: the declaring file's, an import's clone. */
  onOpenTerminal(directory: string): void;
  onClose(): void;
}

export function ToolImproveModal({ facts, initialApproach = 'modify', home, onCopy, onOpenTerminal, onClose }: ToolImproveModalProps) {
  const [approach, setApproach] = useState(initialApproach);
  const [error, setError] = useState('');
  const copyPrompt = useRef<HTMLButtonElement>(null);
  const copy = (text: string) => async () => {
    setError('');
    try { await onCopy(text); return true; }
    catch (e) { setError(messageOf(e)); return false; }
  };
  const prompt = toolImprovePrompt(facts, approach);
  const name = facts.kind === 'anonymous' ? undefined : facts.name;
  const origin = facts.kind === 'project' || facts.kind === 'user' ? facts.origin : undefined;
  const launch = facts.launch;
  const imported = origin?.importedBy !== undefined;
  // A column no taller than the dialog: the facts keep their height, and only the prompt scrolls.
  return <ModalFrame titleId="tool-improve-title" elevation="modal" overlayClassName={MODAL_OVERLAY_INSET} initialFocusRef={copyPrompt} onEscape={onClose}
    className={`${OVERLAY_MAX_HEIGHT.modal} @container flex w-full max-w-[36rem] flex-col gap-2 overflow-y-auto text-sm`}>
    <div className="flex shrink-0 items-start gap-3">
      <h2 id="tool-improve-title" className="min-w-0 flex-1 text-sm font-semibold leading-5">Improve this Tool</h2>
      <ModalCloseButton onClick={onClose} />
    </div>
    <dl className="grid min-w-0 shrink-0 grid-cols-[minmax(0,1fr)] @[26rem]:grid-cols-[7.5rem_minmax(0,1fr)] @[26rem]:gap-x-3">
      <Label>Tool</Label>
      <dd className="flex min-h-6 min-w-0 items-center gap-1.5">
        {name !== undefined && <span className="min-w-0 truncate font-semibold" title={printableExact(name)}>{printableExact(name)}</span>}
        <span className={clsx('shrink-0', name !== undefined ? 'text-muted' : 'font-semibold')}>{name !== undefined ? kindText(facts) : 'Anonymous Tool'}</span>
        <span className="ml-auto flex min-w-0 items-center gap-1 pl-2 text-muted">
          <span className="truncate">{printableExact(facts.surfaceId)}</span>
          <ContextCopyAction label={`Copy ${facts.surfaceId}`} confirmation={COPY_CHECK} onCopy={copy(facts.surfaceId)}>{COPY_ICON}</ContextCopyAction>
        </span>
      </dd>

      <Label>Defined at</Label>
      {origin ? <dd className="min-w-0">
        <Copyable label="Copy the dormouse.yml path" onCopy={copy(origin.file)}
          action={<ContextAction label={`Open a terminal in ${directoryOf(origin.file)}`} onClick={() => onOpenTerminal(directoryOf(origin.file))}>
            <TerminalIcon size={15} /><span className="hidden @[26rem]:inline">Open terminal here</span>
          </ContextAction>}>
          <MiddlePath path={origin.file} home={home} />
        </Copyable>
        {(imported || origin.entry !== undefined) && <div className="flex min-w-0 gap-1 text-muted">
          <span className="shrink-0">{origin.entry !== undefined && `tools.${printableExact(origin.entry)}`}{origin.entry !== undefined && imported && ', '}{imported && 'imported by'}</span>
          {imported && <MiddlePath path={origin.importedBy!} home={home} />}
        </div>}
      </dd> : <dd className="min-w-0 text-muted @[26rem]:leading-6">{
        facts.kind === 'builtin' ? 'Ships with Dormouse. Change it with a user Tool of your own, or file an issue.'
          : facts.kind === 'anonymous' ? 'No dormouse.yml declares it.' : 'Not recorded for this run.'}</dd>}

      {launch && (launch.argv || launch.command) && <>
        <Label>Launch command</Label>
        <dd className="min-w-0">
          <Copyable label="Copy the command" onCopy={copy(launch.command ?? launch.argv!.join(' '))}>
            {launch.argv
              // One chip per argument, so a space inside one is not read as a boundary; a long one keeps its ends.
              ? <span className="flex min-w-0 flex-wrap gap-x-1 gap-y-0.5 py-0.5">{launch.argv.map((arg, index) =>
                <code key={index} className="flex min-w-0 max-w-[min(100%,16rem)] rounded-sm bg-foreground/10 px-1"><MiddlePath path={arg} home={home} /></code>)}</span>
              : <code className="block [overflow-wrap:anywhere]">{printableExact(launch.command!)}</code>}
          </Copyable>
        </dd>
      </>}

      {launch && <>
        <Label>Launch cwd</Label>
        <dd className="min-w-0"><Copyable label="Copy the directory it was launched from" onCopy={copy(launch.cwd)}><MiddlePath path={launch.cwd} home={home} /></Copyable></dd>
      </>}

      <Label>Approach</Label>
      <dd className="min-w-0"><ApproachPicker approach={approach} onApproach={setApproach} /></dd>
    </dl>

    <pre tabIndex={0} aria-label="Prompt to copy"
      className={modalReviewBlock({ density: 'compact', class: 'm-0 max-h-none min-h-24 shrink cursor-text select-text overflow-auto text-sm outline-none [overflow-wrap:anywhere] focus-visible:outline focus-visible:outline-focus-ring' })}>{prompt}</pre>
    {/* Reaches across the frame's `p-4`. */}
    <div className="-mx-4 -mb-4 flex min-w-0 shrink-0 items-center justify-end gap-2 border-t border-border px-4 py-2">
      {error && <span role="alert" className="min-w-0 flex-1 break-words text-error">{error}</span>}
      <CopyPromptButton ref={copyPrompt} onCopy={copy(prompt)} />
    </div>
  </ModalFrame>;
}

const copyToClipboard = async (text: string) => { if (!await writeTextToClipboard(text)) throw new Error('Could not copy to clipboard'); };

/** The Wall's improve modal for Surface `id`, live with its params: it closes
 *  once the Surface is no longer a Tool. */
export function ToolImproveModalHost({ id, lath, onClose, onOpenTerminal }: { id: string; lath: LathWallEngine; onClose(): void; onOpenTerminal(directory: string): void }) {
  const params = useSyncExternalStore(lath.store.subscribe, () => lath.getMeta(id)?.params);
  const facts = useMemo(() => toolImproveFacts(id, params), [id, params]);
  const [home, setHome] = useState<string>();
  useDialogKeyboardOwner(facts !== null);
  useEffect(() => { if (!facts) onClose(); }, [facts, onClose]);
  useEffect(() => {
    let cancelled = false;
    void getPlatform().terminalContext?.({ op: 'home' }).then(info => { if (!cancelled) setHome(info.home); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  return facts && <ToolImproveModal facts={facts} home={home} onCopy={copyToClipboard} onOpenTerminal={onOpenTerminal} onClose={onClose} />;
}
