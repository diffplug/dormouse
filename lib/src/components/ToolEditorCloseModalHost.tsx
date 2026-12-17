import { useEffect, useRef, useSyncExternalStore } from 'react';
import { ModalChoiceButton, ModalFrame } from './design';
import { useDialogKeyboardOwner } from './wall/wall-context';
import { decideEditorClose, getEditorClosePrompt, subscribeEditorClosePrompt } from '../lib/tool-editor';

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
      <ModalChoiceButton ref={save} choiceKey="1" tone={pending.userGesture ? 'primary' : 'secondary'} disabled={pending.saving} onClick={() => void decideEditorClose('save')}>{pending.saving ? 'Saving…' : 'Save'}</ModalChoiceButton>
      <ModalChoiceButton choiceKey="2" disabled={pending.saving} onClick={() => void decideEditorClose('discard')}>Discard</ModalChoiceButton>
      <ModalChoiceButton ref={cancel} choiceKey="Esc" tone={pending.userGesture ? 'secondary' : 'primary'} disabled={pending.saving} onClick={() => void decideEditorClose('cancel')}>Cancel</ModalChoiceButton>
    </div>
  </ModalFrame>;
}
