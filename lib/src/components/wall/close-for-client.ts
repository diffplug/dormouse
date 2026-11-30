import type { SurfaceCloseResult } from 'remote-lib-common';
import type { ClientCloseConsent } from '../../remote/burrow/client-close';

export const TERMINAL_CLOSE_REFUSAL = 'A terminal closes only on the computer.';

/** What a Wall knows of one Surface, for a close a Client asked for. */
export interface CloseForClientDeps {
  /** It closed some other way during a wait, and has no kind left to read. */
  gone(): boolean;
  isTerminal(): boolean;
  transferRefusal(): string | null;
  /** Running aux terminal work, which also shows at the computer. */
  auxRefusal(): Promise<string | null>;
  /** Asks the Tool its unsaved state first (`refreshToolsDirty`), which a report may not have delivered. */
  refresh(): Promise<void>;
  /** The state the close leaves behind, read after the aux terminal's answer. */
  needsConfirm(): boolean;
  isDirty(): boolean;
  label(): string;
  /** Why saving did not leave it clean, or `null`. */
  save(): Promise<string | null>;
  /**
   * Close, discarding unsaved edits only if told to, so edits made since a save
   * or a clean read still refuse; why it did not, or `null`. `stillRefused` is
   * read after its last wait, since a Tool's command can end during one.
   */
  close(discard: boolean, stillRefused: () => string | null): Promise<string | null>;
}

/**
 * The kill gesture's decisions, in its order, with the consent the person gave
 * at the Client in place of this window's prompts (`docs/specs/remote-api.md` ->
 * "Closing a surface").
 */
export async function closeForClient(
  { confirmed, unsaved }: ClientCloseConsent,
  deps: CloseForClientDeps,
): Promise<SurfaceCloseResult> {
  const terminal = () => (!deps.gone() && deps.isTerminal() ? TERMINAL_CLOSE_REFUSAL : null);
  if (terminal()) return { outcome: 'refused', message: TERMINAL_CLOSE_REFUSAL };
  const transferring = deps.transferRefusal();
  if (transferring) return { outcome: 'refused', message: transferring };
  const aux = await deps.auxRefusal();
  if (aux) return { outcome: 'refused', message: aux };
  await deps.refresh();
  if (deps.gone()) return { outcome: 'closed' };
  if (!confirmed && deps.needsConfirm()) return { outcome: 'confirm' };
  const dirty = deps.isDirty();
  if (dirty) {
    if (!unsaved) return { outcome: 'unsaved', label: deps.label() };
    if (unsaved === 'save') {
      const failed = await deps.save();
      if (failed) return { outcome: 'refused', message: failed };
    }
  }
  const refused = await deps.close(dirty && unsaved === 'discard', terminal);
  return refused ? { outcome: 'refused', message: refused } : { outcome: 'closed' };
}
