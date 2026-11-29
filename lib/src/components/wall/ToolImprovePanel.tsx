/**
 * Prototype: what pressing a Tool's "improve" would show instead of copying
 * blind. Only stories render it, inside the Terminal Context's detail dialog
 * (`TerminalContextView`'s `improvePanel`) and inside a `ModalFrame`.
 *
 * Every value it shows comes from `ToolImproveFacts`, the host's launch answer;
 * nothing the running Tool or its page emits (announcements, title, URL,
 * output, reported directory) is read here, so none can reach the prompt.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { CheckIcon, CopyIcon, TerminalIcon } from '@phosphor-icons/react';
import { clsx } from 'clsx';
import { printableExact } from 'dor/commands/terminal-text';
import { modalActionButton, modalReviewBlock } from '../design';
import { messageOf } from '../../lib/errors';
import { ActionFace, ContextAction, ContextCopyAction } from './TerminalContextView';
import { toolImprovePrompt, type ToolImproveApproach, type ToolImproveFacts } from './tool-improve-prompt';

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
function CopyPromptButton({ onCopy }: { onCopy: () => Promise<boolean> }) {
  const [confirmed, setConfirmed] = useState(0);
  useEffect(() => {
    if (!confirmed) return;
    const timer = setTimeout(() => setConfirmed(0), 1400);
    return () => clearTimeout(timer);
  }, [confirmed]);
  return <button type="button" className={modalActionButton({ tone: 'primary', class: 'text-sm' })}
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

export interface ToolImprovePanelProps {
  facts: ToolImproveFacts;
  initialApproach?: ToolImproveApproach;
  /** The user's home directory: the rows show a path under it as `~/…`, and still copy it whole. */
  home?: string;
  /** Writes `text` to the clipboard; throws when it cannot. */
  onCopy(text: string): void | Promise<void>;
  /** Opens a terminal pane in `directory`: the declaring file's, an import's clone. */
  onOpenTerminal?(directory: string): void | Promise<void>;
}

export function ToolImprovePanel({ facts, initialApproach = 'modify', home, onCopy, onOpenTerminal }: ToolImprovePanelProps) {
  const [approach, setApproach] = useState(initialApproach);
  const [error, setError] = useState('');
  const run = async (action: () => void | Promise<void>) => {
    setError('');
    try { await action(); return true; }
    catch (e) { setError(messageOf(e)); return false; }
  };
  const copy = (text: string) => () => run(() => onCopy(text));
  const prompt = toolImprovePrompt(facts, approach);
  const name = facts.kind === 'anonymous' ? undefined : facts.name;
  const origin = facts.kind === 'project' || facts.kind === 'user' ? facts.origin : undefined;
  const launch = facts.launch;
  const imported = origin?.importedBy !== undefined;
  // A column no taller than the dialog that holds it: the facts keep their height, and only the prompt scrolls.
  return <div data-tool-improve className="@container flex min-h-0 min-w-0 flex-col gap-2">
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
          action={onOpenTerminal && <ContextAction label={`Open a terminal in ${directoryOf(origin.file)}`} onClick={() => void run(() => onOpenTerminal(directoryOf(origin.file)))}>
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

      {launch?.cwd && <>
        <Label>Launch cwd</Label>
        <dd className="min-w-0"><Copyable label="Copy the directory it was launched from" onCopy={copy(launch.cwd)}><MiddlePath path={launch.cwd} home={home} /></Copyable></dd>
      </>}

      <Label>Approach</Label>
      <dd className="min-w-0"><ApproachPicker approach={approach} onApproach={setApproach} /></dd>
    </dl>

    {/* A press focuses it, so Cmd/Ctrl+C reaches `handleContextCopy` in the Wall. */}
    <pre data-context-diagnostic tabIndex={0} aria-label="Prompt to copy" onPointerDown={event => event.currentTarget.focus({ preventScroll: true })}
      className={modalReviewBlock({ density: 'compact', class: 'm-0 max-h-none min-h-24 shrink cursor-text select-text overflow-auto text-sm outline-none [overflow-wrap:anywhere] focus-visible:outline focus-visible:outline-focus-ring' })}>{prompt}</pre>
    {/* Reaches across the dialog's `p-4` (the context's detail and a `ModalFrame` both pad by that much). */}
    <div className="-mx-4 -mb-4 flex min-w-0 shrink-0 items-center justify-end gap-2 border-t border-border px-4 py-2">
      {error && <span role="alert" className="min-w-0 flex-1 break-words text-error">{error}</span>}
      <CopyPromptButton onCopy={copy(prompt)} />
    </div>
  </div>;
}
