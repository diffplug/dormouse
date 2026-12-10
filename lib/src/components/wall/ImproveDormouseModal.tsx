/**
 * Improve Dormouse, the Baseboard wrench's dialog: write a note, clone the
 * source, and hand both to a coding agent the user starts themselves.
 */
import { useRef, useState, type ReactNode, type Ref } from 'react';
import { CheckIcon, CopyIcon, NotePencilIcon, StarIcon } from '@phosphor-icons/react';
import { SURFACE_CONTROL_METHODS } from 'dor/protocol';
import { MODAL_OVERLAY_INSET, ModalChoiceButton, ModalCloseButton, ModalFrame, modalReviewBlock, OVERLAY_MAX_HEIGHT } from '../design';
import { messageOf } from '../../lib/errors';
import { writeTextOrThrow } from '../../lib/clipboard-write';
import { getPlatform, IS_MAC } from '../../lib/platform';
import { requestDorControl } from '../../lib/platform/dor-control-dispatch';
import { directoryOf } from '../../lib/tool-open-requests';
import { ActionFace, useConfirmation } from './TerminalContextView';

const REPO = 'https://github.com/diffplug/dormouse';
const CLONE = `git clone --recurse-submodules ${REPO}`;

/** Where the host's `note` op writes `date`'s note, as the user reads it. */
export const improveNotePath = (date: string) => `~/Documents/Dormouse notes/${date}.md`;

export const improvePrompt = (note: string) => `I'd like to change Dormouse, the terminal I'm using right now. What I want is in my note at ${note}: read it, screenshots included.

You are in a clone of github.com/diffplug/dormouse. Read AGENTS.md, then run \`dor skill\`.

1. Check whether main already does what the note asks, and search open issues and pull requests for the same request.
2. Reproduce it in a second Dormouse with \`dor tool innerdogfood\`, never in the one I'm using.
3. Make the change, show it to me there, and run \`pnpm test\`.
4. Stop and ask me before committing, pushing, or opening anything.`;

