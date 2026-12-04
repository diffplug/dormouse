/**
 * The modal a Tool's "improve tool" opens: the facts the prompt states, the
 * prompt itself, and Copy. Every value it shows comes from `ToolImproveFacts`,
 * which the host recorded; nothing the running Tool or its page emits
 * (announcements, title, URL, output, reported directory) is read here, so
 * none can reach the prompt.
 */
import { Fragment, useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { CaretDownIcon, CaretRightIcon, CheckIcon, CopyIcon, TerminalIcon } from '@phosphor-icons/react';
import { clsx } from 'clsx';
import { printableExact } from 'dor/commands/terminal-text';
import { MODAL_OVERLAY_INSET, modalActionButton, ModalCloseButton, ModalFrame, modalReviewBlock, OVERLAY_MAX_HEIGHT } from '../design';
import { messageOf } from '../../lib/errors';
import { writeTextOrThrow } from '../../lib/clipboard-write';
import { getPlatform } from '../../lib/platform';
import { formatFullPath } from '../../lib/terminal-state';
import type { LathWallEngine } from './lath-wall-engine';
import { useDialogKeyboardOwner } from './wall-context';
import { ActionFace, ContextCopyAction } from './TerminalContextView';
import { toolImproveFacts, toolImprovePromptLines, type ToolImproveApproach, type ToolImproveFacts, type ToolImprovePromptLine } from './tool-improve-prompt';

const COPY_ICON = <CopyIcon size={12} />;
const COPY_CHECK = <CheckIcon size={12} weight="bold" />;

const APPROACHES: { id: ToolImproveApproach; title: string; detail: string }[] = [
  { id: 'modify', title: 'Modify in-place', detail: 'Change the Tool, then check it where it runs now.' },
  { id: 'reproduce', title: 'Reproduce elsewhere, then modify', detail: 'Recreate this in a second copy, confirm the problem there, then fix it there. This one is left alone.' },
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

/** A path that, short of room, keeps its start and its last segment and drops the middle;
 *  under `home` it shows as `~/…`, its tooltip the whole path. */
function MiddlePath({ path, home, className }: { path: string; home?: string; className?: string }) {
  const shown = printableExact(formatFullPath(path, home));
  const cut = Math.max(shown.lastIndexOf('/'), shown.lastIndexOf('\\'));
  const tail = cut > 0 ? shown.slice(cut) : '';
  return <span className={clsx('flex min-w-0', className)} title={printableExact(path)}>
    <span className="min-w-0 truncate">{tail ? shown.slice(0, cut) : shown}</span>
    {/* Whole while it fits beside the start's first characters; the start gives way first. */}
    {tail && <span className="max-w-[calc(100%-3ch)] shrink-0 truncate whitespace-pre">{tail}</span>}
  </span>;
}

/** Tweens its children's height open and shut; shut, they leave the accessibility tree and the focus order.
 *  `inline` for phrasing content such as the prompt's `pre`. */
function Collapse({ open, id, inline, children }: { open: boolean; id?: string; inline?: boolean; children: ReactNode }) {
  const Outer = inline ? 'span' : 'div';
  return <Outer id={id} data-collapse={open ? 'open' : 'shut'} aria-hidden={!open} inert={!open}
    className={clsx('grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none', open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
    <Outer className="min-h-0 overflow-hidden">{children}</Outer>
  </Outer>;
}

/** Runs of consecutive lines that are all details, or all not. */
function promptRuns(lines: ToolImprovePromptLine[]): { detail: boolean; lines: ToolImprovePromptLine[] }[] {
  const runs: { detail: boolean; lines: ToolImprovePromptLine[] }[] = [];
  for (const line of lines) {
    const detail = line.detail ?? false;
    const last = runs[runs.length - 1];
    if (last?.detail === detail) last.lines.push(line);
    else runs.push({ detail, lines: [line] });
  }
  return runs;
}

/** Stands in for hidden text; never part of the prompt, so never selected with it. */
function Placeholder({ children }: { children: string }) {
  return <span className="select-none italic text-muted">{children}</span>;
}

const PromptLine = ({ children }: { children: ReactNode }) => <span className="block min-h-[1lh]">{children}</span>;

/** The prompt as shown: with the details hidden, its detail lines are gone and the lines
 *  leading them end in their placeholders. Copy prompt takes the text whole. */
function PromptView({ lines, details }: { lines: ToolImprovePromptLine[]; details: boolean }) {
  return promptRuns(lines).map((run, index) => {
    if (run.detail) return <Collapse key={index} inline open={details}>{run.lines.map(({ text }, at) => <PromptLine key={at}>{text}</PromptLine>)}</Collapse>;
    return <Fragment key={index}>{run.lines.map(({ text, placeholder }, at) => placeholder === undefined ? <PromptLine key={at}>{text}</PromptLine> : <Fragment key={at}>
      <Collapse inline open={details}><PromptLine>{text}</PromptLine></Collapse>
      <Collapse inline open={!details}><PromptLine>{text}<Placeholder>{` ${placeholder}`}</Placeholder></PromptLine></Collapse>
    </Fragment>)}</Fragment>;
  });
}

const FACTS_GRID = 'grid min-w-0 grid-cols-[minmax(0,1fr)] @[26rem]:grid-cols-[7.5rem_minmax(0,1fr)] @[26rem]:gap-x-3';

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
  return <button ref={ref} type="button" className={modalActionButton({ tone: 'primary', class: 'shrink-0 whitespace-nowrap text-sm' })}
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
  /** The user's home directory: the rows show a path under it as `~/…`, and still copy it whole. */
  home?: string;
  /** Writes `text` to the clipboard; throws when it cannot. */
  onCopy(text: string): void | Promise<void>;
  /** Opens a terminal beside the Tool in `directory`: the declaring file's, an import's clone. */
  onOpenTerminal(directory: string): void;
  onClose(): void;
}

export function ToolImproveModal({ facts, home, onCopy, onOpenTerminal, onClose }: ToolImproveModalProps) {
  const [approach, setApproach] = useState<ToolImproveApproach>('modify');
  const [details, setDetails] = useState(false);
  const detailsId = useId();
  const [error, setError] = useState('');
  const copyPrompt = useRef<HTMLButtonElement>(null);
  const copy = (text: string) => async () => {
    setError('');
    try { await onCopy(text); return true; }
    catch (e) { setError(messageOf(e)); return false; }
  };
  const lines = toolImprovePromptLines(facts, approach);
  const prompt = lines.map(({ text }) => text).join('\n');
  const name = facts.kind === 'anonymous' ? undefined : facts.name;
  const origin = facts.kind === 'project' || facts.kind === 'user' ? facts.origin : undefined;
  const { launch } = facts;
  // A column no taller than the dialog: the facts keep their height, and only the prompt scrolls.
  return <ModalFrame titleId="tool-improve-title" elevation="modal" overlayClassName={MODAL_OVERLAY_INSET} initialFocusRef={copyPrompt} onEscape={onClose}
    className={`${OVERLAY_MAX_HEIGHT.modal} @container flex w-full max-w-[36rem] flex-col gap-2 overflow-y-auto text-sm`}>
    <div className="flex shrink-0 items-start gap-3">
      {/* Short of room the toggle drops below the title rather than either shrinking. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id="tool-improve-title" className="whitespace-nowrap text-sm font-semibold leading-5">Improve this Tool</h2>
        <button type="button" aria-expanded={details} aria-controls={detailsId} onClick={() => setDetails(shown => !shown)}
          className="-my-0.5 flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1 py-0.5 text-muted hover:bg-current/10 hover:text-foreground focus-visible:outline focus-visible:outline-focus-ring">
          {details ? <CaretDownIcon size={12} /> : <CaretRightIcon size={12} />}{details ? 'Hide details' : 'Show details'}
        </button>
      </div>
      <ModalCloseButton onClick={onClose} />
    </div>
    <div className="min-w-0 shrink-0">
      <Collapse id={detailsId} open={details}><dl className={FACTS_GRID}>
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
          <Copyable label="Copy the dormouse.yml path" onCopy={copy(origin.file)}><MiddlePath path={origin.file} home={home} /></Copyable>
          {(origin.importedBy || origin.entry !== undefined) && <div className="flex min-w-0 gap-1 text-muted">
            <span className="shrink-0">{origin.entry !== undefined && `tools.${printableExact(origin.entry)}`}{origin.entry !== undefined && origin.importedBy && ', '}{origin.importedBy && 'imported by'}</span>
            {origin.importedBy && <MiddlePath path={origin.importedBy} home={home} />}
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
      </dl></Collapse>
      <dl className={FACTS_GRID}>
        <Label>Prompt</Label>
        <dd className="min-w-0"><ApproachPicker approach={approach} onApproach={setApproach} /></dd>
      </dl>
    </div>

    <pre tabIndex={0} aria-label="Prompt to copy"
      className={modalReviewBlock({ density: 'compact', class: 'm-0 max-h-none min-h-24 shrink cursor-text select-text overflow-auto text-sm outline-none [overflow-wrap:anywhere] focus-visible:outline focus-visible:outline-focus-ring' })}>
      <PromptView lines={lines} details={details} />
    </pre>
    {/* Short of room the buttons stack rather than shrink. */}
    <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-end gap-2 pt-1">
      {error && <span role="alert" className="min-w-0 flex-1 break-words text-error">{error}</span>}
      {origin && <button type="button" aria-label={`Open a terminal in ${directoryOf(origin.file)}`} title={printableExact(directoryOf(origin.file))}
        className={modalActionButton({ tone: 'primary', class: 'flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm' })} onClick={() => onOpenTerminal(directoryOf(origin.file))}>
        <TerminalIcon size={14} />Open terminal at source
      </button>}
      <CopyPromptButton ref={copyPrompt} onCopy={copy(prompt)} />
    </div>
  </ModalFrame>;
}

/** The Wall's improve modal for Surface `id`, live with its params: it closes
 *  once the Surface is no longer a Tool. */
export function ToolImproveModalHost({ id, lath, onClose, onOpenTerminal }: { id: string; lath: LathWallEngine; onClose(): void; onOpenTerminal(directory: string): void }) {
  const params = useSyncExternalStore(lath.store.subscribe, () => lath.getMeta(id)?.params);
  const facts = toolImproveFacts(id, params);
  const [home, setHome] = useState<string>();
  useDialogKeyboardOwner(facts !== null);
  useEffect(() => { if (!facts) onClose(); }, [facts, onClose]);
  useEffect(() => {
    let cancelled = false;
    void getPlatform().terminalContext?.({ op: 'home' }).then(info => { if (!cancelled) setHome(info.home); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  return facts && <ToolImproveModal facts={facts} home={home} onCopy={writeTextOrThrow} onOpenTerminal={onOpenTerminal} onClose={onClose} />;
}
