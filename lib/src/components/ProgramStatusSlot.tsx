import { clsx } from 'clsx';
import { CircleNotchIcon, WarningOctagonIcon } from '@phosphor-icons/react';
import { programStatusPhrase, type BlockedKind, type ProgramAttention, type ProgramPhase } from '../lib/program-status';

/** Phosphor draws its octagon across 208 of a 256 box, so at 20px the outline is about 16px, the height of a line of header text. */
const BLOCKED_ICON_PX = 20;

/** The name assistive tech hears for `phase`, which the glyph alone never carries. */
export function programPhaseLabel(phase: Exclude<ProgramPhase, null>, kind: BlockedKind | null = null): string {
  return phase === 'working' ? 'working' : programStatusPhrase({ state: 'blocked', kind });
}

/**
 * The status slot after a title in a Pane header, Door, Workspace tab, and the
 * terminal context's Status list: a spinner while working, an octagon outline as
 * tall as the TODO pill while blocked, nothing otherwise, in the surrounding text colour.
 */
export function ProgramStatusSlot({ phase, kind = null, className }: { phase: ProgramPhase; kind?: BlockedKind | null; className?: string }) {
  if (phase === null) return null;
  const props = { role: 'img', 'aria-label': programPhaseLabel(phase, kind) } as const;
  return phase === 'working'
    ? <CircleNotchIcon {...props} size={12} weight="bold" className={clsx('shrink-0 animate-spin motion-reduce:animate-none', className)} />
    // The negative margin gives it the spinner's 12px in layout, so a taller mark never moves the text beside it.
    : <WarningOctagonIcon {...props} size={BLOCKED_ICON_PX} className={clsx('-my-1 shrink-0', className)} />;
}

/** A notification's first line: a program's status leads with its fixed phrase, never the program's text. */
export function notificationHeading(notification: { title: string | null; status?: ProgramAttention }): string | null {
  return notification.status ? programStatusPhrase(notification.status) : notification.title;
}