/** The local date as YYYY-MM-DD. */
function localDate(now = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

function Step({ n, title, children, action }: { n: number; title: string; children: ReactNode; action: ReactNode }) {
  return <li className="flex min-w-0 flex-col gap-1.5">
    <div className="flex min-w-0 items-center gap-2">
      <span aria-hidden className="w-4 shrink-0 text-right font-semibold tabular-nums text-muted">{n}.</span>
      <h3 className="min-w-0 flex-1 font-semibold">{title}</h3>
      {action}
    </div>
    <div className="flex min-w-0 flex-col gap-1.5 pl-6">{children}</div>
  </li>;
}

/** A choice whose `onAction` resolves true on success; `done` confirms it in place, for an effect out of sight. */
function Choice({ ref, choiceKey, primary, title, done, onAction, children }: {
  ref?: Ref<HTMLButtonElement>; choiceKey?: string; primary?: boolean; title?: string; done?: string; onAction(): Promise<boolean>; children: ReactNode;
}) {
  const [confirmed, run] = useConfirmation(onAction);
  return <ModalChoiceButton ref={ref} choiceKey={choiceKey} tone={primary ? 'primary' : 'secondary'} title={title} className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap" onClick={run}>
    <ActionFace status={confirmed && done ? <><CheckIcon size={14} weight="bold" />{done}</> : null}>{children}</ActionFace>
  </ModalChoiceButton>;
}

export interface ImproveDormouseModalProps {
  /** Today, YYYY-MM-DD: the note's name. */
  today: string;
  /** Creates today's note unless it exists, and opens it; rejects with why not. */
  onNewNote(date: string): Promise<void>;
  /** Writes `text` to the clipboard; rejects when it cannot. */
  onCopy(text: string): Promise<void>;
  /** Shows the repository's home page; rejects with why not. */
  onOpenRepo(url: string): Promise<void>;
  onClose(): void;
}

export function ImproveDormouseModal({ today, onNewNote, onCopy, onOpenRepo, onClose }: ImproveDormouseModalProps) {
  const first = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState('');
  const note = improveNotePath(today);
  // What opens a page closes the dialog over it; a copy leaves it open for the next step.
  const run = (action: () => Promise<void>, close = false) => async () => {
    setError('');
    try { await action(); }
    catch (e) { setError(messageOf(e)); return false; }
    if (close) onClose();
    return true;
  };
  return <ModalFrame titleId="improve-dormouse-title" elevation="modal" overlayClassName={MODAL_OVERLAY_INSET} initialFocusRef={first} onOutsideClick={onClose} onEscape={onClose}
    className={`${OVERLAY_MAX_HEIGHT.modal} flex w-full max-w-[36rem] flex-col gap-3 overflow-y-auto text-sm`}>
    <div className="flex shrink-0 items-start gap-3">
      <div className="min-w-0 flex-1">
        <h2 id="improve-dormouse-title" className="text-sm font-semibold leading-5">Improve Dormouse</h2>
        <p className="text-muted">Dormouse is fair source: build, run, and share your own fork, personal or at work. The one thing you can't do is use its code in a commercial product that competes with it.</p>
      </div>
      <ModalCloseButton onClick={onClose} />
    </div>

    <ol className="flex min-w-0 flex-col gap-3">
      <Step n={1} title="Write down what you'd change"
        action={<Choice ref={first} choiceKey="1" primary onAction={run(() => onNewNote(today), true)}><NotePencilIcon size={14} />New note</Choice>}>
        <p className="text-muted">What isn't working, and what you wish were different. Paste screenshots ({IS_MAC ? '⌘⌃⇧4, then ⌘V' : 'Win+Shift+S, then Ctrl+V'}) and mark them up.</p>
        <p className="truncate font-mono text-xs text-muted" title={note}>{note}</p>
      </Step>

      <Step n={2} title="Get the source"
        action={<>
          {/* Unnumbered: a side trip, not a step. */}
          <Choice title={REPO} onAction={run(() => onOpenRepo(REPO), true)}><StarIcon size={14} />View on GitHub</Choice>
          <Choice choiceKey="2" done="Copied" onAction={run(() => onCopy(CLONE))}><CopyIcon size={14} />Copy clone command</Choice>
        </>}>
        <p className="text-muted">Run this wherever you keep code. While you're there, a star on GitHub helps other people find Dormouse.</p>
        <code className={modalReviewBlock({ density: 'compact', class: '[overflow-wrap:anywhere]' })}>{CLONE}</code>
      </Step>

      <Step n={3} title="Hand it to your coding agent"
        action={<Choice choiceKey="3" done="Copied" onAction={run(() => onCopy(improvePrompt(note)))}><CopyIcon size={14} />Copy prompt</Choice>}>
        <p className="text-muted">Start Claude Code, Codex, or any coding agent in the clone, and paste:</p>
        <pre tabIndex={0} aria-label="Prompt to copy"
          className={modalReviewBlock({ density: 'compact', overflow: 'medium', class: 'm-0 select-text [overflow-wrap:anywhere] focus-visible:outline focus-visible:outline-focus-ring' })}>{improvePrompt(note)}</pre>
      </Step>
    </ol>

    {error && <p role="alert" className="break-words text-error">{error}</p>}

    <div className="shrink-0 border-t border-border pt-3 text-muted">
      <p><span className="font-semibold text-foreground">Made something you like?</span> Please open a pull request. Don't work hard on the PR, most will be closed, but they will all be read.</p>
      <p className="mt-1.5">If your PR gets merged, we'll say thanks with regiftable Dormouse Hosted giveaways.</p>
    </div>
  </ModalFrame>;
}

/** With no caller, the router answers from the active Workspace. */
const control = (method: string, params: Record<string, unknown>) =>
  requestDorControl<void>('improve-dormouse', { method, params }, 'Dormouse could not open it.');

async function newNote(date: string): Promise<void> {
  const result = await getPlatform().toolControl?.({ op: 'note', date });
  if (result?.status !== 'note') throw new Error(result?.status === 'error' ? result.message : 'This host cannot write notes.');
  await control(SURFACE_CONTROL_METHODS.tool, { file: result.path, cwd: directoryOf(result.path), focus: true });
}

/** Opens `url` in a webview pane where the host has them, else the system browser. */
export async function openPage(url: string): Promise<void> {
  const platform = getPlatform();
  if (platform.paneWebview) return control(SURFACE_CONTROL_METHODS.webview, { url, focus: true });
  const refusal = await platform.openExternal?.(url);
  if (refusal) throw new Error(refusal);
}

/** The Wall's Improve Dormouse dialog, on the platform. */
export function ImproveDormouseModalHost({ onClose }: { onClose(): void }) {
  const [today] = useState(localDate);
  return <ImproveDormouseModal today={today} onNewNote={newNote} onCopy={writeTextOrThrow} onOpenRepo={openPage} onClose={onClose} />;
}
