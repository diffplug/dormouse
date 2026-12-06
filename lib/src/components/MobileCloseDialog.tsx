import { useEffect, useRef } from 'react';
import { isComposingKey } from '../lib/dom';
import { MODAL_OVERLAY_INSET, modalActionButton, ModalFrame } from './design';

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

const TITLE: Record<MobileCloseDialogState['kind'], string> = {
  confirm: 'Confirm kill',
  unsaved: 'Save changes?',
  refused: 'Not closed',
};

/** What Esc and a tap outside do, then what each key a hardware keyboard types does. */
const ANSWERS: Record<MobileCloseDialogState['kind'], (state: never) => [() => void, Record<string, () => void>]> = {
  confirm: (state: { char: string; onConfirm: () => void; onCancel: () => void }) => [state.onCancel, { [state.char]: state.onConfirm }],
  unsaved: (state: { onSave: () => void; onDiscard: () => void; onCancel: () => void }) => [state.onCancel, { 1: state.onSave, 2: state.onDiscard }],
  refused: (state: { onDismiss: () => void }) => [state.onDismiss, {}],
};

/** A tap outside this soon after a question shows is the second tap of a
 *  double-tap on the close that asked it, so it answers nothing. */
const DOUBLE_TAP_MS = 300;

export function MobileCloseDialog({ state }: { state: MobileCloseDialogState }) {
  const firstButton = useRef<HTMLButtonElement>(null);
  const shownAt = useRef(0);
  useEffect(() => { shownAt.current = Date.now(); }, [state]);
  const [cancel, keys] = ANSWERS[state.kind](state as never);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || isComposingKey(event)) return;
      const answer = keys[event.key.toLowerCase()];
      if (!answer) return;
      event.preventDefault();
      answer();
    };
    // Capture, ahead of the terminal's own keys.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [keys]);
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

/** The key a hardware keyboard answers with, before its choice's name; touch
 *  never shows it, as with the Sessions rows' digits. */
export const keyHint = (key: string) => <span aria-hidden="true" className="opacity-70 pointer-coarse:hidden">[{key}] </span>;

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
            onClick={state.onConfirm}
            className="grid size-14 place-items-center rounded border border-border bg-app-bg text-xl font-bold text-error"
          >
            {state.char}
          </button>
          <div className="text-xs text-muted">Tap<span className="pointer-coarse:hidden"> or type</span> {state.char} to confirm</div>
          <button ref={firstButton} type="button" onClick={state.onCancel} className={modalActionButton({ class: 'min-h-10 w-full' })}>{keyHint('Esc')}Cancel</button>
        </div>
      );
    case 'unsaved':
      return (
        <>
          <ul className="mt-2 break-words text-xs">
            {state.labels.map((label) => <li key={label}>{label}</li>)}
          </ul>
          <div className="mt-3 grid gap-2">
            <button ref={firstButton} type="button" onClick={state.onSave} className={modalActionButton({ tone: 'primary', class: 'min-h-10' })}>{keyHint('1')}Save</button>
            <button type="button" onClick={state.onDiscard} className={modalActionButton({ class: 'min-h-10' })}>{keyHint('2')}Discard</button>
            <button type="button" onClick={state.onCancel} className={modalActionButton({ class: 'min-h-10' })}>{keyHint('Esc')}Cancel</button>
          </div>
        </>
      );
    case 'refused':
      return (
        <>
          <p className="mt-2 break-words text-xs text-muted">{state.message}</p>
          <button ref={firstButton} type="button" onClick={state.onDismiss} className={modalActionButton({ class: 'mt-3 min-h-10 w-full' })}>{keyHint('Esc')}OK</button>
        </>
      );
  }
}
