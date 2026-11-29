/**
 * Prototype: what pressing a Tool's "improve" would show instead of copying
 * blind. Only stories render it, inside the Terminal Context's detail dialog
 * (`TerminalContextView`'s `improvePanel`) and inside a `ModalFrame`.
 *
 * Every value it shows comes from `ToolImproveFacts`, the host's launch answer;
 * nothing the running Tool or its page emits (announcements, title, URL,
 * output, reported directory) is read here, so none can reach the prompt.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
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
    {tail && <span className="min-w-0 max-w-full shrink-0 truncate whitespace-pre">{tail}</span>}
  </span>;
}

function Label({ children }: { children: ReactNode }) {
  return <dt className="text-muted @[26rem]:leading-6">{children}</dt>;
}

/** A value line and its unlabeled copy action. */
function Copyable({ children, label, onCopy }: { children: ReactNode; label: string; onCopy: () => Promise<boolean> }) {
  return <div className="flex min-h-6 min-w-0 items-center gap-1">
    <div className="min-w-0 flex-1">{children}</div>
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

function ApproachPicker({ approach, onApproach }: { approach: ToolImproveApproach; onApproach(approach: ToolImproveApproach): void }) {
  const id = useId();
  const group = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent, position: number) => {
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (position + step + APPROACHES.length) % APPROACHES.length;
    onApproach(APPROACHES[next].id);
    (group.current?.children[next] as HTMLElement | undefined)?.focus();
  };
  return <div>
    <div id={`${id}-label`} className="text-muted">How should the agent work?</div>
    <div ref={group} role="radiogroup" aria-labelledby={`${id}-label`} className="mt-1 flex flex-col gap-0.5">
      {APPROACHES.map((choice, position) => {
        const selected = choice.id === approach;
        return <button key={choice.id} type="button" role="radio" aria-checked={selected} tabIndex={selected ? 0 : -1}
          aria-labelledby={`${id}-${choice.id}`} aria-describedby={`${id}-${choice.id}-detail`}
          onClick={() => onApproach(choice.id)} onKeyDown={event => move(event, position)}
          className="flex items-start gap-2 rounded px-1 py-1 text-left hover:bg-current/10 focus-visible:outline focus-visible:outline-focus-ring">
          <span aria-hidden className={clsx('mt-px flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full', selected ? 'bg-link/25' : 'bg-foreground/10')}>
            {selected && <span className="h-2 w-2 rounded-full bg-link" />}
          </span>
          <span className="min-w-0">
            <span id={`${id}-${choice.id}`} className={clsx('block text-foreground', selected && 'font-semibold')}>{choice.title}</span>
            <span id={`${id}-${choice.id}-detail`} className="block text-muted">{choice.detail}</span>
          </span>
        </button>;
      })}
    </div>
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
  return <div data-tool-improve className="@container flex min-w-0 flex-col gap-3">
    <dl className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-y-0.5 @[26rem]:grid-cols-[7rem_minmax(0,1fr)] @[26rem]:gap-x-3 @[26rem]:gap-y-1">
      <Label>Tool</Label>
      <dd className="flex min-h-6 min-w-0 items-center gap-1.5">
        {name !== undefined && <span className="min-w-0 truncate font-semibold" title={printableExact(name)}>{printableExact(name)}</span>}
        <span className={clsx('shrink-0', name !== undefined ? 'text-muted' : 'font-semibold')}>{name !== undefined ? kindText(facts) : 'Anonymous Tool'}</span>
      </dd>
      {facts.kind === 'anonymous' && <dd className="-mt-1 text-muted @[26rem]:col-start-2">No dormouse.yml declares it.</dd>}

      {origin && <>
        <Label>Defined at</Label>
        <dd className="min-w-0">
          <Copyable label="Copy the dormouse.yml path" onCopy={copy(origin.file)}><MiddlePath path={origin.file} home={home} /></Copyable>
          <div className="truncate text-muted">tools.{printableExact(origin.entry ?? name ?? '')}</div>
          {origin.importedBy !== undefined && <div className="flex min-w-0 gap-1 text-muted"><span className="shrink-0">imported by</span><MiddlePath path={origin.importedBy} home={home} /></div>}
          {onOpenTerminal && <div className="mt-1 -ml-1.5">
            <ContextAction label={`Open a terminal in ${directoryOf(origin.file)}`} onClick={() => void run(() => onOpenTerminal(directoryOf(origin.file)))}><TerminalIcon size={15} />Open terminal here</ContextAction>
          </div>}
        </dd>
      </>}
      {facts.kind === 'builtin' && <>
        <Label>Defined at</Label>
        <dd className="min-w-0 @[26rem]:pt-1">
          <div>Ships with Dormouse; it cannot be edited in place.</div>
          <div className="text-muted">Change it with a user Tool of your own, selected by an <code>open</code> rule, or file an issue.</div>
        </dd>
      </>}

      {launch && (launch.argv || launch.command) && <>
        <Label>Launched as</Label>
        <dd className="min-w-0">
          <Copyable label="Copy the command" onCopy={copy(launch.command ?? launch.argv!.join(' '))}>
            {launch.argv
              // One chip per argument, so a space inside one is not read as a boundary; a long one keeps its ends.
              ? <span className="flex min-w-0 flex-wrap gap-1 py-0.5">{launch.argv.map((arg, index) =>
                <code key={index} className="flex min-w-0 max-w-full rounded-sm bg-foreground/10 px-1"><MiddlePath path={arg} home={home} /></code>)}</span>
              : <code className="block [overflow-wrap:anywhere]">{printableExact(launch.command!)}</code>}
          </Copyable>
        </dd>
      </>}
      {launch?.target && <>
        <Label>Opened on</Label>
        <dd className="min-w-0"><Copyable label="Copy the path it was opened on" onCopy={copy(launch.target)}><MiddlePath path={launch.target} home={home} /></Copyable></dd>
      </>}

      <Label>Running in</Label>
      <dd className="min-w-0"><Copyable label={`Copy ${facts.surfaceId}`} onCopy={copy(facts.surfaceId)}><span className="truncate">{printableExact(facts.surfaceId)}</span></Copyable></dd>
    </dl>

    <ApproachPicker approach={approach} onApproach={setApproach} />

    <div className="flex min-w-0 flex-col gap-1">
      <div className="text-muted">Prompt</div>
      {/* A press focuses it, so Cmd/Ctrl+C reaches `handleContextCopy` in the Wall. */}
      <pre data-context-diagnostic tabIndex={0} aria-label="Prompt to copy" onPointerDown={event => event.currentTarget.focus({ preventScroll: true })}
        className={modalReviewBlock({ density: 'compact', class: 'm-0 cursor-text select-text text-sm outline-none [overflow-wrap:anywhere] focus-visible:outline focus-visible:outline-focus-ring' })}>{prompt}</pre>
    </div>
    {/* A child of the whole panel, so it can stick from the first line: pinned to the foot of
        the dialog that scrolls it, whose `p-4` it reaches across (the context's detail and a
        `ModalFrame` both pad by that much). */}
    <div className="sticky -bottom-4 -mx-4 -mb-4 flex min-w-0 items-center justify-end gap-2 border-t border-border bg-surface-raised px-4 py-2">
      {error && <span role="alert" className="min-w-0 flex-1 break-words text-error">{error}</span>}
      <CopyPromptButton onCopy={copy(prompt)} />
    </div>
  </div>;
}
