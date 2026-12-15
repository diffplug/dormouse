import { useEffect, useRef, useSyncExternalStore } from 'react';
import { FloppyDiskIcon, TrashIcon } from '@phosphor-icons/react';
import { ModalChoiceButton, ModalFrame } from './design';
import { useDialogKeyboardOwner } from './wall/wall-context';
import { decideEditorClose, getEditorClosePrompt, subscribeEditorClosePrompt } from '../lib/tool-editor';

const ICON_CHOICE = 'inline-flex items-center gap-1';

export function ToolEditorCloseModalHost() {
  const pending = useSyncExternalStore(subscribeEditorClosePrompt, getEditorClosePrompt);
  const save = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useDialogKeyboardOwner(pending !== null);
  const initial = pending?.userGesture ? save : cancel;
  const saving = pending?.saving === true;
  // Saving disables every choice, which drops focus to the page; when a save
  // fails the choices return, and so must the keyboard.
  const wasSaving = useRef(false);
  useEffect(() => {
    if (wasSaving.current && !saving) initial.current?.focus();
    wasSaving.current = saving;
  }, [saving, initial]);
  if (!pending) return null;
  return <ModalFrame titleId="save-tool-title" layer="critical" initialFocusRef={initial}
    onEscape={() => { void decideEditorClose('cancel'); }} padding="spacious">
    <h2 id="save-tool-title" className="text-sm font-semibold">Save changes?</h2>
    <ul className="my-3 max-w-lg break-words text-sm">
      {pending.items.map(({ id, label }) => <li key={id}>{label}</li>)}
    </ul>
    {pending.error && <p role="alert" className="mb-3 text-sm">{pending.error}</p>}
    <div className="flex justify-end gap-2">
      <ModalChoiceButton ref={save} choiceKey={pending.userGesture ? '1' : undefined} tone={pending.userGesture ? 'primary' : 'secondary'} disabled={pending.saving} onClick={() => void decideEditorClose('save')} className={ICON_CHOICE}><FloppyDiskIcon size={14} aria-hidden />{pending.saving ? 'Saving…' : 'Save'}</ModalChoiceButton>
      <ModalChoiceButton choiceKey={pending.userGesture ? '2' : undefined} disabled={pending.saving} onClick={() => void decideEditorClose('discard')} className={ICON_CHOICE}><TrashIcon size={14} aria-hidden />Discard</ModalChoiceButton>
      <ModalChoiceButton ref={cancel} choiceKey="Esc" disabled={pending.saving} onClick={() => void decideEditorClose('cancel')}>Cancel</ModalChoiceButton>
    </div>
  </ModalFrame>;
}
