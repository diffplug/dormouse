import { useEffect, useRef } from 'react';
import { FloppyDiskIcon, TrashIcon, XIcon } from '@phosphor-icons/react';
import { CHOICE_KEY_SLOT_CLASS, MODAL_OVERLAY_INSET, ModalChoiceButton, ModalFrame } from './design';

/** What a close is asking, in the desktop's words (`docs/specs/mobile-terminal-ui.md` -> "Browser"). */
export type MobileCloseDialogState =
  | { kind: 'confirm'; char: string; onConfirm: () => void; onCancel: () => void }
  | {
      kind: 'unsaved';
      labels: readonly string[];
      onSave: () => void;
      onDiscard: () => void;
      onCancel: () => void;
    }
  | { kind: 'refused'; message: string; onDismiss: () => void };

/** A stacked choice, left-aligned: its key in `CHOICE_KEY_SLOT_CLASS`, then its icon. */
const ICON_CHOICE = 'flex min-h-10 items-center gap-1.5 text-left';

const TITLE: Record<MobileCloseDialogState['kind'], string> = {
  confirm: 'Confirm kill',
  unsaved: 'Save changes?',
  refused: 'Not closed',
};

/** A tap outside this soon after a question shows is the second tap of a
 *  double-tap on the close that asked it, so it answers nothing. */
const DOUBLE_TAP_MS = 300;

export function MobileCloseDialog({ state }: { state: MobileCloseDialogState }) {
  const firstButton = useRef<HTMLButtonElement>(null);
  const shownAt = useRef(0);
  useEffect(() => { shownAt.current = Date.now(); }, [state]);
  // What Esc and a tap outside do; `ModalFrame` presses each keyed choice.
  const cancel = state.kind === 'refused' ? state.onDismiss : state.onCancel;
  return (
    <ModalFrame
      titleId="mobile-close-title"
      layer="critical"
      overlayClassName={MODAL_OVERLAY_INSET}
      className="w-full max-w-72 font-mono"
      initialFocusRef={firstButton}
      onEscape={cancel}
      onOutsideClick={() => { if (Date.now() - shownAt.current > DOUBLE_TAP_MS) cancel(); }}
    >
      <h2 id="mobile-close-title" className="text-sm font-semibold">{TITLE[state.kind]}</h2>
      <DialogBody state={state} firstButton={firstButton} />
    </ModalFrame>
  );
}

function DialogBody({ state, firstButton }: { state: MobileCloseDialogState; firstButton: React.RefObject<HTMLButtonElement | null> }) {
  switch (state.kind) {
    case 'confirm':
      // The letter stands where a double-tap on the header's close cannot reach,
      // which is what typing it guards on the desktop.
      return (
        <div className="mt-3 grid justify-items-center gap-3">
          <button
            type="button"
            aria-label={`Confirm with ${state.char}`}
            data-modal-key={state.char}
            onClick={state.onConfirm}
            className="grid size-14 place-items-center rounded border border-border bg-app-bg text-xl font-bold text-error"
          >
            {state.char}
          </button>
          <div className="text-xs text-muted">Tap<span className="pointer-coarse:hidden"> or type</span> {state.char} to confirm</div>
          <ModalChoiceButton ref={firstButton} choiceKey="Esc" keyboardOnly onClick={state.onCancel} className="min-h-10 w-full">Cancel</ModalChoiceButton>
        </div>
      );
    case 'unsaved':
      return (
        <>
          <ul className="mt-2 break-words text-xs">
            {state.labels.map((label) => <li key={label}>{label}</li>)}
          </ul>
          <div className="mt-3 grid gap-2">
            <ModalChoiceButton ref={firstButton} choiceKey="1" keyboardOnly keyClassName={CHOICE_KEY_SLOT_CLASS} tone="primary" onClick={state.onSave} className={ICON_CHOICE}><FloppyDiskIcon size={16} aria-hidden />Save</ModalChoiceButton>
            <ModalChoiceButton choiceKey="2" keyboardOnly keyClassName={CHOICE_KEY_SLOT_CLASS} onClick={state.onDiscard} className={ICON_CHOICE}><TrashIcon size={16} aria-hidden />Discard</ModalChoiceButton>
            <ModalChoiceButton choiceKey="Esc" keyboardOnly keyClassName={CHOICE_KEY_SLOT_CLASS} onClick={state.onCancel} className={ICON_CHOICE}><XIcon size={16} aria-hidden />Cancel</ModalChoiceButton>
          </div>
        </>
      );
    case 'refused':
      return (
        <>
          <p className="mt-2 break-words text-xs text-muted">{state.message}</p>
          <ModalChoiceButton ref={firstButton} choiceKey="Esc" keyboardOnly onClick={state.onDismiss} className="mt-3 min-h-10 w-full">OK</ModalChoiceButton>
        </>
      );
  }
}
